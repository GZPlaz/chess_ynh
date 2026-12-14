// Small DOM helpers. `html` escapes every interpolated value unless it is
// wrapped in raw(), so user data can never become markup by accident.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escape = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s));

function render(v) {
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  if (v === false || v === null || v === undefined) return '';
  return escape(v);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return raw(out);
}

export function $(sel, root = document) { return root.querySelector(sel); }
export function $$(sel, root = document) { return [...root.querySelectorAll(sel)]; }

export function el(markup) {
  const t = document.createElement('template');
  t.innerHTML = String(markup).trim();
  return t.content.firstElementChild;
}

export function setHtml(node, markup) { node.innerHTML = String(markup); return node; }

// ----------------------------------------------------------------- toasts

let toastBox;
export function toast(message, kind = 'info', ms = 3200) {
  if (!toastBox) {
    toastBox = el('<div class="toasts" role="status" aria-live="polite"></div>');
    document.body.append(toastBox);
  }
  const t = el(html`<div class="toast toast-${kind}">${message}</div>`);
  toastBox.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
}

// ----------------------------------------------------------------- modals

export function modal(content, { onClose, dismissable = true, className = '' } = {}) {
  const back = el(`<div class="modal-back"><div class="modal ${className}" role="dialog" aria-modal="true"></div></div>`);
  const box = back.firstElementChild;
  if (content instanceof Node) box.append(content);
  else box.innerHTML = String(content);
  if (dismissable) {
    const x = el('<button class="modal-x" aria-label="Close">&times;</button>');
    box.prepend(x);
    x.addEventListener('click', () => close());
    back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  }
  const onKey = (e) => { if (e.key === 'Escape' && dismissable) close(); };
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  requestAnimationFrame(() => back.classList.add('in'));
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    back.classList.remove('in');
    setTimeout(() => back.remove(), 180);
    onClose?.();
  }
  return { el: box, close };
}

// ----------------------------------------------------------------- misc

const AVATAR_COLORS = {
  walnut: '#8a6f4e', moss: '#5f7a5a', slate: '#5a6676', plum: '#7a4f72', teal: '#2f7a78',
  crimson: '#9a3838', midnight: '#26315a', sandstone: '#a88a5c', rust: '#9a5530', olive: '#6b6e34', indigo: '#43479a',
};

// look: the player's cosmetics from the server ({ avatar, frame, ... }).
export function avatar(name, size = 40, bot = null, look = null) {
  const s = String(name || '?');
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const palette = ['#8a6f4e', '#5f7a5a', '#6a6f8f', '#8f5f5f', '#4f7c80', '#7d6a8f', '#8c7a46', '#5d6b55'];
  const bg = bot?.color || AVATAR_COLORS[look?.avatar] || palette[h % palette.length];
  const letters = s.replace(/^The /, '').slice(0, 1).toUpperCase();
  const cls = ['avatar'];
  if (bot) cls.push('avatar-bot');
  if (look?.avatar && !AVATAR_COLORS[look.avatar]) cls.push(`av-${look.avatar}`);
  if (look?.frame) cls.push('framed', `frame-${look.frame}`);
  return html`<span class="${cls.join(' ')}" style="--av-size:${size}px;--av-bg:${bg}">${letters}</span>`;
}

export const FLAIRS = {
  pawn: '♟', clover: '☘', knight: '♞', bolt: 'ϟ', bishop: '♝', snow: '❄', rook: '♜', sun: '☀', swords: '⚔',
  queen: '♛', heart: '♥', king: '♚', laurels: '❦', crown: '♔', star: '✦', diamond: '◆',
};
const TAGS = { mod: 'Mod', admin: 'Admin', owner: 'Owner' };
export const RANK_TAGS = { club: 'Club', expert: 'Expert', master: 'Master', grandmaster: 'Grandmaster', legend: 'Legend' };
const RANK_MIN = { club: 1600, expert: 1800, master: 2000, grandmaster: 2200, legend: 2400 };

// Staff tag, rating tag and tournament trophies, in that order.
export function tags(look) {
  if (!look) return '';
  return html`${look.role && TAGS[look.role] ? html`<span class="staff-tag tag-${look.role}">${TAGS[look.role]}</span>` : ''}${look.rank && RANK_TAGS[look.rank] ? html`<span class="staff-tag rank-tag rank-${look.rank}" title="Rated ${RANK_MIN[look.rank]}+">${RANK_TAGS[look.rank]}</span>` : ''}${look.wins ? html`<span class="staff-tag champ-tag" title="Won ${look.wins} tournament${look.wins === 1 ? '' : 's'}">🏆${look.wins > 1 ? html`<span class="num">×${look.wins}</span>` : ''}</span>` : ''}`;
}

// A player's name with their colour, flair and staff tag. link: make it a profile link.
export function nameTag(name, look = null, { link = true, tag = true, cls = '' } = {}) {
  const n = String(name ?? '?');
  const color = look?.nameColor ? ` nc nc-${look.nameColor}` : '';
  const inner = html`<span class="uname${color}" data-text="${n}">${n}</span>${look?.flair && FLAIRS[look.flair] ? html`<span class="flair flair-${look.flair}" title="${look.flair}">${FLAIRS[look.flair]}</span>` : ''}${tag ? tags(look) : ''}`;
  return link && n !== '?' && n !== '(deleted)'
    ? html`<a class="name-tag ${cls}" href="/u/${n}">${inner}</a>`
    : html`<span class="name-tag ${cls}">${inner}</span>`;
}

export function timeAgo(ts) {
  const d = (Date.now() - ts) / 1000;
  if (d < 60) return 'just now';
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
  if (d < 86400 * 30) return `${Math.floor(d / 86400)} d ago`;
  return new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function tcLabel(initialMs, incrementMs) {
  if (!initialMs) return 'No clock';
  const m = initialMs / 60000;
  return `${m < 1 ? m.toFixed(1) : m} + ${incrementMs / 1000}`;
}

export function formatClock(ms) {
  ms = Math.max(0, ms);
  if (ms < 10000) {
    const s = Math.floor(ms / 1000), t = Math.floor((ms % 1000) / 100);
    return `0:0${s}.${t}`;
  }
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export const CATEGORY_NAMES = { bullet: 'Bullet', blitz: 'Blitz', rapid: 'Rapid', computer: 'Computer' };

// The two ratings: all-time and the current season. 'any' is a seek or
// challenge that takes whichever the opponent wants.
export const POOL_NAMES = { alltime: 'All-time', season: 'Seasonal', any: 'Either' };
export const POOL_HELP = {
  alltime: 'Your rating over every game you have played.',
  season: 'Starts fresh each season, halfway back to 1200.',
  any: 'Plays for whichever rating your opponent picked.',
};

// "Seasonal (Winter 2027)", with "Dynamic" in front when the server chose
// between two players who asked for different ratings.
export function poolLabel(g, { short = false } = {}) {
  if (!g || !g.pool) return '';
  const name = POOL_NAMES[g.pool] + (g.season && !short ? ` (${g.season})` : '');
  return g.dynamic ? `Dynamic: ${name}` : name;
}

// Small line icons, drawn by hand on a 20px grid.
const ICONS = {
  bullet: '<path d="M3 13.5l7.5-7.5 3.5 3.5L6.5 17z"/><path d="M10.5 6l2.2-2.2a2.5 2.5 0 0 1 3.5 3.5L14 9.5"/>',
  blitz: '<path d="M11.5 2.5L4.5 11h5l-1 6.5 7-8.5h-5z"/>',
  rapid: '<circle cx="10" cy="11" r="6.5"/><path d="M10 7.5V11l2.5 1.5M8 2.5h4"/>',
  star: '<path d="M10 2.5l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 7.8l5-.7z"/>',
  bell: '<path d="M5 14V9a5 5 0 0 1 10 0v5l1.5 1.5h-13z"/><path d="M8.5 17.5a1.6 1.6 0 0 0 3 0"/>',
  power: '<path d="M10 2.5V10"/><path d="M6 5a6.5 6.5 0 1 0 8 0"/>',
  megaphone: '<path d="M3 8.5v3h3l7 4v-11l-7 4z"/><path d="M6 11.5l1.2 4.5h2.3L8.6 12.3"/><path d="M16 8a3 3 0 0 1 0 4"/>',
  computer: '<rect x="3" y="4" width="14" height="9.5" rx="1.5"/><path d="M7.5 17h5M10 13.5V17"/>',
  flag: '<path d="M5 18V3M5 3.5h9.5l-2 3.5 2 3.5H5"/>',
  half: '<text x="10" y="14.5" text-anchor="middle" font-size="12" font-family="Georgia,serif" stroke="none" fill="currentColor">½</text>',
  flip: '<path d="M6 3v13M6 16l-3-3M6 16l3-3M14 17V4M14 4l-3 3M14 4l3 3"/>',
  first: '<path d="M5 4v12M15 4l-6 6 6 6"/>',
  prev: '<path d="M12.5 4l-6 6 6 6"/>',
  next: '<path d="M7.5 4l6 6-6 6"/>',
  last: '<path d="M15 4v12M5 4l6 6-6 6"/>',
  x: '<path d="M5 5l10 10M15 5L5 15"/>',
  download: '<path d="M10 3v10M6 9.5l4 4 4-4M4 16.5h12"/>',
  bulb: '<path d="M7.5 14.5h5M8 17h4M10 2.5a5 5 0 0 0-3 9c.6.5 1 1.2 1 2h4c0-.8.4-1.5 1-2a5 5 0 0 0-3-9z"/>',
  undo: '<path d="M7 5L3.5 8.5 7 12"/><path d="M3.5 8.5H12a4.5 4.5 0 0 1 0 9H8"/>',
  search: '<circle cx="8.5" cy="8.5" r="5"/><path d="M12.5 12.5L17 17"/>',
  link: '<path d="M8.5 11.5a3 3 0 0 0 4.2 0l3-3a3 3 0 0 0-4.2-4.2l-1 1M11.5 8.5a3 3 0 0 0-4.2 0l-3 3a3 3 0 0 0 4.2 4.2l1-1"/>',
  eye: '<path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"/><circle cx="10" cy="10" r="2.2"/>',
  chart: '<path d="M3 16.5h14M5 13l3.5-4 3 2.5L16 5"/>',
  gear: '<circle cx="10" cy="10" r="2.6"/><path d="M10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M4.7 15.3l1.6-1.6M13.7 6.3l1.6-1.6"/>',
  alltime: '<path d="M2.5 16.5l4.5-8 3 4.5 2.5-3.5 5 7z"/><path d="M12.5 6.5V3l2.5 1.2-2.5 1.1"/>',
  season: '<path d="M4 16c0-7 4.5-11.5 12-12-0.5 7.5-5 12-12 12z"/><path d="M4 16l6.5-6.5"/>',
  dynamic: '<path d="M3 7h11l-3-3M17 13H6l3 3"/>',
  trophy: '<path d="M6.5 3h7v4.5a3.5 3.5 0 0 1-7 0zM6.5 5H3.5c0 2.5 1.5 4 3.3 4.2M13.5 5h3c0 2.5-1.5 4-3.3 4.2M10 11v3.5M7 17h6M8 14.5h4V17H8z"/>',
  menu: '<path d="M3 5.5h14M3 10h14M3 14.5h14"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  chat: '<path d="M3.5 4.5h13v8.5h-7.5l-3.5 3v-3h-2z"/>',
  list: '<path d="M7 5.5h10M7 10h10M7 14.5h10M3.5 5.5h.01M3.5 10h.01M3.5 14.5h.01"/>',
  shield: '<path d="M10 2.5l6 2.2v4.6c0 3.8-2.6 6.7-6 8.2-3.4-1.5-6-4.4-6-8.2V4.7z"/>',
  report: '<path d="M10 3L2.5 16.5h15z"/><path d="M10 8v4M10 14.2v.01"/>',
};
export function icon(name, size = 18) {
  return raw(`<svg class="icon" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied to clipboard');
  } catch {
    const ta = el('<textarea style="position:fixed;opacity:0"></textarea>');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('Copied to clipboard');
  }
}
