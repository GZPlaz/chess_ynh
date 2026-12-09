// Engine assist ("cheats"): only for accounts the site owner switched it on
// for. On the player's turn the engine runs in this browser and points at its
// preferred move. Used by live games and bot games.

import { html, icon } from './dom.js';
import { StockfishClient } from './stockfish.js';
import { formatScore } from '/shared/engine.js';

export class EngineAssist {
  constructor(slot, board) {
    this.slot = slot;
    this.board = board;
    this.engine = null;
    this.key = null;
    this.hidden = sessionStorage.getItem('rk.assistHidden') === '1';
    this.last = null;
    slot.addEventListener('click', (e) => {
      if (!e.target.closest('[data-assist-toggle]')) return;
      this.hidden = !this.hidden;
      sessionStorage.setItem('rk.assistHidden', this.hidden ? '1' : '');
      this.key = null;
      if (this.last) this.update(this.last);
    });
  }

  // active: game in progress; myTurn: our move at the latest position;
  // clockMs: our remaining time, or null with no clock.
  update({ active, myTurn, startFen, moves, clockMs = null }) {
    this.last = { active, myTurn, startFen, moves, clockMs };
    this.slot.hidden = !active;
    const key = active && myTurn && !this.hidden ? `${startFen}|${moves.join(' ')}` : (active ? (this.hidden ? 'hidden' : 'wait') : 'off');
    if (key === this.key) return;
    this.key = key;
    this.engine ??= new StockfishClient();
    this.engine.stop();
    this.board.setAutoArrows([]);
    if (!active) { this.slot.innerHTML = ''; return; }
    const head = html`<span class="assist-label">${icon('bulb', 15)} Engine</span>
      <button class="btn btn-ghost btn-sm" data-assist-toggle>${this.hidden ? 'Show' : 'Hide'}</button>`;
    const show = (extra) => { this.slot.innerHTML = String(html`<div class="assist">${head}${extra}</div>`); };
    if (this.hidden) return show('');
    if (!myTurn) return show(html`<span class="faint small">Waits for your move.</span>`);
    show(html`<span class="faint small">Thinking…</span>`);
    // Stay well inside the clock: about a thirtieth of what is left, capped at two seconds.
    const timeMs = clockMs == null ? 2000 : Math.max(150, Math.min(2000, clockMs / 30));
    const paint = (info) => {
      if (this.key !== key || !info?.uci?.[0]) return;
      const u = info.uci[0];
      this.board.setAutoArrows([{ from: u.slice(0, 2), to: u.slice(2, 4), kind: 'engine', opacity: 0.75 }]);
      show(html`<span><strong>${info.san[0]}</strong> <span class="faint small num">${formatScore(info.score, true)} · depth ${info.depth}</span></span>`);
    };
    this.engine.analyze(startFen, moves, { timeMs, depth: 20 }, paint).then(paint).catch(() => {});
  }

  destroy() { this.engine?.destroy(); this.engine = null; }
}
