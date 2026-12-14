import { html, el, avatar, nameTag, formatClock, icon, modal, poolLabel } from './dom.js';
import { pieceUrl } from './pieces.js';
import { sound } from './sound.js';

// ------------------------------------------------------------ player bar

export class PlayerBar {
  constructor({ clock = true } = {}) {
    this.root = el(`<div class="player">
      <span class="pav"></span>
      <div class="pinfo">
        <div class="ptop"></div>
        <div class="captures"></div>
      </div>
      <span class="pspeech"></span>
      ${clock ? '<div class="clock num" hidden></div>' : ''}
    </div>`);
    this.top = this.root.querySelector('.ptop');
    this.caps = this.root.querySelector('.captures');
    this.clockEl = this.root.querySelector('.clock');
    this.speechEl = this.root.querySelector('.pspeech');
    this.lowWarned = false;
  }

  setPlayer({ username, rating, ratingDiff, bot, botColor, provisional, look }) {
    this.root.querySelector('.pav').innerHTML = String(avatar(username, 36, bot ? { color: botColor } : null, bot ? null : look));
    const nameHtml = bot
      ? html`<span class="pname">${username}</span>`
      : nameTag(username, look, { cls: 'pname' });
    const diff = ratingDiff == null ? '' : html`<span class="pdiff ${ratingDiff >= 0 ? 'up' : 'down'}">${ratingDiff >= 0 ? '+' : ''}${ratingDiff}</span>`;
    this.top.innerHTML = String(html`${nameHtml}${rating ? html`<span class="prating num">(${rating}${provisional ? '?' : ''})</span>` : ''}${diff}`);
  }

  // captured: list of piece letters this player has taken (opponent's pieces)
  setCaptures(captured, oppColor, advantage) {
    const order = ['p', 'n', 'b', 'r', 'q'];
    const sorted = [...captured].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    let prev = null;
    const parts = sorted.map((p) => {
      const cls = prev && prev !== p ? 'cap newtype' : 'cap';
      prev = p;
      return `<span class="${cls}" style="background-image:${pieceUrl(oppColor + p.toUpperCase()).replace(/"/g, "'")}"></span>`;
    });
    if (advantage > 0) parts.push(`<span class="adv">+${advantage}</span>`);
    this.caps.innerHTML = parts.join('');
  }

  setClock(ms, running, { lowAt = 20000, tickSound = true } = {}) {
    if (!this.clockEl) return;
    if (ms == null) { this.clockEl.hidden = true; return; }
    this.clockEl.hidden = false;
    this.clockEl.textContent = formatClock(ms);
    this.clockEl.classList.toggle('running', !!running);
    const low = ms < lowAt;
    this.clockEl.classList.toggle('low', low);
    if (running && low && !this.lowWarned && tickSound) { this.lowWarned = true; sound.lowTime(); }
    if (!low) this.lowWarned = false;
  }

  say(text, ms = 5000) {
    clearTimeout(this.sayTimer);
    if (!text) { this.speechEl.innerHTML = ''; return; }
    this.speechEl.innerHTML = String(html`<span class="speech">${text}</span>`);
    this.sayTimer = setTimeout(() => { this.speechEl.innerHTML = ''; }, ms);
  }
}

// ------------------------------------------------------------- move list

export class MoveList {
  constructor(onSelect) {
    this.root = el('<div class="moves"></div>');
    this.onSelect = onSelect;
    this.root.addEventListener('click', (e) => {
      const m = e.target.closest('.mv');
      if (m) onSelect(+m.dataset.ply);
    });
  }

  // sans: SAN list; cur: ply currently shown (0 = start); tags: {ply: {cls, text}}
  render(sans, cur, { startBlack = false, startNumber = 1, tags = {}, empty = 'No moves yet.' } = {}) {
    if (!sans.length) {
      this.root.innerHTML = String(html`<div class="moves-empty">${empty}</div>`);
      this.root.style.display = 'block';
      return;
    }
    this.root.style.display = '';
    const out = [];
    let num = startNumber;
    let i = 0;
    const cell = (ply) => {
      const san = sans[ply - 1];
      const t = tags[ply];
      return `<span class="mv${ply === cur ? ' cur' : ''}" data-ply="${ply}">${escapeHtml(san)}${t?.text ? `<span class="tag ${t.cls}">${t.text}</span>` : ''}</span>`;
    };
    if (startBlack) {
      out.push(`<span class="mn">${num}.</span><span class="mv">…</span>${cell(1)}`);
      i = 1; num++;
    }
    for (; i < sans.length; i += 2) {
      out.push(`<span class="mn">${num}.</span>${cell(i + 1)}${i + 1 < sans.length ? cell(i + 2) : '<span></span>'}`);
      num++;
    }
    this.root.innerHTML = out.join('');
    const curEl = this.root.querySelector('.mv.cur');
    const scroller = this.root.closest('.panel-body');
    if (scroller) {
      if (cur === sans.length) scroller.scrollTop = scroller.scrollHeight;
      else if (curEl) {
        const r = curEl.getBoundingClientRect(), s = scroller.getBoundingClientRect();
        if (r.top < s.top || r.bottom > s.bottom) curEl.scrollIntoView({ block: 'nearest' });
      }
    }
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// Navigation buttons + keyboard arrows.
export function navButtons(onNav) {
  const root = el(html`<div class="navbtns">
    <button class="btn" data-n="first" title="Start (Home)">${icon('first')}</button>
    <button class="btn" data-n="prev" title="Back (←)">${icon('prev')}</button>
    <button class="btn" data-n="next" title="Forward (→)">${icon('next')}</button>
    <button class="btn" data-n="last" title="Latest (End)">${icon('last')}</button>
  </div>`);
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-n]');
    if (b) onNav(b.dataset.n);
  });
  const onKey = (e) => {
    if (e.target.closest('input, textarea, select')) return;
    const map = { ArrowLeft: 'prev', ArrowRight: 'next', Home: 'first', End: 'last', ArrowUp: 'first', ArrowDown: 'last' };
    if (map[e.key]) { e.preventDefault(); onNav(map[e.key]); }
  };
  document.addEventListener('keydown', onKey);
  return { root, destroy: () => document.removeEventListener('keydown', onKey) };
}

// ------------------------------------------------------------ result modal

const REASONS = {
  checkmate: 'by checkmate',
  resignation: 'by resignation',
  timeout: 'on time',
  stalemate: 'by stalemate',
  'insufficient material': 'by insufficient material',
  'threefold repetition': 'by threefold repetition',
  'fifty-move rule': 'by the fifty-move rule',
  agreement: 'by agreement',
  'timeout vs insufficient material': 'timeout, but the opponent could not win',
  aborted: 'Game aborted',
};

export function describeResult(result, reason, you) {
  if (reason === 'player banned') return { title: 'Game cancelled', why: 'A player was banned, so ratings were restored', outcome: 'none' };
  if (result === '*') return { title: 'Game aborted', why: reason === 'aborted' ? 'No rating change.' : `${reason.charAt(0).toUpperCase() + reason.slice(1)}${/[.!?]$/.test(reason) ? '' : '.'} No rating change.`, outcome: 'none' };
  const winner = result === '1-0' ? 'w' : result === '0-1' ? 'b' : null;
  let title;
  let outcome = winner ? 'decisive' : 'draw';
  if (!winner) title = 'Draw';
  else if (you) { title = winner === you ? 'You won' : 'You lost'; outcome = winner === you ? 'win' : 'loss'; }
  else title = winner === 'w' ? 'White won' : 'Black won';
  const why = REASONS[reason] || reason || '';
  return { title, why: why.charAt(0).toUpperCase() + why.slice(1), outcome };
}

// pool: { pool, season, dynamic } of a rated game, to name the rating that changed.
export function showResult({ result, reason, you, white, black, pool = null, ratingAfter, buttons = [], review = null }) {
  const d = describeResult(result, reason, you);
  const winner = result === '1-0' ? 'w' : result === '0-1' ? 'b' : null;
  const face = (p, c) => html`<div class="face${winner === c ? ' won' : ''}">
    ${avatar(p.username, 56, p.bot ? { color: p.botColor } : null, p.bot ? null : p.look)}<span>${p.bot ? p.username : nameTag(p.username, p.look, { link: false })}</span></div>`;
  const myDiff = you ? (you === 'w' ? white.ratingDiff : black.ratingDiff) : null;
  const box = el(html`<div class="result-modal">
    <h2>${d.title}</h2>
    <div class="why">${d.why}</div>
    <div class="faces">${face(white, 'w')}<span class="vs">vs</span>${face(black, 'b')}</div>
    ${myDiff != null ? html`<p class="rating-change">${poolLabel(pool)} rating
      <b class="num">${ratingAfter ?? ''}</b>
      <span class="pdiff ${myDiff >= 0 ? 'up' : 'down'}">(${myDiff >= 0 ? '+' : ''}${myDiff})</span></p>` : ''}
    ${review ? html`<div class="result-review"></div>` : ''}
    <div class="btns"></div>
  </div>`);
  const m = modal(box);
  if (review) review.attachModal(box.querySelector('.result-review'));
  const row = box.querySelector('.btns');
  buttons.forEach((b, i) => {
    const btn = el(html`<button class="btn ${b.primary ? 'btn-primary' : ''} ${buttons.length % 2 && i === buttons.length - 1 ? 'wide' : ''}">${b.label}</button>`);
    btn.onclick = () => { if (b.keepOpen !== true) m.close(); b.onClick(btn); };
    row.append(btn);
  });
  sound.end();
  return m;
}

// ------------------------------------------------------------ engine client

// Talks to the engine worker. A new search cancels the previous one by
// restarting the worker, since a busy worker cannot read messages.
export class EngineClient {
  constructor() { this.worker = null; this.seq = 0; this.pending = null; }

  _spawn() {
    this.worker = new Worker('/js/engine-worker.js', { type: 'module' });
    this.worker.onmessage = (e) => {
      const msg = e.data;
      const p = this.pending;
      if (!p || msg.id !== p.id) return;
      if (msg.type === 'info') p.onInfo?.(msg);
      else if (msg.type === 'done') { this.pending = null; p.resolve(msg); }
      else if (msg.type === 'error') { this.pending = null; p.reject(new Error(msg.message)); }
    };
  }

  stop() {
    if (this.pending) {
      this.worker?.terminate();
      this.worker = null;
      this.pending.resolve(null);
      this.pending = null;
    }
  }

  run(msg, onInfo) {
    this.stop();
    if (!this.worker) this._spawn();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending = { id, resolve, reject, onInfo };
      this.worker.postMessage({ ...msg, id });
    });
  }

  botMove(fen, moves, bot) { return this.run({ type: 'bot', fen, moves, bot }); }
  analyze(fen, moves, opts, onInfo) { return this.run({ type: 'analyze', fen, moves, ...opts }, onInfo); }

  destroy() { this.stop(); this.worker?.terminate(); this.worker = null; }
}

export function categoryIcon(cat, size = 16) { return icon(cat, size); }

// Shared page frame for the play / review screens.
export function gameShell({ evalbar = false } = {}) {
  const root = el(`<div class="game${evalbar ? ' with-eval' : ''}">
    ${evalbar ? '<div class="evalbar"><div class="fill"></div><span class="txt top"></span><span class="txt bottom"></span></div>' : ''}
    <div class="board-col"><div class="slot-top"></div><div class="board-wrap"></div><div class="slot-bottom"></div></div>
    <aside class="panel"></aside>
  </div>`);
  return {
    root,
    boardWrap: root.querySelector('.board-wrap'),
    top: root.querySelector('.slot-top'),
    bottom: root.querySelector('.slot-bottom'),
    panel: root.querySelector('.panel'),
    evalbar: root.querySelector('.evalbar'),
  };
}

// Snapshot of a position for the board, built after each move.
export function frameOf(chess, info) {
  return {
    pieces: chess.pieces(),
    lastMove: info ? [info.from, info.to] : null,
    check: chess.checkSquare(),
    material: chess.material(),
    fen: chess.fen(),
    info,
  };
}
