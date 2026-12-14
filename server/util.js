import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(data);
}

export function readJson(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'Request too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(v && typeof v === 'object' ? v : {});
      } catch {
        reject(new HttpError(400, 'Malformed JSON'));
      }
    });
    req.on('error', reject);
  });
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) { try { out[k] = decodeURIComponent(v); } catch { out[k] = v; } }
  }
  return out;
}

const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function randomId(len = 8) {
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return s;
}

export function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

// Minimal fixed-window rate limiter keyed by string.
export class RateLimiter {
  constructor(max, windowMs) {
    this.max = max; this.windowMs = windowMs; this.hits = new Map();
  }
  check(key) {
    const now = Date.now();
    let e = this.hits.get(key);
    if (!e || now - e.start > this.windowMs) { e = { start: now, count: 0 }; this.hits.set(key, e); }
    e.count++;
    if (this.hits.size > 10000) {
      for (const [k, v] of this.hits) if (now - v.start > this.windowMs) this.hits.delete(k);
    }
    return e.count <= this.max;
  }
}

// Time controls offered for live play: "minutes+increment"
export const TIME_CONTROLS = ['1+0', '2+1', '3+0', '3+2', '5+0', '5+3', '10+0', '10+5', '15+10', '30+0'];

export function parseTimeControl(tc) {
  if (!TIME_CONTROLS.includes(tc)) return null;
  const [m, i] = tc.split('+').map(Number);
  return { initialMs: m * 60000, incrementMs: i * 1000 };
}

export function categoryFor(initialMs, incrementMs) {
  if (!initialMs) return 'computer';
  const est = initialMs / 1000 + 40 * (incrementMs / 1000);
  if (est < 180) return 'bullet';
  if (est < 480) return 'blitz';
  return 'rapid';
}

// Speed labels for games ('computer' for games against the bots). Ratings
// are no longer split by speed: see seasons.js for the two ratings.
export const CATEGORIES = ['bullet', 'blitz', 'rapid', 'computer'];
export const START_RATING = 1200;
