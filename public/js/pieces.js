// Hand-drawn piece set (45x45 viewBox), rendered as data URIs.

const BASE = 'M10 41.2h25c.7 0 1.2-.5 1.2-1.2v-1.1c0-1-.8-1.7-1.7-1.7H10.5c-1 0-1.7.8-1.7 1.7V40c0 .7.5 1.2 1.2 1.2z';

const SHAPES = {
  p: (F, S, D) => `
    <path d="M14 37.2c0-6 3.6-10.6 6.3-13.4h4.4c2.7 2.8 6.3 7.4 6.3 13.4z" fill="${F}" stroke="${S}"/>
    <path d="M17.6 21.2h9.8a1.3 1.3 0 0 1 0 2.6h-9.8a1.3 1.3 0 0 1 0-2.6z" fill="${F}" stroke="${S}"/>
    <circle cx="22.5" cy="15.6" r="5" fill="${F}" stroke="${S}"/>
    <path d="M17.2 32.4c3.6-.9 7-.9 10.6 0" fill="none" stroke="${D}" stroke-width="1.1"/>`,
  r: (F, S, D) => `
    <path d="M12.6 37.2l2-4.2h1V20.6l-2.4-2.2V10H17v3h3.6v-3h3.8v3H28v-3h3.8v8.4l-2.4 2.2V33h1l2 4.2z" fill="${F}" stroke="${S}"/>
    <path d="M15.6 20.6h13.8M14.6 33h15.8M13.2 18.4h18.6" fill="none" stroke="${D}" stroke-width="1.1"/>`,
  n: (F, S, D) => `
    <path d="M12.8 37.2c.2-4.8 2.6-8.2 5.8-11-2.4.8-5 1.4-7.4 1.3-1.7-.1-2.8-1.5-2.5-3.2.5-2.9 2.5-6.3 5.5-9.2 1.5-1.5 3-2.9 4-4.1l.9-4.4 2.8 3c5.3.2 10.1 3.8 11.8 10 1.4 5.4.7 11.8-.3 17.6z" fill="${F}" stroke="${S}"/>
    <path d="M22.4 10.6c4.6 1.2 8.1 5.1 9.1 10.4M20.4 37c1.2-4.6 3.4-8 6.4-10.8" fill="none" stroke="${D}" stroke-width="1.1"/>
    <ellipse cx="16.3" cy="16.4" rx="1.15" ry="1.35" fill="${S === D ? S : D}" stroke="none"/>
    <circle cx="11" cy="24.1" r=".75" fill="${S === D ? S : D}" stroke="none"/>`,
  b: (F, S, D) => `
    <path d="M18.4 29.6c0 2.8-2.4 5.4-4.4 7.6h17c-2-2.2-4.4-4.8-4.4-7.6z" fill="${F}" stroke="${S}"/>
    <path d="M17.4 27h10.2a1.3 1.3 0 0 1 0 2.6H17.4a1.3 1.3 0 0 1 0-2.6z" fill="${F}" stroke="${S}"/>
    <path d="M22.5 10.4c-5.1 3.4-7.5 8.2-6.6 12.6.5 2.2 1.7 3.4 2.7 4h7.8c1-.6 2.2-1.8 2.7-4 .9-4.4-1.5-9.2-6.6-12.6z" fill="${F}" stroke="${S}"/>
    <circle cx="22.5" cy="7.9" r="2.3" fill="${F}" stroke="${S}"/>
    <path d="M25.8 14.6l-4.8 5.6" fill="none" stroke="${D}" stroke-width="1.4"/>`,
  q: (F, S, D) => `
    <path d="M14.4 32.6c-.2 2-1.4 3.6-2.4 4.6h21c-1-1-2.2-2.6-2.4-4.6z" fill="${F}" stroke="${S}"/>
    <path d="M13.8 30h17.4l-.2 2.6H14z" fill="${F}" stroke="${S}"/>
    <path d="M13.8 30L9.8 15l5.6 7.6.4-10.6 4.2 9.6 2.5-11 2.5 11 4.2-9.6.4 10.6 5.6-7.6-4 15z" fill="${F}" stroke="${S}"/>
    <circle cx="9.4" cy="13.4" r="2" fill="${F}" stroke="${S}"/>
    <circle cx="15.7" cy="10.4" r="2" fill="${F}" stroke="${S}"/>
    <circle cx="22.5" cy="8.8" r="2" fill="${F}" stroke="${S}"/>
    <circle cx="29.3" cy="10.4" r="2" fill="${F}" stroke="${S}"/>
    <circle cx="35.6" cy="13.4" r="2" fill="${F}" stroke="${S}"/>
    <path d="M14.6 27.2c5.2-1.2 10.6-1.2 15.8 0" fill="none" stroke="${D}" stroke-width="1.1"/>`,
  k: (F, S, D) => `
    <path d="M14.4 32.6c-.2 2-1.4 3.6-2.4 4.6h21c-1-1-2.2-2.6-2.4-4.6z" fill="${F}" stroke="${S}"/>
    <path d="M13.4 30h18.2l-.2 2.6H13.6z" fill="${F}" stroke="${S}"/>
    <path d="M13.2 30c-3.6-4.4-3.4-10.8 1.4-12.4 3.6-1.2 6.6.8 7.9 4 1.5-3.2 4.5-5.2 8.1-4 4.8 1.6 5 8 1.4 12.4z" fill="${F}" stroke="${S}"/>
    <path d="M22.5 21.6c-1.7-3.3-1.9-6.9 0-9.4 1.9 2.5 1.7 6.1 0 9.4z" fill="${F}" stroke="${S}"/>
    <path d="M22.5 4.4v6.6M19.5 7.3h6" fill="none" stroke="${S}" stroke-width="1.8"/>
    <path d="M13.8 26.4c5.6-1.6 11.8-1.6 17.4 0" fill="none" stroke="${D}" stroke-width="1.1"/>`,
};

const COLORS = {
  w: { F: '#fbf6ea', S: '#2a231c', D: '#2a231c' },
  b: { F: '#2f2a25', S: '#100d0a', D: '#cbbfa9' },
};

function svgFor(code) {
  const color = code[0], type = code[1].toLowerCase();
  const { F, S, D } = COLORS[color];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><g stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">` +
    SHAPES[type](F, S, D) + `<path d="${BASE}" fill="${F}" stroke="${S}"/></g></svg>`;
}

const cache = {};
// code: 'wK', 'bP', ...
export function pieceUrl(code) {
  if (!cache[code]) cache[code] = `url("data:image/svg+xml;utf8,${encodeURIComponent(svgFor(code))}")`;
  return cache[code];
}

export function pieceSvg(code) {
  return svgFor(code);
}
