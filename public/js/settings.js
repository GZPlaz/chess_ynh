const KEY = 'rk.settings';

export const BOARD_THEMES = {
  walnut: { name: 'Walnut', light: '#ecd6b0', dark: '#b4865b' },
  moss: { name: 'Moss', light: '#e4e6cf', dark: '#788f5f' },
  harbour: { name: 'Harbour', light: '#dce2e5', dark: '#7d95a5' },
  newsprint: { name: 'Newsprint', light: '#efebe1', dark: '#a7a191' },
  clay: { name: 'Clay', light: '#f0dccf', dark: '#bb8471' },
  ink: { name: 'Ink', light: '#9aa0a6', dark: '#5d646b' },
};

const DEFAULTS = {
  theme: 'walnut',
  sound: true,
  showDests: true,
  coordinates: true,
  animation: 160,
  autoQueen: false,
  premoves: true,
  confirmResign: true,
  highlightLast: true,
  displayRating: 'alltime', // the rating shown next to your name: 'alltime' or 'season'
};

export const RATING_CHOICES = ['alltime', 'season'];

let current = { ...DEFAULTS };
try { current = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { /* ignore */ }
if (!BOARD_THEMES[current.theme]) current.theme = DEFAULTS.theme;
if (!RATING_CHOICES.includes(current.displayRating)) current.displayRating = DEFAULTS.displayRating;

const listeners = new Set();

export const settings = {
  get: (k) => current[k],
  all: () => ({ ...current }),
  set(k, v) {
    current[k] = v;
    localStorage.setItem(KEY, JSON.stringify(current));
    applyTheme();
    for (const fn of listeners) fn(k, v);
  },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};

export function applyTheme() {
  const t = BOARD_THEMES[current.theme];
  const r = document.documentElement.style;
  r.setProperty('--sq-light', t.light);
  r.setProperty('--sq-dark', t.dark);
  r.setProperty('--anim', `${current.animation}ms`);
}
