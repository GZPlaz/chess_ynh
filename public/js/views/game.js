// Live game against a person (also used to watch and to replay finished games).

import { get, post, stream } from '../api.js';
import { html, el, icon, nameTag, toast, tcLabel, CATEGORY_NAMES, POOL_NAMES } from '../dom.js';
import { Chess, START_FEN } from '/shared/chess.js';
import { Board } from '../board.js';
import { PlayerBar, MoveList, navButtons, showResult, describeResult, gameShell, frameOf } from '../components.js';
import { settings } from '../settings.js';
import { sound } from '../sound.js';
import { store, navigate, refreshMe } from '../app.js';
import { ReviewCard } from '../review.js';
import { openReport } from '../report.js';
import { EngineAssist } from '../assist.js';

export default async function gameView(root, { id }) {
  let data;
  try {
    data = await get(`/api/games/${id}`);
  } catch (e) {
    root.append(el(html`<div class="page empty-state"><h1>Game not found</h1><p>${e.message}</p><a class="btn" href="/play">Find a game</a></div>`));
    return;
  }
  let s = data.game;
  const you = data.you; // 'w' | 'b' | null
  const isBotGame = !!(s.white.bot || s.black.bot);

  let chess = new Chess();
  let frames = [frameOf(chess, null)];
  const pushMove = (uci) => {
    const info = chess.move(uci);
    if (info) frames.push(frameOf(chess, info));
    return info;
  };
  s.moves.forEach(pushMove);
  let viewPly = s.moves.length;
  let orientation = you || 'w';
  let premove = null;
  let snapshot = { clock: s.clock, at: performance.now(), firstMoveLeft: s.firstMoveLeft };
  let resultShown = s.status !== 'active';
  let unread = 0;
  let tab = 'moves';

  // ------------------------------------------------------------ layout
  const shell = gameShell();
  root.append(shell.root);
  const topBar = new PlayerBar(), bottomBar = new PlayerBar();
  shell.top.append(topBar.root);
  shell.bottom.append(bottomBar.root);

  const catName = isBotGame ? 'Computer' : CATEGORY_NAMES[s.category];
  shell.panel.innerHTML = String(html`
    <div class="panel-head row between">
      <div>
        <div class="title">${icon(s.category === 'computer' ? 'computer' : s.category)} ${s.rated ? 'Rated' : 'Casual'} ${catName}</div>
        ${s.tournamentId ? html`<div class="small"><a href="/tournament/${s.tournamentId}">${icon('trophy', 13)} Tournament game</a></div>` : ''}
        ${s.rated && s.pool ? html`<div class="small pool-line pool-${s.pool}" title="${s.dynamic ? 'You and your opponent asked for different ratings, so this game counts for the one where you are closest.' : ''}">
          ${icon(s.dynamic ? 'dynamic' : s.pool, 13)} ${s.dynamic ? html`<b>Dynamic Elo</b> · counts for ` : 'Counts for '}${POOL_NAMES[s.pool].toLowerCase()}${s.pool === 'season' && s.season ? ` (${s.season})` : ''}</div>` : ''}
        <div class="small faint">${tcLabel(s.initialMs, s.incrementMs)} · ${new Date(s.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</div>
      </div>
      <div class="row" style="gap:2px">
        <button class="btn btn-ghost btn-icon" data-a="flip" title="Flip board (f)">${icon('flip')}</button>
        <a class="btn btn-ghost btn-icon" href="/api/games/${s.id}/pgn" download title="Download PGN">${icon('download')}</a>
        ${you && !isBotGame ? html`<button class="btn btn-ghost btn-icon" data-a="report" title="Report your opponent">${icon('report')}</button>` : ''}
      </div>
    </div>
    <div class="offer-slot"></div>
    <div class="assist-slot" hidden></div>
    <div class="review-slot"></div>
    ${you && !isBotGame ? html`<div class="tabs">
      <button data-tab="moves" class="on">${icon('list', 16)} Moves</button>
      <button data-tab="chat">${icon('chat', 16)} Chat <span class="badge" hidden></span></button>
    </div>` : ''}
    <div class="panel-body"></div>
    <div class="status-line"></div>
    <div class="panel-foot"><div class="nav-slot"></div><div class="actions"></div></div>`);
  const body = shell.panel.querySelector('.panel-body');
  const statusEl = shell.panel.querySelector('.status-line');
  const actionsEl = shell.panel.querySelector('.actions');
  const offerSlot = shell.panel.querySelector('.offer-slot');
  const reviewSlot = shell.panel.querySelector('.review-slot');
  let review = null;
  let reviewTags = {};

  // Free review once the game is over, computed in this browser.
  function startReview() {
    if (review || s.status !== 'ended' || s.moves.length < 2) return null;
    review = new ReviewCard({
      moves: s.moves,
      names: { w: s.white.username, b: s.black.username },
      you,
      analysisUrl: `/analysis?game=${id}`,
      onDone: (r) => { reviewTags = r.tags; renderMoves(); },
      onSelectPly: (p) => goTo(p),
    });
    reviewSlot.append(review.root);
    review.start();
    return review;
  }
  const badge = shell.panel.querySelector('.badge');

  const moveList = new MoveList((ply) => goTo(ply));
  const chatBox = el(`<div class="chat"><div class="chat-log"></div>
    <form><input maxlength="200" placeholder="Say something nice" aria-label="Chat message"></form></div>`);
  const chatLog = chatBox.querySelector('.chat-log');
  body.append(moveList.root);

  const nav = navButtons((n) => {
    const last = frames.length - 1;
    goTo({ first: 0, prev: Math.max(0, viewPly - 1), next: Math.min(last, viewPly + 1), last }[n]);
  });
  shell.panel.querySelector('.nav-slot').append(nav.root);

  shell.panel.querySelectorAll('[data-tab]').forEach((b) => {
    b.onclick = () => {
      tab = b.dataset.tab;
      shell.panel.querySelectorAll('[data-tab]').forEach((x) => x.classList.toggle('on', x === b));
      body.replaceChildren(tab === 'moves' ? moveList.root : chatBox);
      if (tab === 'chat') { unread = 0; badge.hidden = true; chatLog.scrollTop = chatLog.scrollHeight; chatBox.querySelector('input').focus(); }
      else renderMoves();
    };
  });
  chatBox.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const input = chatBox.querySelector('input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    try { await post(`/api/games/${id}/chat`, { text }); } catch (err) { toast(err.message, 'error'); }
  };
  function addChat(m) {
    chatLog.append(el(html`<div class="msg"><b>${nameTag(m.username, m.look, { link: false })}</b>${m.text}</div>`));
    chatLog.scrollTop = chatLog.scrollHeight;
    if (tab !== 'chat' && m.username !== store.me?.username) {
      unread++;
      badge.hidden = false;
      badge.textContent = unread;
    }
  }
  chatLog.append(el('<div class="sys">Chat is only visible to the two players.</div>'));
  for (const m of data.chat || []) addChat(m);
  unread = 0; if (badge) badge.hidden = true;

  // ------------------------------------------------------------ board
  const board = new Board(shell.boardWrap, {
    orientation,
    premove: settings.get('premoves'),
    onMove: (from, to, promo) => playMove(from + to + (promo || '')),
    onPremove: (from, to, promo) => {
      if (!from) { premove = null; board.setPremove(null); return; }
      premove = { from, to, promo };
      board.setPremove([from, to]);
    },
  });

  function renderBoard(animate = true) {
    const f = frames[viewPly];
    const atEnd = viewPly === frames.length - 1;
    const active = s.status === 'active';
    board.set({
      orientation,
      movable: you && active && atEnd ? you : null,
      turn: chess.turnColor(),
      dests: you && atEnd && active && chess.turnColor() === you ? chess.legalDests() : {},
      viewOnly: !(you && active && atEnd),
    });
    board.setPosition(f.pieces, { lastMove: f.lastMove, check: f.check, animate });
  }

  function renderPlayers() {
    const f = frames[viewPly];
    const top = orientation === 'w' ? 'b' : 'w', bottom = orientation;
    for (const [bar, c] of [[topBar, top], [bottomBar, bottom]]) {
      const p = c === 'w' ? s.white : s.black;
      const opp = c === 'w' ? 'b' : 'w';
      bar.setPlayer({ ...p, ratingDiff: s.status === 'ended' ? p.ratingDiff : null, botColor: '#5b7f9a' });
      const adv = c === 'w' ? f.material.diff : -f.material.diff;
      bar.setCaptures(f.material.captured[opp], opp, adv);
    }
  }

  function renderMoves() {
    if (tab !== 'moves') return;
    moveList.render(chess.sanHistory, viewPly, { tags: reviewTags, empty: s.status === 'active' ? 'The game is about to begin.' : 'No moves were played.' });
  }

  function currentClock(c) {
    const ck = snapshot.clock;
    if (!ck) return null;
    let ms = ck[c];
    if (ck.running === c && s.status === 'active') ms -= performance.now() - snapshot.at;
    return Math.max(0, ms);
  }

  function renderClocks() {
    const top = orientation === 'w' ? 'b' : 'w', bottom = orientation;
    const running = s.status === 'active' ? snapshot.clock?.running : null;
    topBar.setClock(currentClock(top), running === top, { tickSound: false });
    bottomBar.setClock(currentClock(bottom), running === bottom, { tickSound: you === bottom });
    if (s.status === 'active' && s.moves.length < 2 && snapshot.firstMoveLeft != null) {
      renderStatus();
    }
  }

  function renderStatus() {
    const turnName = chess.turnColor() === 'w' ? 'White' : 'Black';
    if (s.status === 'active') {
      if (s.moves.length < 2) {
        const left = Math.max(0, snapshot.firstMoveLeft - (performance.now() - snapshot.at));
        const who = you === chess.turnColor() ? 'You have' : `${turnName} has`;
        statusEl.innerHTML = String(html`${who} <strong class="num">${Math.ceil(left / 1000)}s</strong> to play the first move.`);
      } else if (you) {
        statusEl.innerHTML = chess.turnColor() === you ? '<strong>Your move.</strong>' : 'Waiting for your opponent…';
      } else statusEl.innerHTML = String(html`<strong>${turnName}</strong> to move.`);
    } else {
      const d = describeResult(s.result, s.reason, you);
      statusEl.innerHTML = String(html`<strong>${s.result === '*' ? '' : s.result + ' · '}${d.title}</strong> · ${s.result === '*' || d.title === 'Game cancelled' ? d.why : d.why.toLowerCase()}`);
    }
  }

  let resignArmed = false;
  function renderActions() {
    const parts = [];
    const active = s.status === 'active';
    if (you && active) {
      if (s.moves.length < 2 && !s.tournamentId) parts.push(html`<button class="btn" data-a="abort">${icon('x')} Abort</button>`);
      else if (s.moves.length < 2) parts.push(html`<button class="btn btn-danger" data-a="resign" title="Resign">${icon('flag')} ${resignArmed ? 'Sure?' : 'Resign'}</button>`);
      else {
        parts.push(html`<button class="btn" data-a="draw" ${s.drawOffer === you ? 'disabled' : ''} title="Offer a draw">${icon('half')} ${s.drawOffer === you ? 'Offered' : 'Draw'}</button>`);
        parts.push(html`<button class="btn btn-danger" data-a="resign" title="Resign">${icon('flag')} ${resignArmed ? 'Sure?' : 'Resign'}</button>`);
      }
    }
    if (you && !active && s.tournamentId && s.status !== 'cancelled') {
      parts.push(html`<a class="btn btn-primary" href="/tournament/${s.tournamentId}">${icon('trophy')} Back to tournament</a>`);
    } else if (you && !active && !isBotGame && s.status !== 'cancelled') {
      if (s.rematchOffer && s.rematchOffer !== you) parts.push(html`<button class="btn btn-green" data-a="rematch">Accept rematch</button>`);
      else parts.push(html`<button class="btn btn-primary" data-a="rematch" ${s.rematchOffer === you ? 'disabled' : ''}>${s.rematchOffer === you ? 'Rematch sent' : 'Rematch'}</button>`);
      parts.push(html`<a class="btn" href="/play">New game</a>`);
    }
    if (!active) parts.push(html`<a class="btn" href="/analysis?game=${s.id}">${icon('search')} Analyze</a>`);
    actionsEl.innerHTML = parts.map(String).join('');

    // offers
    if (active && you && s.drawOffer && s.drawOffer !== you) {
      offerSlot.innerHTML = String(html`<div class="offer"><span class="grow">Your opponent offers a draw.</span>
        <button class="btn btn-sm btn-green" data-a="draw">Accept</button><button class="btn btn-sm" data-a="decline">Decline</button></div>`);
    } else if (!active && you && s.rematchOffer && s.rematchOffer !== you) {
      offerSlot.innerHTML = '<div class="offer"><span class="grow">Your opponent wants a rematch.</span></div>';
    } else offerSlot.innerHTML = '';
  }

  shell.panel.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const a = b.dataset.a;
    if (a === 'flip') return flip();
    if (a === 'report') return openReport((you === 'w' ? s.black : s.white).username, id);
    if (a === 'resign' && settings.get('confirmResign') && !resignArmed) {
      resignArmed = true;
      renderActions();
      setTimeout(() => { resignArmed = false; renderActions(); }, 3000);
      return;
    }
    const path = { abort: 'abort', draw: 'draw', decline: 'draw/decline', resign: 'resign', rematch: 'rematch' }[a];
    if (!path) return;
    b.disabled = true;
    try {
      const r = await post(`/api/games/${id}/${path}`);
      applyState(r.game);
    } catch (err) {
      toast(err.message, 'error');
      b.disabled = false;
    }
  });

  function flip() {
    orientation = orientation === 'w' ? 'b' : 'w';
    renderBoard(false);
    renderPlayers();
    renderClocks();
  }
  const onKey = (e) => { if (e.key === 'f' && !e.target.closest('input, textarea')) flip(); };
  document.addEventListener('keydown', onKey);

  function goTo(ply) {
    if (ply == null || ply < 0 || ply >= frames.length) return;
    viewPly = ply;
    renderBoard(true);
    renderPlayers();
    renderMoves();
    review?.setPly(ply);
  }

  function renderAll(animate = true) {
    renderBoard(animate);
    renderPlayers();
    renderMoves();
    renderClocks();
    renderStatus();
    renderActions();
    updateAssist();
  }

  // Engine assist, only for accounts the owner switched it on for.
  const assist = store.me?.assist && you && !isBotGame
    ? new EngineAssist(shell.panel.querySelector('.assist-slot'), board) : null;
  function updateAssist() {
    assist?.update({
      active: s.status === 'active',
      myTurn: viewPly === frames.length - 1 && chess.turnColor() === you,
      startFen: START_FEN,
      moves: s.moves,
      clockMs: currentClock(you),
    });
  }

  // ------------------------------------------------------------ moves

  async function playMove(uci) {
    const ply = chess.moveHistory.length;
    const wasAtEnd = viewPly === frames.length - 1;
    const info = pushMove(uci);
    if (!info) return;
    if (wasAtEnd) viewPly = frames.length - 1;
    // local clock until the server answers
    if (snapshot.clock && s.moves.length >= 2) {
      const ck = { ...snapshot.clock };
      ck[you] = currentClock(you) + s.incrementMs;
      ck.running = you === 'w' ? 'b' : 'w';
      snapshot = { ...snapshot, clock: ck, at: performance.now() };
    }
    s = { ...s, moves: [...s.moves, info.uci], drawOffer: s.drawOffer === you ? s.drawOffer : null };
    sound.forMove(info, !!chess.checkSquare());
    renderAll(true);
    try {
      const r = await post(`/api/games/${id}/move`, { uci, ply });
      applyState(r.game);
    } catch (err) {
      toast(err.message, 'error');
      resync();
    }
  }

  async function resync() {
    try {
      const r = await get(`/api/games/${id}`);
      applyState(r.game, true);
    } catch { /* stream will catch up */ }
  }

  function applyState(ns, force = false) {
    const prevStatus = s.status;
    const local = chess.moveHistory.map((m) => m.uci);
    const diverged = force || ns.moves.length < local.length || local.some((u, i) => ns.moves[i] !== u);
    let newMove = null;
    const wasAtEnd = viewPly === frames.length - 1;
    if (diverged) {
      chess = new Chess();
      frames = [frameOf(chess, null)];
      ns.moves.forEach(pushMove);
    } else {
      for (let i = local.length; i < ns.moves.length; i++) newMove = pushMove(ns.moves[i]);
    }
    if (wasAtEnd || diverged) viewPly = frames.length - 1;
    s = ns;
    snapshot = { clock: ns.clock, at: performance.now(), firstMoveLeft: ns.firstMoveLeft };
    if (newMove) sound.forMove(newMove, !!chess.checkSquare());
    renderAll(true);

    if (prevStatus === 'active' && ns.status !== 'active') onEnded();
    if (ns.rematchId && you) { navigate(`/game/${ns.rematchId}`); return; }

    // premove
    if (premove && ns.status === 'active' && chess.turnColor() === you) {
      const pm = premove;
      premove = null;
      board.setPremove(null);
      const m = chess.parseMove({ from: pm.from, to: pm.to, promotion: pm.promo });
      if (m !== null) setTimeout(() => playMove(chess.uci(m)), 0);
    }
  }

  let backTimer = null;
  function onEnded() {
    premove = null;
    board.setPremove(null);
    if (resultShown) return;
    resultShown = true;
    const myRating = you ? (you === 'w' ? s.white : s.black) : null;
    if (s.rated && s.status === 'ended' && you && store.me && !store.me.placed && s.moves.length >= 19) {
      toast('The engine is going through your first rated game to set your starting rating…', 'info', 5000);
    }
    refreshMe().catch(() => {});
    const buttons = [];
    if (you && s.tournamentId && s.status !== 'cancelled') {
      // Arena: straight back to the tournament for the next pairing.
      const back = () => navigate(`/tournament/${s.tournamentId}`);
      buttons.push({ label: 'Next tournament game', primary: true, onClick: back });
      buttons.push({ label: 'Full review', onClick: () => navigate(`/analysis?game=${id}`) });
      toast('Back to the tournament in a few seconds…', 'info', 6000);
      backTimer = setTimeout(() => { if (location.pathname === `/game/${id}`) { document.querySelectorAll('.modal-back').forEach((m) => m.remove()); back(); } }, 7000);
    } else if (you && s.status !== 'cancelled') {
      buttons.push({ label: 'Rematch', primary: true, onClick: () => post(`/api/games/${id}/rematch`).then((r) => applyState(r.game)).catch((e) => toast(e.message, 'error')) });
      buttons.push({ label: 'New game', onClick: () => navigate('/play') });
    }
    if (!(you && s.tournamentId && s.status !== 'cancelled')) buttons.push({ label: 'Full review', onClick: () => navigate(`/analysis?game=${id}`) });
    const rv = startReview();
    setTimeout(() => showResult({
      review: rv,
      result: s.result, reason: s.reason, you,
      white: s.white, black: s.black, pool: s,
      ratingAfter: myRating && myRating.ratingDiff != null ? myRating.rating + myRating.ratingDiff : null,
      buttons,
    }), 350);
  }

  // ------------------------------------------------------------ live
  renderAll(false);
  if (s.status === 'active' && s.moves.length === 0) sound.start();
  startReview();

  let closeStream = null;
  if (s.status === 'active' || (you && !isBotGame)) {
    closeStream = stream(`/api/games/${id}/events`, {
      state: (ns) => applyState(ns),
      chat: (m) => addChat(m),
    });
  }
  const tick = setInterval(() => { if (s.status === 'active') renderClocks(); }, 100);
  document.title = `${s.white.username} vs ${s.black.username} · Rookery`;

  return () => {
    clearTimeout(backTimer);
    clearInterval(tick);
    closeStream?.();
    review?.destroy();
    assist?.destroy();
    nav.destroy();
    board.destroy();
    document.removeEventListener('keydown', onKey);
    document.title = 'Rookery';
  };
}

