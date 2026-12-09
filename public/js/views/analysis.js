// Analysis board with a live engine, and game review: every move is
// checked by the engine, then marked as an inaccuracy, mistake or blunder.

import { get } from '../api.js';
import { html, el, icon, toast, modal, copyText } from '../dom.js';
import { Chess, parsePgn, START_FEN } from '/shared/chess.js';
import { MATE, formatScore } from '/shared/engine.js';
import { Board } from '../board.js';
import { PlayerBar, MoveList, navButtons, gameShell, frameOf, EngineClient } from '../components.js';
import { sound } from '../sound.js';

const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const toCp = (s) => (Math.abs(s) > MATE - 200 ? (s > 0 ? 10000 : -10000) : Math.max(-3000, Math.min(3000, s)));

export default async function analysis(root, { query }) {
  let startFen = START_FEN;
  let line = [];
  let meta = null; // { white, black, result, reason, id }

  try {
    if (query.get('game')) {
      const { game } = await get(`/api/games/${encodeURIComponent(query.get('game'))}`);
      line = game.moves;
      meta = { white: game.white, black: game.black, result: game.result, reason: game.reason, id: game.id };
    } else if (query.get('moves')) {
      line = query.get('moves').split(',').filter(Boolean);
    } else if (query.get('fen')) {
      startFen = new Chess(query.get('fen')).fen();
    }
  } catch (e) { toast(e.message, 'error'); }

  let chess, frames;
  function rebuild() {
    chess = new Chess(startFen);
    frames = [frameOf(chess, null)];
    const ok = [];
    for (const u of line) {
      const info = chess.move(u);
      if (!info) break;
      ok.push(info.uci);
      frames.push(frameOf(chess, info));
    }
    line = ok;
  }
  rebuild();
  let ply = meta ? 0 : frames.length - 1;
  let orientation = 'w';
  let engineOn = true;
  let review = null; // { evals: [], best: [], tags: {}, acc: {w,b}, counts }
  let reviewing = false;

  const engine = new EngineClient();
  const reviewEngine = new EngineClient();

  // ------------------------------------------------------------ layout
  const shell = gameShell({ evalbar: true });
  root.append(shell.root);
  const topBar = new PlayerBar({ clock: false }), bottomBar = new PlayerBar({ clock: false });
  shell.top.append(topBar.root);
  shell.bottom.append(bottomBar.root);
  shell.evalbar.style.marginTop = '54px';
  shell.panel.innerHTML = String(html`
    <div class="panel-head row between">
      <div>
        <div class="title">${meta ? 'Game review' : 'Analysis board'}</div>
        <div class="small faint">${meta ? `${meta.white.username} vs ${meta.black.username} · ${meta.result}` : 'Play moves for both sides, or load a game.'}</div>
      </div>
      <label class="check small" style="padding:0" title="Engine on/off"><input type="checkbox" data-engine checked> Engine</label>
    </div>
    <div class="engine-line"></div>
    <div class="note-slot"></div>
    <div class="review-slot"></div>
    <div class="panel-body"></div>
    <div class="panel-foot"><div class="nav-slot"></div>
      <div class="actions">
        <button class="btn btn-sm" data-a="load">${icon('plus', 16)} Load PGN / FEN</button>
        <button class="btn btn-sm" data-a="copy">${icon('link', 16)} Copy PGN</button>
        <button class="btn btn-sm btn-icon" data-a="flip" title="Flip board (f)">${icon('flip', 16)}</button>
      </div>
    </div>`);
  const lineEl = shell.panel.querySelector('.engine-line');
  const reviewSlot = shell.panel.querySelector('.review-slot');
  const noteSlot = shell.panel.querySelector('.note-slot');
  const moveList = new MoveList((p) => goTo(p));
  shell.panel.querySelector('.panel-body').append(moveList.root);
  const nav = navButtons((n) => goTo({ first: 0, prev: ply - 1, next: ply + 1, last: frames.length - 1 }[n]));
  shell.panel.querySelector('.nav-slot').append(nav.root);

  const board = new Board(shell.boardWrap, {
    orientation,
    movable: 'both',
    onMove: (from, to, promo) => {
      const uci = from + to + (promo || '');
      if (line[ply] === uci) { goTo(ply + 1); return; }
      const c = new Chess(frames[ply].fen);
      const info = c.move(uci);
      if (!info) return;
      line = [...line.slice(0, ply), info.uci];
      rebuild();
      if (review) { review = null; renderReview(); }
      ply = frames.length - 1;
      sound.forMove(info, !!frames[ply].check);
      render();
    },
  });

  // ------------------------------------------------------------ render

  function renderPlayers() {
    const top = orientation === 'w' ? 'b' : 'w';
    const f = frames[ply];
    for (const [bar, c] of [[topBar, top], [bottomBar, orientation]]) {
      const p = meta ? (c === 'w' ? meta.white : meta.black) : { username: c === 'w' ? 'White' : 'Black', bot: true };
      bar.setPlayer({ ...p, botColor: c === 'w' ? '#a89f8c' : '#4a443a' });
      const opp = c === 'w' ? 'b' : 'w';
      bar.setCaptures(f.material.captured[opp], opp, c === 'w' ? f.material.diff : -f.material.diff);
    }
    shell.evalbar.classList.toggle('flipped', orientation === 'b');
  }

  function render(animate = true) {
    const f = frames[ply];
    const c = new Chess(f.fen);
    board.set({ orientation, movable: 'both', turn: c.turnColor(), dests: c.legalDests() });
    board.setPosition(f.pieces, { lastMove: f.lastMove, check: f.check, animate });
    board.setAutoArrows([]);
    renderPlayers();
    const startBlack = startFen.split(' ')[1] === 'b';
    moveList.render(chess.sanHistory, ply, {
      startBlack, startNumber: +startFen.split(' ')[5] || 1,
      tags: review?.tags || {}, empty: 'Make a move on the board, or load a game.',
    });
    renderComment();
    analyse();
  }

  function goTo(p) {
    if (p == null || p < 0 || p >= frames.length || p === ply) return;
    ply = p;
    const info = frames[ply].info;
    if (info) sound.forMove(info, !!frames[ply].check);
    render();
  }

  function setEval(scoreWhite) {
    const bar = shell.evalbar;
    let pct;
    if (Math.abs(scoreWhite) > MATE - 200) pct = scoreWhite > 0 ? 100 : 0;
    else pct = winPct(scoreWhite);
    bar.querySelector('.fill').style.height = `${pct}%`;
    const txt = formatScore(scoreWhite, true).replace('+', '');
    const whiteAhead = scoreWhite >= 0;
    const bottomIsWhite = orientation === 'w';
    bar.querySelector('.txt.bottom').textContent = whiteAhead === bottomIsWhite ? txt.replace('-', '') : '';
    bar.querySelector('.txt.top').textContent = whiteAhead !== bottomIsWhite ? txt.replace('-', '') : '';
    bar.querySelector('.txt.bottom').style.color = bottomIsWhite ? '#2c261e' : '#efe7d6';
    bar.querySelector('.txt.top').style.color = bottomIsWhite ? '#efe7d6' : '#2c261e';
  }

  let analyseTimer = null;
  function analyse() {
    clearTimeout(analyseTimer);
    engine.stop();
    const f = frames[ply];
    const c = new Chess(f.fen);
    const st = c.status();
    if (st.over) {
      lineEl.innerHTML = String(html`<span class="score">${st.result}</span><span class="muted">${st.reason}</span>`);
      setEval(st.result === '1-0' ? MATE : st.result === '0-1' ? -MATE : 0);
      return;
    }
    if (!engineOn) { lineEl.innerHTML = '<span class="faint">Engine off.</span>'; return; }
    lineEl.innerHTML = '<span class="faint">Thinking…</span>';
    analyseTimer = setTimeout(() => {
      engine.analyze(startFen, line.slice(0, ply), { timeMs: 6000, depth: 24 }, (info) => {
        if (info.depth < 4 && info.depth > 1) return;
        const white = c.turnColor() === 'w';
        const num = +f.fen.split(' ')[5];
        let txt = '';
        info.san.slice(0, 8).forEach((san, i) => {
          const isWhite = white ? i % 2 === 0 : i % 2 === 1;
          const n = num + Math.floor((i + (white ? 0 : 1)) / 2);
          if (isWhite) txt += `${n}. ${san} `;
          else txt += (i === 0 ? `${n}… ` : '') + `${san} `;
        });
        lineEl.innerHTML = String(html`<span class="score">${formatScore(info.score, true)}</span>
          <span class="faint small">depth ${info.depth}</span><div class="pv">${txt}</div>`);
        setEval(info.score);
        if (info.uci[0]) board.setAutoArrows([{ from: info.uci[0].slice(0, 2), to: info.uci[0].slice(2, 4), kind: 'engine', opacity: 0.65 }]);
      }).catch(() => {});
    }, 120);
  }

  // ------------------------------------------------------------ review

  function renderReview() {
    if (!line.length) { reviewSlot.innerHTML = ''; return; }
    if (reviewing) {
      reviewSlot.innerHTML = String(html`<div class="review-summary"><div class="row between small"><span>Reviewing moves…</span><span class="num prog-txt"></span></div>
        <div class="progress" style="margin-top:8px"><div style="width:0"></div></div></div>`);
      return;
    }
    if (!review) {
      reviewSlot.innerHTML = String(html`<div class="review-summary row between">
        <span class="small muted">Let the engine go through every move.</span>
        <button class="btn btn-sm btn-primary" data-a="review">${icon('chart', 16)} Review game</button></div>`);
      return;
    }
    const names = meta ? { w: meta.white.username, b: meta.black.username } : { w: 'White', b: 'Black' };
    const r = review;
    reviewSlot.innerHTML = String(html`<div class="review-summary">
      <svg class="evalgraph" viewBox="0 0 300 70" preserveAspectRatio="none">${graph(r.evals)}</svg>
      <div class="acc" style="margin-top:10px">
        <span></span><span class="label">${names.w}</span><span class="label">${names.b}</span>
        <span class="muted">Accuracy</span><span class="big num">${r.acc.w}</span><span class="big num">${r.acc.b}</span>
        <span class="tag-inaccuracy">Inaccuracies ?!</span><span class="num">${r.counts.w.inaccuracy}</span><span class="num">${r.counts.b.inaccuracy}</span>
        <span class="tag-mistake">Mistakes ?</span><span class="num">${r.counts.w.mistake}</span><span class="num">${r.counts.b.mistake}</span>
        <span class="tag-blunder">Blunders ??</span><span class="num">${r.counts.w.blunder}</span><span class="num">${r.counts.b.blunder}</span>
      </div></div>`);
    const g = reviewSlot.querySelector('.evalgraph');
    g.onclick = (e) => {
      const rect = g.getBoundingClientRect();
      goTo(Math.round(((e.clientX - rect.left) / rect.width) * (frames.length - 1)));
    };
  }

  function graph(evals) {
    const n = evals.length - 1 || 1;
    const pts = evals.map((s, i) => [(i / n) * 300, 70 - (winPct(toCp(s)) / 100) * 70]);
    const area = `M0,70 ${pts.map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`).join(' ')} L300,70 Z`;
    const cx = (ply / n) * 300;
    return `<path d="${area}" fill="#efe7d6"/><line x1="0" x2="300" y1="35" y2="35" stroke="#7a7262" stroke-width=".6" stroke-dasharray="3 3"/>
      <line x1="${cx}" x2="${cx}" y1="0" y2="70" stroke="#e2a640" stroke-width="1.5"/>`;
  }

  function renderComment() {
    noteSlot.innerHTML = '';
    if (!review) return;
    const g = reviewSlot.querySelector('.evalgraph');
    if (g) g.innerHTML = graph(review.evals);
    if (ply === 0) return;
    const t = review.tags[ply];
    const bestUci = review.best[ply - 1];
    if (!t || !bestUci) return;
    const c = new Chess(frames[ply - 1].fen);
    const m = c.parseMove(bestUci);
    const better = m !== null ? c.san(m) : null;
    const label = { blunder: 'a blunder', mistake: 'a mistake', inaccuracy: 'an inaccuracy' }[t.kind];
    noteSlot.innerHTML = String(html`<div class="engine-line small" style="min-height:0">
      <b class="${t.cls}">${chess.sanHistory[ply - 1]}${t.text}</b> is ${label}.${better ? html` Better was <b>${better}</b>.` : ''}</div>`);
  }

  async function runReview() {
    if (reviewing || !line.length) return;
    reviewing = true;
    renderReview();
    const evals = [], best = [];
    for (let i = 0; i < frames.length; i++) {
      const c = new Chess(frames[i].fen);
      const st = c.status();
      if (st.over) {
        evals.push(st.result === '1-0' ? MATE : st.result === '0-1' ? -MATE : 0);
        best.push(null);
      } else {
        const r = await reviewEngine.analyze(startFen, line.slice(0, i), { timeMs: 450, depth: 14 });
        if (!r) { reviewing = false; return; } // cancelled
        evals.push(r.score);
        best.push(r.best);
      }
      const bar = reviewSlot.querySelector('.progress > div');
      if (bar) bar.style.width = `${((i + 1) / frames.length) * 100}%`;
      const txt = reviewSlot.querySelector('.prog-txt');
      if (txt) txt.textContent = `${i + 1} / ${frames.length}`;
    }
    const tags = {};
    const accs = { w: [], b: [] };
    const counts = { w: { inaccuracy: 0, mistake: 0, blunder: 0 }, b: { inaccuracy: 0, mistake: 0, blunder: 0 } };
    const firstWhite = startFen.split(' ')[1] === 'w';
    for (let i = 0; i < line.length; i++) {
      const mover = (i % 2 === 0) === firstWhite ? 'w' : 'b';
      const sign = mover === 'w' ? 1 : -1;
      const before = winPct(sign * toCp(evals[i]));
      const after = winPct(sign * toCp(evals[i + 1]));
      const drop = Math.max(0, before - after);
      accs[mover].push(Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * drop) - 3.1669)));
      if (line[i] === best[i]) continue;
      let kind = null;
      if (drop >= 30) kind = 'blunder'; else if (drop >= 20) kind = 'mistake'; else if (drop >= 10) kind = 'inaccuracy';
      if (kind) {
        counts[mover][kind]++;
        tags[i + 1] = { kind, cls: `tag-${kind}`, text: { blunder: '??', mistake: '?', inaccuracy: '?!' }[kind] };
      }
    }
    const avg = (a) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : '–');
    review = { evals, best, tags, counts, acc: { w: avg(accs.w), b: avg(accs.b) } };
    reviewing = false;
    renderReview();
    render(false);
  }

  // ------------------------------------------------------------ actions

  shell.panel.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const a = b.dataset.a;
    if (a === 'flip') { orientation = orientation === 'w' ? 'b' : 'w'; render(false); }
    if (a === 'review') runReview();
    if (a === 'copy') {
      const c = new Chess(startFen);
      line.forEach((u) => c.move(u));
      const h = meta ? { White: meta.white.username, Black: meta.black.username, Result: meta.result } : {};
      copyText(c.pgn(h));
    }
    if (a === 'load') loadDialog();
  });
  shell.panel.querySelector('[data-engine]').onchange = (e) => {
    engineOn = e.target.checked;
    if (!engineOn) { engine.stop(); board.setAutoArrows([]); }
    analyse();
  };
  const onKey = (e) => {
    if (e.target.closest('input, textarea')) return;
    if (e.key === 'f') { orientation = orientation === 'w' ? 'b' : 'w'; render(false); }
  };
  document.addEventListener('keydown', onKey);

  function loadDialog() {
    const box = el(html`<div><h2>Load a position or game</h2>
      <p class="muted small">Paste a FEN or a PGN.</p>
      <textarea class="input" rows="8" placeholder="1. e4 e5 2. Nf3 Nc6 …"></textarea>
      <div class="form-error"></div>
      <button class="btn btn-primary btn-block">Load</button></div>`);
    const m = modal(box, { className: 'modal-wide' });
    box.querySelector('textarea').focus();
    box.querySelector('button.btn-primary').onclick = () => {
      const text = box.querySelector('textarea').value.trim();
      try {
        if (/^([rnbqkpRNBQKP1-8]+\/){7}[rnbqkpRNBQKP1-8]+\s+[wb]/.test(text)) {
          startFen = new Chess(text).fen();
          line = [];
          meta = null;
        } else {
          const { headers, game } = parsePgn(text);
          startFen = game.startFen;
          line = game.moveHistory.map((x) => x.uci);
          meta = headers.White ? { white: { username: headers.White, bot: true }, black: { username: headers.Black || '?', bot: true }, result: headers.Result || '*' } : null;
        }
        rebuild();
        review = null;
        ply = 0;
        renderReview();
        render(false);
        m.close();
      } catch (err) {
        box.querySelector('.form-error').textContent = err.message;
      }
    };
  }

  renderReview();
  render(false);
  if (meta && line.length) runReview();
  document.title = 'Analysis · Rookery';

  return () => {
    clearTimeout(analyseTimer);
    engine.destroy();
    reviewEngine.destroy();
    nav.destroy();
    board.destroy();
    document.removeEventListener('keydown', onKey);
    document.title = 'Rookery';
  };
}
