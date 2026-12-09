import crypto from 'node:crypto';
import { HttpError, parseCookies, sha256 } from './util.js';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };
export const SESSION_COOKIE = 'rk_session';
const SESSION_DAYS = 30;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  const [kind, n, saltB64, hashB64] = String(stored).split('$');
  if (kind !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, actual);
}

// A real hash to compare against when the user does not exist, so login
// timing does not reveal which usernames are taken.
const DUMMY_HASH = hashPassword('not-a-real-password');
export function verifyDummy(password) { verifyPassword(password, DUMMY_HASH); }

export function validateUsername(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{3,20}$/.test(name)) {
    throw new HttpError(400, 'Usernames are 3 to 20 characters: letters, numbers, - and _.');
  }
  if (/^(admin|administrator|moderator|system|root|rookery|anonymous|guest)$/i.test(name)) {
    throw new HttpError(400, 'That username is reserved.');
  }
  return name;
}

export function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'Passwords need at least 8 characters.');
  if (pw.length > 200) throw new HttpError(400, 'That password is too long.');
  return pw;
}

export function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha256(token), userId, now, now + SESSION_DAYS * 86400000);
  return token;
}

export function sessionCookie(token, secure) {
  const parts = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_DAYS * 86400}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie(secure) {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function userFromRequest(db, req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token || token.length > 100) return null;
  const row = db.prepare(`
    SELECT u.id, u.username, u.bio, u.created_at, u.role, u.banned_at, u.assist, u.muted, s.expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?`).get(sha256(token));
  if (!row) return null;
  if (row.expires_at < Date.now() || row.banned_at) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
    return null;
  }
  return {
    id: row.id, username: row.username, bio: row.bio, createdAt: row.created_at, token,
    role: row.role, assist: !!row.assist, muted: !!row.muted,
  };
}

export function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

export const ROLE_RANK = { user: 0, mod: 1, admin: 2, owner: 3 };
export const rank = (role) => ROLE_RANK[role] ?? 0;
