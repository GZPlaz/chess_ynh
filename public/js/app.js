import { get, post, stream } from './api.js';
import { html, raw, el, icon, avatar, nameTag, toast, modal, timeAgo, POOL_NAMES } from './dom.js';
import { applyTheme, settings } from './settings.js';
import { sound } from './sound.js';

// --------------------------------------------------------------- store

const listeners = new Set();
export const store = {
  me: null,
  seeks: [],
  emit(what) { for (const fn of listeners) fn(what); },
  on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};

export async function refreshMe() {
  const { user } = await get('/api/me');
  store.me = user;
  renderNav();
  connectEvents();
  store.emit('me');
  return user;
}

// Personal event stream: pairings and the lobby.
let closeEvents = null;
let eventsUser = null;
function connectEvents() {
  const uid = store.me?.id ?? null;
  if (closeEvents && eventsUser === uid) return;
  closeEvents?.();
  closeEvents = null;
  eventsUser = uid;
  if (!uid) return;
  closeEvents = stream('/api/events', {
    open: () => { store.connected = true; store.emit('connected'); },
    error: () => { store.connected = false; },
    seeks: (list) => { store.seeks = list; store.emit('seeks'); },
    paired: ({ gameId }) => {
      sound.notify();
      store.seeking = null;
      store.emit('paired');
      navigate(`/game/${gameId}`);
    },
    signedout: async () => {
      closeEvents?.();
      closeEvents = null;
      eventsUser = null;
      document.querySelectorAll('.modal-back').forEach((m) => m.remove());
      await refreshMe().catch(() => {});
      toast('You were signed out by the site staff.', 'error');
      navigate('/');
    },
    // Staff sent a notification to this player, or to everyone.
    notification: (n) => {
      sound.notify();
      if (store.me) store.me.unread = (store.me.unread || 0) + 1;
      renderNav();
      toast(html`${icon('bell', 15)} <b>${n.title}</b>${n.body ? html`<br><span class="toast-sub">${n.body.length > 120 ? n.body.slice(0, 117) + '…' : n.body}</span>` : ''}`, 'info', 6000);
    },
    site: (data) => { setSite(data); },
    // A new season began: seasonal ratings start over.
    season: ({ season }) => {
      if (!store.me) return;
      refreshMe().catch(() => {});
      toast(html`${icon('season', 15)} <b>${season.name}</b> has begun. Seasonal ratings start fresh. <a href="/leaderboard">Leaderboard →</a>`, 'info', 9000);
    },
    gift: (g) => {
      sound.notify();
      refreshMe().catch(() => {});
      toast(html`🎁 The owner gave you <b>${g.name}</b>. <a href="/customize">Wear it →</a>`, 'good', 9000);
    },
    tournament: (t) => {
      if (t.won) { sound.notify(); toast(html`🏆 You won <b>${t.name}</b>! A trophy now sits next to your name.`, 'good', 10000); refreshMe().catch(() => {}); return; }
      if (t.bye) { toast(html`You have a bye in round ${t.round} of <b>${t.name}</b>: a free point. Next round soon.`, 'info', 8000); return; }
      if (!t.started) return;
      sound.notify();
      if (location.pathname !== `/tournament/${t.id}`) {
        toast(html`${icon('trophy', 15)} <b>${t.name}</b> has started. <a href="/tournament/${t.id}">Go to the tournament →</a>`, 'info', 9000);
      }
    },
    // The engine has looked at this player's first rated game.
    placed: (p) => {
      refreshMe().catch(() => {});
      showPlacement(p);
    },
    banned: async () => {
      closeEvents?.();
      closeEvents = null;
      eventsUser = null;
      document.querySelectorAll('.modal-back').forEach((m) => m.remove());
      await refreshMe().catch(() => {});
      toast('This account has been banned.', 'error');
      navigate('/');
    },
  });
}

function showPlacement({ rating, accuracy, gameId }) {
  sound.notify();
  const box = el(html`<div class="placement">
    <div class="placement-kicker">Your starting rating</div>
    <div class="placement-rating num">${rating}</div>
    <p>The engine went through every move of your first rated game. You played with
      <b>${accuracy}%</b> accuracy, which puts you at about <b>${rating}</b>.</p>
    <p class="muted small">This is your rating in every category you have not played much yet.
      From now on it moves up and down with your results, as usual.</p>
    <div class="row-btns">
      <a class="btn btn-ghost" href="/analysis?game=${gameId}" data-close>Review that game</a>
      <a class="btn btn-primary" href="/play" data-close>Play a game</a>
    </div>
  </div>`);
  const m = modal(box, { className: 'modal-placement' });
  box.querySelectorAll('[data-close]').forEach((a) => a.addEventListener('click', () => m.close()));
}

// ------------------------------------------------- site banners & maintenance

const DISMISSED_KEY = 'rk.dismissedBanners';
let site = { banners: [], maintenance: null };
let siteFetchedAt = 0;
let siteEl;

function dismissed() {
  try { return new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]')); } catch { return new Set(); }
}

function setSite(data) {
  site = { banners: data.banners || [], maintenance: data.maintenance ?? null };
  siteFetchedAt = Date.now();
  store.site = site;
  renderSite();
  store.emit('site');
}

async function loadSite(force = false) {
  if (!force && Date.now() - siteFetchedAt < 60000) return;
  siteFetchedAt = Date.now();
  try { setSite(await get('/api/site')); } catch { /* keep what we have */ }
}

function renderSite() {
  if (!siteEl) return;
  const gone = dismissed();
  const now = Date.now();
  const shown = site.banners.filter((b) => !gone.has(b.id) && (!b.expiresAt || b.expiresAt > now));
  siteEl.innerHTML = String(html`
    ${site.maintenance ? html`<div class="site-banner site-maintenance" role="status">
      ${icon('power', 16)} <span><b>New games are paused.</b> ${site.maintenance}</span></div>` : ''}
    ${shown.map((b) => html`<div class="site-banner site-${b.kind}" data-id="${b.id}">
      ${icon('megaphone', 16)}
      <span class="site-text">${b.text}${b.link ? html` <a href="${b.link}" ${b.link.startsWith('/') ? '' : raw('target="_blank" rel="noopener"')}>More →</a>` : ''}</span>
      <button class="site-x" aria-label="Hide this message" title="Hide">&times;</button>
    </div>`)}`);
  siteEl.querySelectorAll('.site-x').forEach((x) => {
    x.onclick = () => {
      const id = Number(x.closest('[data-id]').dataset.id);
      const ids = [...dismissed(), id].slice(-50);
      localStorage.setItem(DISMISSED_KEY, JSON.stringify(ids));
      renderSite();
    };
  });
}

// ------------------------------------------------------------ notifications

let notifEl = null;
async function toggleNotifications(parent) {
  if (notifEl) { notifEl.remove(); notifEl = null; return; }
  menuEl?.remove(); menuEl = null;
  notifEl = el(html`<div class="menu notif-panel"><div class="notif-head">Notifications</div><div class="notif-list"><p class="muted small pad">Loading…</p></div></div>`);
  parent.append(notifEl);
  const panel = notifEl;
  try {
    const { notifications } = await get('/api/notifications');
    if (panel !== notifEl) return;
    const list = panel.querySelector('.notif-list');
    list.innerHTML = String(notifications.length ? html`${notifications.map((n) => html`
      <div class="notif ${n.unread ? 'unread' : ''}">
        <div class="notif-title">${n.title}</div>
        ${n.body ? html`<div class="notif-body">${n.body}</div>` : ''}
        <div class="notif-meta">${n.everyone ? 'To everyone' : 'To you'} · from ${n.from} · ${timeAgo(n.createdAt)}
          ${n.link ? html` · <a href="${n.link}" ${n.link.startsWith('/') ? '' : raw('target="_blank" rel="noopener"')}>Open →</a>` : ''}</div>
      </div>`)}` : html`<p class="muted small pad">Nothing yet. Messages from the site staff show up here.</p>`);
    if (store.me?.unread) {
      await post('/api/notifications/read');
      store.me.unread = 0;
      const badge = navEl.querySelector('.bell .badge');
      badge?.remove();
    }
  } catch (e) {
    panel.querySelector('.notif-list').innerHTML = String(html`<p class="muted small pad">${e.message}</p>`);
  }
}

// --------------------------------------------------------------- router

const routes = [
  [/^\/$/, () => import('./views/home.js')],
  [/^\/play$/, () => import('./views/play.js')],
  [/^\/computer$/, () => import('./views/computer.js')],
  [/^\/computer\/game$/, () => import('./views/botgame.js')],
  [/^\/game\/(?<id>[A-Za-z0-9]+)$/, () => import('./views/game.js')],
  [/^\/challenge\/(?<code>[A-Za-z0-9]+)$/, () => import('./views/challenge.js')],
  [/^\/analysis$/, () => import('./views/analysis.js')],
  [/^\/watch$/, () => import('./views/watch.js')],
  [/^\/leaderboard$/, () => import('./views/leaderboard.js')],
  [/^\/u\/(?<name>[A-Za-z0-9_-]+)$/, () => import('./views/profile.js')],
  [/^\/login$/, () => import('./views/auth.js'), { mode: 'login' }],
  [/^\/signup$/, () => import('./views/auth.js'), { mode: 'signup' }],
  [/^\/settings$/, () => import('./views/settings.js')],
  [/^\/mod$/, () => import('./views/mod.js')],
  [/^\/customize$/, () => import('./views/customize.js')],
  [/^\/tournaments$/, () => import('./views/tournaments.js')],
  [/^\/tournament\/(?<id>[A-Za-z0-9]+)$/, () => import('./views/tournament.js')],
];

let main;
let cleanup = null;
let renderToken = 0;

export function navigate(path, { replace = false } = {}) {
  if (replace) history.replaceState(null, '', path);
  else if (path !== location.pathname + location.search) history.pushState(null, '', path);
  route();
}

async function route() {
  const token = ++renderToken;
  const path = location.pathname;
  try { cleanup?.(); } catch (e) { console.error(e); }
  cleanup = null;
  window.scrollTo(0, 0);
  renderNav();
  loadSite();
  let match = null;
  for (const [re, loader, extra] of routes) {
    const m = re.exec(path);
    if (m) { match = { loader, params: { ...(m.groups || {}), ...(extra || {}) } }; break; }
  }
  main.replaceChildren();
  if (!match) {
    main.append(el(html`<div class="page empty-state"><h1>Nothing here</h1><p>That page does not exist. <a href="/">Back to the start.</a></p></div>`));
    return;
  }
  try {
    const mod = await match.loader();
    if (token !== renderToken) return;
    const params = { ...match.params, query: new URLSearchParams(location.search) };
    const c = await mod.default(main, params);
    if (token !== renderToken) { c?.(); return; }
    cleanup = c || null;
  } catch (e) {
    console.error(e);
    if (token !== renderToken) return;
    main.replaceChildren(el(html`<div class="page empty-state"><h1>Could not load this page</h1><p>${e.message}</p></div>`));
  }
}

// --------------------------------------------------------------- nav

const ROOK_MARK = `<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="6" fill="#e2a640"/><path d="M8.5 26.5l1.5-3h.8V14l-1.8-1.6V7h3v2h2.4V7h3.2v2h2.4V7h3v5.4L21.2 14v9.5h.8l1.5 3z" fill="#2a1d05"/></svg>`;

let navEl, bannerEl;
function renderNav() {
  if (!navEl) return;
  const me = store.me;
  const shownCat = settings.get('displayRating');
  const path = location.pathname;
  const link = (href, label) => {
    const active = href === '/' ? path === '/' : path.startsWith(href);
    return html`<a href="${href}" class="${active ? 'active' : ''}">${label}</a>`;
  };
  navEl.innerHTML = String(html`
    <button class="nav-burger" aria-label="Menu">${icon('menu', 22)}</button>
    <a class="wordmark" href="/">${raw(ROOK_MARK)}<span>Rookery</span></a>
    <nav class="nav-links">
      ${link('/play', 'Play')}
      ${link('/computer', 'Computer')}
      ${link('/analysis', 'Analysis')}
      ${link('/watch', 'Watch')}
      ${link('/tournaments', 'Tournaments')}
      ${link('/leaderboard', 'Leaderboard')}
    </nav>
    <div class="nav-spacer"></div>
    <div class="nav-user">
      ${me ? html`
        <button class="bell" aria-label="Notifications${me.unread ? ` (${me.unread} new)` : ''}" title="Notifications">
          ${icon('bell', 20)}${me.unread ? html`<span class="badge num">${me.unread > 9 ? '9+' : me.unread}</span>` : ''}
        </button>
        <button class="who" aria-haspopup="true">
          ${avatar(me.username, 30, null, me.look)}
          <span class="name">${nameTag(me.username, me.look, { link: false, tag: false })}</span>
          <span class="r num" title="${POOL_NAMES[shownCat]} rating${shownCat === 'season' && me.season ? `, ${me.season.name}` : ''} (change it in Settings)">${icon(shownCat, 13)}${me.ratings[shownCat].rating}</span>
        </button>` : html`
        <a class="btn btn-ghost btn-sm" href="/login">Log in</a>
        <a class="btn btn-primary btn-sm" href="/signup">Sign up</a>`}
    </div>`);
  navEl.querySelector('.nav-burger').onclick = () => navEl.querySelector('.nav-links').classList.toggle('open');
  const who = navEl.querySelector('.who');
  if (who) who.onclick = (e) => { e.stopPropagation(); toggleMenu(who.parentElement); };
  const bell = navEl.querySelector('.bell');
  if (bell) bell.onclick = (e) => { e.stopPropagation(); toggleNotifications(bell.parentElement); };
  notifEl = null;
  menuEl = null;

  // in-progress game banner
  const active = me?.activeGameId;
  const onThatGame = active && path === `/game/${active}`;
  bannerEl.hidden = !active || onThatGame;
  if (active && !onThatGame) bannerEl.innerHTML = String(html`You have a game in progress. <a href="/game/${active}">Back to the board →</a>`);
}

const STAFF = ['mod', 'admin', 'owner'];
export const isStaff = (me) => !!me && STAFF.includes(me.role);

let menuEl = null;
function toggleMenu(parent) {
  if (menuEl) { menuEl.remove(); menuEl = null; return; }
  notifEl?.remove(); notifEl = null;
  const me = store.me;
  menuEl = el(html`<div class="menu">
    <a href="/u/${me.username}">${icon('chart')} Profile &amp; games</a>
    <a href="/customize">${icon('star')} Customise</a>
    <a href="/settings">${icon('gear')} Settings</a>
    ${isStaff(me) ? html`<a href="/mod">${icon('shield')} Moderation${me.openReports ? html` <span class="count">${me.openReports}</span>` : ''}</a>` : ''}
    <hr>
    <button data-logout>${icon('x')} Log out</button>
  </div>`);
  parent.append(menuEl);
  menuEl.querySelector('[data-logout]').onclick = async () => {
    await post('/api/auth/logout');
    await refreshMe();
    toast('Logged out. See you soon.');
    navigate('/');
  };
}
document.addEventListener('click', (e) => {
  if (menuEl && !menuEl.contains(e.target)) { menuEl.remove(); menuEl = null; }
  if (notifEl && !notifEl.contains(e.target)) { notifEl.remove(); notifEl = null; }
});

// --------------------------------------------------------------- boot

async function boot() {
  applyTheme();
  navEl = el('<header class="nav"></header>');
  bannerEl = el('<div class="banner" hidden></div>');
  siteEl = el('<div class="site-banners"></div>');
  main = el('<main></main>');
  document.body.append(navEl, siteEl, bannerEl, main);

  // intercept same-origin links
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (a.target || a.hasAttribute('download')) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
    e.preventDefault();
    navEl.querySelector('.nav-links')?.classList.remove('open');
    navigate(url.pathname + url.search);
  });
  window.addEventListener('popstate', route);
  settings.onChange((k) => { if (k === 'displayRating') renderNav(); });
  // browsers only allow audio after a gesture
  document.addEventListener('pointerdown', () => sound.unlock(), { once: true });

  try { await refreshMe(); } catch { store.me = null; renderNav(); }
  route();
}

boot();
