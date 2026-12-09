import { get, post, stream } from './api.js';
import { html, raw, el, icon, avatar, toast } from './dom.js';
import { applyTheme } from './settings.js';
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
      ${link('/leaderboard', 'Leaderboard')}
    </nav>
    <div class="nav-spacer"></div>
    <div class="nav-user">
      ${me ? html`
        <button class="who" aria-haspopup="true">
          ${avatar(me.username, 30)}
          <span class="name">${me.username}</span>
          <span class="r num">${me.ratings.blitz.rating}</span>
        </button>` : html`
        <a class="btn btn-ghost btn-sm" href="/login">Log in</a>
        <a class="btn btn-primary btn-sm" href="/signup">Sign up</a>`}
    </div>`);
  navEl.querySelector('.nav-burger').onclick = () => navEl.querySelector('.nav-links').classList.toggle('open');
  const who = navEl.querySelector('.who');
  if (who) who.onclick = (e) => { e.stopPropagation(); toggleMenu(who.parentElement); };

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
  const me = store.me;
  menuEl = el(html`<div class="menu">
    <a href="/u/${me.username}">${icon('chart')} Profile &amp; games</a>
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
});

// --------------------------------------------------------------- boot

async function boot() {
  applyTheme();
  navEl = el('<header class="nav"></header>');
  bannerEl = el('<div class="banner" hidden></div>');
  main = el('<main></main>');
  document.body.append(navEl, bannerEl, main);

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
  // browsers only allow audio after a gesture
  document.addEventListener('pointerdown', () => sound.unlock(), { once: true });

  try { await refreshMe(); } catch { store.me = null; renderNav(); }
  route();
}

boot();
