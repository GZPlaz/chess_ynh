// Site-wide messages and switches: banners (owner), notifications (admins
// and the owner), and maintenance mode, which stops new games from starting.

import { HttpError } from './util.js';
import { rank } from './auth.js';

const KINDS = ['info', 'success', 'warning', 'danger'];
const clean = (s, max) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const cleanBody = (s, max) => (typeof s === 'string' ? s.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim().slice(0, max) : '');

// Links stay on this site, or go to an https address.
function cleanLink(link) {
  if (link == null || link === '') return null;
  if (typeof link !== 'string' || link.length > 300) throw new HttpError(400, 'That link is too long.');
  const l = link.trim();
  if (/^\/(?!\/)[^\s\\]*$/.test(l)) return l;
  try {
    const u = new URL(l);
    if (u.protocol === 'https:' && !/\s/.test(l)) return u.href;
  } catch { /* fall through */ }
  throw new HttpError(400, 'Links must start with / (a page on this site) or https://.');
}

export class Site {
  constructor(db, mod, { broadcast = () => {}, notifyUser = () => {}, now = () => Date.now() } = {}) {
    Object.assign(this, { db, mod, broadcast, notifyUser, now });
  }

  // --------------------------------------------------------------- settings

  setting(key) {
    return this.db.prepare('SELECT value FROM site_settings WHERE key = ?').get(key)?.value ?? null;
  }

  putSetting(key, value) {
    if (value == null) this.db.prepare('DELETE FROM site_settings WHERE key = ?').run(key);
    else this.db.prepare('INSERT INTO site_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
  }

  // null when games may start, otherwise the message to show.
  maintenance() {
    const v = this.setting('maintenance');
    return v == null ? null : v || 'The site is being updated.';
  }

  setMaintenance(actor, on, message) {
    this.mod.require(actor, 'owner');
    const text = clean(message, 200);
    this.putSetting('maintenance', on ? text : null);
    this.mod.log(actor, on ? 'maintenance-on' : 'maintenance-off', null, on && text ? { message: text } : {});
    this.changed();
  }

  // ---------------------------------------------------------------- banners

  activeBanners() {
    return this.db.prepare(`SELECT id, text, kind, link, created_at, expires_at FROM banners
      WHERE expires_at IS NULL OR expires_at > ? ORDER BY id DESC`).all(this.now())
      .map((b) => ({ id: b.id, text: b.text, kind: b.kind, link: b.link, createdAt: b.created_at, expiresAt: b.expires_at }));
  }

  publicView() {
    return { banners: this.activeBanners(), maintenance: this.maintenance() };
  }

  addBanner(actor, { text, kind = 'info', link, hours }) {
    this.mod.require(actor, 'owner');
    const t = clean(text, 280);
    if (!t) throw new HttpError(400, 'Write the banner text.');
    if (!KINDS.includes(kind)) throw new HttpError(400, 'Unknown banner style.');
    const l = cleanLink(link);
    let expires = null;
    if (hours != null && hours !== '' && hours !== 0) {
      const h = Number(hours);
      if (!Number.isFinite(h) || h <= 0 || h > 24 * 365) throw new HttpError(400, 'Pick how many hours the banner stays up (or leave it empty).');
      expires = this.now() + Math.round(h * 3600000);
    }
    if (this.activeBanners().length >= 5) throw new HttpError(409, 'There are already 5 banners up. Remove one first.');
    const info = this.db.prepare('INSERT INTO banners (text, kind, link, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(t, kind, l, actor.id, this.now(), expires);
    this.mod.log(actor, 'banner-add', null, { text: t });
    this.changed();
    return { id: Number(info.lastInsertRowid) };
  }

  removeBanner(actor, id) {
    this.mod.require(actor, 'owner');
    const b = this.db.prepare('SELECT text FROM banners WHERE id = ?').get(Number(id));
    if (!b) throw new HttpError(404, 'That banner is already gone.');
    this.db.prepare('DELETE FROM banners WHERE id = ?').run(Number(id));
    this.mod.log(actor, 'banner-remove', null, { text: b.text });
    this.changed();
  }

  changed() {
    this.broadcast('site', this.publicView());
  }

  // ---------------------------------------------------------- notifications

  send(actor, { to, title, body, link }) {
    this.mod.require(actor, 'admin');
    const t = clean(title, 120);
    if (!t) throw new HttpError(400, 'Give the notification a title.');
    const b = cleanBody(body, 1000);
    const l = cleanLink(link);
    let target = null;
    if (to !== 'everyone') {
      if (typeof to !== 'string' || !to.trim()) throw new HttpError(400, 'Choose who gets it.');
      target = this.mod.userByName(to.trim());
      if (target.banned_at) throw new HttpError(409, 'That player is banned.');
    }
    const now = this.now();
    const info = this.db.prepare('INSERT INTO notifications (target_id, title, body, link, sender_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(target?.id ?? null, t, b, l, actor.id, now);
    const n = { id: Number(info.lastInsertRowid), title: t, body: b, link: l, createdAt: now, from: actor.username };
    this.mod.log(actor, 'notify', target, { title: t, to: target ? target.username : 'everyone' });
    if (target) this.notifyUser(target.id, 'notification', n);
    else this.broadcast('notification', n, { usersOnly: true });
    return n;
  }

  // Notices for this user: their own, plus ones for everyone sent after they joined.
  list(user, limit = 30) {
    const rows = this.db.prepare(`
      SELECT n.id, n.title, n.body, n.link, n.created_at, n.target_id, s.username AS sender
      FROM notifications n LEFT JOIN users s ON s.id = n.sender_id
      WHERE n.target_id = ? OR (n.target_id IS NULL AND n.created_at >= ?)
      ORDER BY n.id DESC LIMIT ?`).all(user.id, user.createdAt ?? 0, limit);
    const seen = this.seenUpTo(user.id);
    return {
      notifications: rows.map((r) => ({
        id: r.id, title: r.title, body: r.body, link: r.link, createdAt: r.created_at,
        from: r.sender ?? 'Rookery', everyone: r.target_id == null, unread: r.id > seen,
      })),
      unread: this.unreadCount(user),
    };
  }

  seenUpTo(userId) {
    return this.db.prepare('SELECT notif_seen FROM users WHERE id = ?').get(userId)?.notif_seen ?? 0;
  }

  unreadCount(user) {
    return this.db.prepare(`SELECT COUNT(*) AS n FROM notifications
      WHERE id > ? AND (target_id = ? OR (target_id IS NULL AND created_at >= ?))`)
      .get(this.seenUpTo(user.id), user.id, user.createdAt ?? 0).n;
  }

  markRead(user) {
    const top = this.db.prepare('SELECT MAX(id) AS id FROM notifications').get().id ?? 0;
    this.db.prepare('UPDATE users SET notif_seen = MAX(notif_seen, ?) WHERE id = ?').run(top, user.id);
  }

  // What staff have sent, newest first.
  sent(actor) {
    this.mod.require(actor, 'admin');
    return this.db.prepare(`
      SELECT n.id, n.title, n.body, n.link, n.created_at, s.username AS sender, t.username AS target
      FROM notifications n LEFT JOIN users s ON s.id = n.sender_id LEFT JOIN users t ON t.id = n.target_id
      ORDER BY n.id DESC LIMIT 50`).all()
      .map((r) => ({ id: r.id, title: r.title, body: r.body, link: r.link, createdAt: r.created_at, from: r.sender, to: r.target ?? 'everyone' }));
  }

  removeNotification(actor, id) {
    this.mod.require(actor, 'admin');
    const n = this.db.prepare('SELECT sender_id, title FROM notifications WHERE id = ?').get(Number(id));
    if (!n) throw new HttpError(404, 'That notification is already gone.');
    // Admins can take back their own; the owner can take back any.
    if (n.sender_id !== actor.id && rank(actor.role) < rank('owner')) throw new HttpError(403, 'You can only delete notifications you sent.');
    this.db.prepare('DELETE FROM notifications WHERE id = ?').run(Number(id));
    this.mod.log(actor, 'notify-delete', null, { title: n.title });
  }
}
