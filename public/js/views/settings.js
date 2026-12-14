import { post } from '../api.js';
import { html, el, toast, icon, POOL_NAMES, POOL_HELP } from '../dom.js';
import { settings, BOARD_THEMES, RATING_CHOICES } from '../settings.js';
import { store } from '../app.js';
import { Board } from '../board.js';
import { Chess } from '/shared/chess.js';

const TOGGLES = [
  ['sound', 'Sounds', 'Move, capture and low-time sounds.'],
  ['showDests', 'Show legal moves', 'Dots on the squares the selected piece can go to.'],
  ['highlightLast', 'Highlight last move', 'Tint the squares of the move just played.'],
  ['coordinates', 'Board coordinates', 'Letters and numbers along the edges.'],
  ['premoves', 'Premoves', 'Queue your next move while your opponent is thinking.'],
  ['autoQueen', 'Always promote to queen', 'Skip the promotion picker.'],
  ['confirmResign', 'Confirm before resigning', 'Click resign twice, so a slip does not cost a game.'],
];

export default function settingsView(root) {
  const page = el(html`<div class="page">
    <div class="page-title"><h1>Settings</h1><span class="muted">Stored in this browser.</span></div>
    <div class="cols">
      <div class="stack">
        <div class="card">
          <h2>Board</h2>
          <div class="themes">${Object.entries(BOARD_THEMES).map(([k, t]) => html`
            <button class="theme" data-theme="${k}"><div class="mini" style="background:repeating-conic-gradient(${t.dark} 0 25%, ${t.light} 0 50%) 0 0 / 50% 50%"></div><span>${t.name}</span></button>`)}</div>
          <div class="field" style="margin-top:16px"><span>Piece animation</span>
            <div class="seg" data-anim><button data-v="0">Off</button><button data-v="100">Fast</button><button data-v="160">Normal</button><button data-v="260">Slow</button></div>
          </div>
        </div>
        <div class="card">
          <h2>Rating</h2>
          <div class="field"><span>Rating shown next to your name</span>
            <div class="seg" data-rating>${RATING_CHOICES.map((c) => html`<button data-v="${c}" title="${POOL_HELP[c]}">${icon(c, 15)} ${POOL_NAMES[c]}</button>`)}</div>
            <p class="faint small" style="margin:8px 0 0">Also the leaderboard you see first. Both ratings are on your profile.</p>
          </div>
        </div>
        <div class="card">
          <h2>Gameplay</h2>
          ${TOGGLES.map(([k, label, hint]) => html`<label class="check"><input type="checkbox" data-k="${k}">
            <span><b style="font-weight:600">${label}</b><br><span class="faint small">${hint}</span></span></label>`)}
        </div>
        ${store.me ? html`<div class="card">
          <h2>Password</h2>
          <form class="pw" style="max-width:360px">
            <label class="field"><span>Current password</span><input class="input" type="password" name="current" autocomplete="current-password"></label>
            <label class="field"><span>New password</span><input class="input" type="password" name="next" autocomplete="new-password" minlength="8"></label>
            <div class="form-error"></div>
            <button class="btn">Change password</button>
          </form>
        </div>` : ''}
      </div>
      <div><div class="preview"></div><p class="faint small" style="margin-top:10px">Preview. Try dragging a piece.</p></div>
    </div>
  </div>`);
  root.append(page);

  const chess = new Chess('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 1 5');
  const board = new Board(page.querySelector('.preview'), {
    movable: 'both', turn: 'w', dests: chess.legalDests(),
    onMove: (f, t, p) => {
      const info = chess.move({ from: f, to: t, promotion: p });
      board.set({ turn: chess.turnColor(), dests: chess.legalDests() });
      board.setPosition(chess.pieces(), { lastMove: [info.from, info.to], check: chess.checkSquare() });
    },
  });
  board.setPosition(chess.pieces(), { lastMove: ['c8', 'c5'], animate: false });

  function render() {
    page.querySelectorAll('[data-theme]').forEach((b) => b.classList.toggle('on', b.dataset.theme === settings.get('theme')));
    page.querySelectorAll('[data-anim] button').forEach((b) => b.classList.toggle('on', +b.dataset.v === settings.get('animation')));
    page.querySelectorAll('[data-k]').forEach((i) => { i.checked = !!settings.get(i.dataset.k); });
    page.querySelectorAll('[data-rating] button').forEach((b) => b.classList.toggle('on', b.dataset.v === settings.get('displayRating')));
  }
  render();
  page.querySelectorAll('[data-theme]').forEach((b) => { b.onclick = () => { settings.set('theme', b.dataset.theme); render(); }; });
  page.querySelectorAll('[data-anim] button').forEach((b) => { b.onclick = () => { settings.set('animation', +b.dataset.v); render(); }; });
  page.querySelectorAll('[data-k]').forEach((i) => { i.onchange = () => settings.set(i.dataset.k, i.checked); });
  page.querySelectorAll('[data-rating] button').forEach((b) => { b.onclick = () => { settings.set('displayRating', b.dataset.v); render(); }; });

  const pw = page.querySelector('.pw');
  if (pw) {
    pw.onsubmit = async (e) => {
      e.preventDefault();
      const err = pw.querySelector('.form-error');
      err.textContent = '';
      try {
        await post('/api/me/password', { current: pw.current.value, next: pw.next.value });
        pw.reset();
        toast('Password changed. Other devices have been signed out.', 'good');
      } catch (ex) { err.textContent = ex.message; }
    };
  }
  return () => board.destroy();
}
