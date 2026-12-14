// A game against a computer opponent, played entirely in the browser.
// The game is kept in localStorage so a refresh does not lose it.

import { post } from '../api.js';
import { html, icon, toast, tcLabel } from '../dom.js';
import { Chess } from '/shared/chess.js';
import { getBot } from '/shared/bots.js';
import { Board } from '../board.js';
import { PlayerBar, MoveList, navButtons, showResult, describeResult, gameShell, frameOf, EngineClient } from '../components.js';
import { sound } from '../sound.js';
import { settings } from '../settings.js';
import { store, navigate, refreshMe } from '../app.js';
import { ReviewCard } from '../review.js';
import { EngineAssist } from '../assist.js';

const KEY = 'rk.botgame';

// Bot games are kept for 12 hours, on the server and in this browser.
const BOT_GAME_TTL_MS = 12 * 3600000;

export function loadBotGame() {
  let g = null;
  try { g = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { /* corrupt: start over */ }
  if (g && !(Date.now() - (g.startedAt || 0) < BOT_GAME_TTL_MS)) {
    localStorage.removeItem(KEY);
    return null;
  }
  return g;
}
export function saveBotGame(g) { localStorage.setItem(KEY, JSON.stringify(g)); }

// Which rating rated bot games count for, picked on the computer page.
export const botPool = () => (localStorage.getItem('rk.botPool') === 'alltime' ? 'alltime' : 'season');

export function newBotGame(botId, color, initialMs = 0, incrementMs = 0) {
  const c = color === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : color;
  const g = {
    botId, color: c, moves: [], initialMs, incrementMs, pool: botPool(),
    clock: initialMs ? { w: initialMs, b: initialMs } : null,
    turnStartedAt: null, over: null, saved: false, startedAt: Date.now(), hints: 0, takebacks: 0,
  };
  saveBotGame(g);
  return g;
}

export default async function botGameView(root) {
  let g = loadBotGame();
  const bot = g && getBot(g.botId);
  if (!g || !bot) { navigate('/computer', { replace: true }); return; }

  const engine = new EngineClient();
  let chess = new Chess();
  let frames = [frameOf(chess, null)];
  const pushMove = (uci) => {
    const info = chess.move(uci);
    if (info) frames.push(frameOf(chess, info));
    return info;
  };
  g.moves.forEach(pushMove);
  let viewPly = frames.length - 1;
  let orientation = g.color;
  let thinking = false;
  let destroyed = false;
  let premove = null;
  const you = g.color, botColor = you === 'w' ? 'b' : 'w';
  const me = store.me;
  const pool = g.pool === 'alltime' ? 'alltime' : 'season';
  const youInfo = { username: me ? me.username : 'You', rating: me ? me.ratings[pool].rating : null, bot: !me };
  // Rated (in the Computer rating) when logged in and played without help.
  const isRated = () => !!me && !g.hints && !g.takebacks;
  const botInfo = { username: bot.name, rating: bot.rating, bot: true, botColor: bot.color };

  // clocks: g.clock holds time left at the start of the current turn
  let turnStart = performance.now();
  const clockFor = (c) => {
    if (!g.clock) return null;
    let ms = g.clock[c];
    if (!g.over && chess.turnColor() === c && g.moves.length >= 1) ms -= performance.now() - turnStart;
    return Math.max(0, ms);
  };

  // ------------------------------------------------------------ layout
  const shell = gameShell();
  root.append(shell.root);
  const topBar = new PlayerBar(), bottomBar = new PlayerBar();
  shell.top.append(topBar.root);
  shell.bottom.append(bottomBar.root);
  shell.panel.innerHTML = String(html`
    <div class="panel-head row between">
      <div>
        <div class="title">${icon('computer')} vs ${bot.name} <span class="faint num">(${bot.rating})</span></div>
        <div class="small faint">${tcLabel(g.initialMs, g.incrementMs)} · <span class="rated-label"></span></div>
      </div>
      <button class="btn btn-ghost btn-icon" data-a="flip" title="Flip board (f)">${icon('flip')}</button>
    </div>
    <div class="assist-slot" hidden></div>
    <div class="review-slot"></div>
    <div class="panel-body"></div>
    <div class="status-line"></div>
    <div class="panel-foot"><div class="nav-slot"></div><div class="actions"></div></div>`);
  const body = shell.panel.querySelector('.panel-body');
  const reviewSlot = shell.panel.querySelector('.review-slot');
  let review = null;
  let reviewTags = {};

  // Free review once the game is over, computed in this browser.
  function startReview() {
    if (review || !g.over || g.moves.length < 2) return null;
    review = new ReviewCard({
      moves: g.moves,
      names: { w: (you === 'w' ? youInfo : botInfo).username, b: (you === 'b' ? youInfo : botInfo).username },
      you,
      analysisUrl: g.serverId ? `/analysis?game=${g.serverId}` : `/analysis?moves=${g.moves.join(',')}`,
      onDone: (r) => { reviewTags = r.tags; renderMoves(); },
      onSelectPly: (p) => goTo(p),
    });
    reviewSlot.append(review.root);
    review.start();
    return review;
  }
  const statusEl = shell.panel.querySelector('.status-line');
  const actionsEl = shell.panel.querySelector('.actions');
  const moveList = new MoveList((ply) => goTo(ply));
  body.append(moveList.root);
  const nav = navButtons((n) => {
    const last = frames.length - 1;
    goTo({ first: 0, prev: Math.max(0, viewPly - 1), next: Math.min(last, viewPly + 1), last }[n]);
  });
  shell.panel.querySelector('.nav-slot').append(nav.root);

  const board = new Board(shell.boardWrap, {
    orientation,
    premove: settings.get('premoves'),
    onMove: (from, to, promo) => humanMove(from + to + (promo || '')),
    onPremove: (from, to, promo) => {
      if (!from) { premove = null; board.setPremove(null); return; }
      premove = { from, to, promo };
      board.setPremove([from, to]);
    },
  });

  function renderBoard(animate = true) {
    const f = frames[viewPly];
    const atEnd = viewPly === frames.length - 1;
    const canPlay = !g.over && atEnd;
    board.set({
      orientation,
      movable: canPlay ? you : null,
      turn: chess.turnColor(),
      dests: canPlay && chess.turnColor() === you && !thinking ? chess.legalDests() : {},
      viewOnly: !canPlay,
    });
    board.setPosition(f.pieces, { lastMove: f.lastMove, check: f.check, animate });
  }

  function renderPlayers() {
    const f = frames[viewPly];
    const top = orientation === 'w' ? 'b' : 'w', bottom = orientation;
    for (const [bar, c] of [[topBar, top], [bottomBar, bottom]]) {
      bar.setPlayer(c === you ? youInfo : botInfo);
      const opp = c === 'w' ? 'b' : 'w';
      bar.setCaptures(f.material.captured[opp], opp, c === 'w' ? f.material.diff : -f.material.diff);
    }
  }

  function renderClocks() {
    const top = orientation === 'w' ? 'b' : 'w', bottom = orientation;
    const running = !g.over && g.moves.length >= 1 ? chess.turnColor() : null;
    topBar.setClock(clockFor(top), running === top, { tickSound: false });
    bottomBar.setClock(clockFor(bottom), running === bottom, { tickSound: bottom === you });
    if (g.clock && !g.over && g.moves.length >= 1) {
      const c = chess.turnColor();
      if (clockFor(c) <= 0) {
        const winner = c === 'w' ? 'b' : 'w';
        if (chess.cannotWin(winner === 'w' ? 0 : 8)) finish('1/2-1/2', 'timeout vs insufficient material');
        else finish(winner === 'w' ? '1-0' : '0-1', 'timeout');
      }
    }
  }

  function renderStatus() {
    if (g.over) {
      const d = describeResult(g.over.result, g.over.reason, you);
      statusEl.innerHTML = String(html`<strong>${g.over.result} · ${d.title}</strong> · ${d.why.toLowerCase()}`);
    } else if (thinking) statusEl.innerHTML = String(html`<strong>${bot.name}</strong> is thinking…`);
    else statusEl.innerHTML = chess.turnColor() === you ? '<strong>Your move.</strong>' : '';
  }

  let resignArmed = false;
  function renderActions() {
    const parts = [];
    if (!g.over) {
      parts.push(html`<button class="btn" data-a="hint" title="Show a good move">${icon('bulb')} Hint</button>`);
      parts.push(html`<button class="btn" data-a="undo" title="Take back your last move" ${g.moves.length < 1 ? 'disabled' : ''}>${icon('undo')} Undo</button>`);
      parts.push(html`<button class="btn btn-danger" data-a="resign">${icon('flag')} ${resignArmed ? 'Sure?' : 'Resign'}</button>`);
    } else {
      parts.push(html`<button class="btn btn-primary" data-a="again">Play again</button>`);
      parts.push(html`<a class="btn" href="/computer">Other bots</a>`);
      parts.push(html`<button class="btn" data-a="analyze">${icon('search')} Analyze</button>`);
    }
    actionsEl.innerHTML = parts.map(String).join('');
  }

  function renderMoves() {
    moveList.render(chess.sanHistory, viewPly, { tags: reviewTags, empty: you === 'w' ? 'You have white. Your move.' : `${bot.name} has white.` });
  }

  function renderRated() {
    const label = shell.panel.querySelector('.rated-label');
    if (label) label.textContent = !me ? 'log in to play rated' : isRated() ? `rated, ${pool === 'season' ? 'seasonal' : 'all-time'}` : 'casual (hint or undo used)';
  }

  function renderAll(animate = true) {
    renderRated();
    renderBoard(animate); renderPlayers(); renderMoves(); renderClocks(); renderStatus(); renderActions();
    updateAssist();
  }

  // Engine assist, only for accounts the owner switched it on for.
  const assist = store.me?.assist ? new EngineAssist(shell.panel.querySelector('.assist-slot'), board) : null;
  function updateAssist() {
    assist?.update({
      active: !g.over,
      myTurn: !thinking && viewPly === frames.length - 1 && chess.turnColor() === you,
      startFen: chess.startFen,
      moves: g.moves,
      clockMs: g.clock ? clockFor(you) : null,
    });
  }

  function goTo(ply) {
    if (ply == null || ply < 0 || ply >= frames.length) return;
    viewPly = ply;
    review?.setPly(ply);
    board.setAutoArrows([]);
    renderBoard(true); renderPlayers(); renderMoves(); updateAssist();
  }

  // ------------------------------------------------------------ play

  function applyMove(uci) {
    const mover = chess.turnColor();
    if (g.clock && g.moves.length >= 1) {
      g.clock[mover] = Math.max(0, clockFor(mover)) + g.incrementMs;
    }
    const info = pushMove(uci);
    if (!info) return null;
    g.moves.push(info.uci);
    turnStart = performance.now();
    viewPly = frames.length - 1;
    saveBotGame(g);
    sound.forMove(info, !!chess.checkSquare());
    const st = chess.status();
    if (st.over) finish(st.result, st.reason);
    return info;
  }

  function humanMove(uci) {
    if (g.over || thinking || chess.turnColor() !== you) return;
    board.setAutoArrows([]);
    if (!applyMove(uci)) return;
    renderAll(true);
    if (!g.over) botTurn();
  }

  async function botTurn() {
    if (g.over || chess.turnColor() !== botColor) return;
    thinking = true;
    renderStatus();
    renderBoard(false);
    const started = performance.now();
    let res;
    try {
      res = await engine.botMove(chess.startFen, g.moves, { depth: bot.depth, noise: bot.noise, blunder: bot.blunder, timeMs: bot.timeMs });
    } catch (e) {
      toast('The engine stopped: ' + e.message, 'error');
      thinking = false;
      return;
    }
    if (destroyed || !res) return; // cancelled (takeback / leaving)
    // Don't answer instantly; people find that unsettling.
    const minDelay = g.clock ? 250 : 450 + Math.random() * 500;
    const wait = Math.max(0, minDelay - (performance.now() - started));
    await new Promise((r) => setTimeout(r, wait));
    if (destroyed || g.over) return;
    thinking = false;
    if (res.move) applyMove(res.move);
    renderAll(true);
    if (premove && !g.over) {
      const pm = premove;
      premove = null;
      board.setPremove(null);
      const m = chess.parseMove({ from: pm.from, to: pm.to, promotion: pm.promo });
      if (m !== null) setTimeout(() => humanMove(chess.uci(m)), 30);
    }
  }

  async function finish(result, reason) {
    if (g.over) return;
    g.over = { result, reason };
    thinking = false;
    engine.stop();
    premove = null;
    board.setPremove(null);
    saveBotGame(g);
    renderAll(true);
    const botWon = (result === '1-0' && botColor === 'w') || (result === '0-1' && botColor === 'b');
    const youWon = (result === '1-0' && you === 'w') || (result === '0-1' && you === 'b');
    topBar.say(botWon ? bot.win : youWon ? bot.lose : 'A draw. Fair enough.');
    const rv = startReview();
    let gameId = null;
    let ratingAfter = null;
    if (store.me && !g.saved && g.moves.length >= 2) {
      try {
        const r = await post('/api/bot-games', {
          botId: bot.id, color: you, moves: g.moves, result, reason, initialMs: g.initialMs, incrementMs: g.incrementMs,
          rated: isRated(), hints: g.hints, takebacks: g.takebacks, pool,
        });
        if (r.rated) {
          youInfo.ratingDiff = r.ratingDiff;
          ratingAfter = r.rating;
          if (store.me && !store.me.placed && g.moves.length >= 19) toast('The engine is going through your first rated game to set your starting rating…', 'info', 5000);
          refreshMe().catch(() => {});
        }
        g.saved = true;
        g.serverId = r.id;
        gameId = r.id;
        saveBotGame(g);
        if (review) { review.analysisUrl = `/analysis?game=${r.id}`; review.render(); }
      } catch (e) { toast('Could not save this game: ' + e.message, 'error'); }
    }
    setTimeout(() => {
      if (destroyed) return;
      showResult({
        review: rv,
        result, reason, you,
        white: you === 'w' ? youInfo : botInfo,
        black: you === 'b' ? youInfo : botInfo,
        ratingAfter,
        pool: { pool, season: pool === 'season' ? me?.season?.name : null },
        buttons: [
          { label: 'Play again', primary: true, onClick: playAgain },
          { label: 'Full review', onClick: () => analyze(gameId) },
          { label: 'Choose another bot', onClick: () => navigate('/computer') },
        ],
      });
    }, 400);
  }

  function analyze(gameId = g.serverId) {
    if (gameId) navigate(`/analysis?game=${gameId}`);
    else navigate(`/analysis?moves=${g.moves.join(',')}`);
  }

  function playAgain() {
    newBotGame(bot.id, you === 'w' ? 'b' : 'w', g.initialMs, g.incrementMs);
    navigate('/computer/game', { replace: true });
  }

  async function hint() {
    if (thinking || g.over || chess.turnColor() !== you) return;
    if (isRated() && !g.over) toast('Using a hint makes this game casual: it will not change your rating.');
    g.hints++;
    saveBotGame(g);
    renderRated();
    statusEl.innerHTML = 'Looking for a good move…';
    const r = await engine.analyze(chess.startFen, g.moves, { timeMs: 900, depth: 12 });
    if (!r || !r.best || destroyed) return;
    board.setAutoArrows([{ from: r.best.slice(0, 2), to: r.best.slice(2, 4), kind: 'hint' }]);
    renderStatus();
  }

  function takeback() {
    if (g.over || !g.moves.length) return;
    engine.stop();
    thinking = false;
    // undo the bot's reply and your move, or just your move if the bot has not answered
    let n = chess.turnColor() === you ? 2 : 1;
    if (g.moves.length < n) n = g.moves.length;
    for (let i = 0; i < n; i++) { chess.undo(); frames.pop(); g.moves.pop(); }
    if (isRated()) toast('Taking back a move makes this game casual: it will not change your rating.');
    g.takebacks++;
    turnStart = performance.now();
    viewPly = frames.length - 1;
    saveBotGame(g);
    board.setAutoArrows([]);
    renderAll(true);
    if (chess.turnColor() === botColor) botTurn();
  }

  shell.panel.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const a = b.dataset.a;
    if (a === 'flip') { orientation = orientation === 'w' ? 'b' : 'w'; renderBoard(false); renderPlayers(); renderClocks(); }
    else if (a === 'hint') hint();
    else if (a === 'undo') takeback();
    else if (a === 'again') playAgain();
    else if (a === 'analyze') analyze();
    else if (a === 'resign') {
      if (settings.get('confirmResign') && !resignArmed) {
        resignArmed = true; renderActions();
        setTimeout(() => { resignArmed = false; renderActions(); }, 3000);
        return;
      }
      finish(you === 'w' ? '0-1' : '1-0', 'resignation');
    }
  });
  const onKey = (e) => {
    if (e.target.closest('input, textarea')) return;
    if (e.key === 'f') { orientation = orientation === 'w' ? 'b' : 'w'; renderBoard(false); renderPlayers(); renderClocks(); }
  };
  document.addEventListener('keydown', onKey);

  renderAll(false);
  startReview();
  if (!g.moves.length && !g.over) { topBar.say(bot.hello); sound.start(); }
  if (!g.over && chess.turnColor() === botColor) botTurn();
  const tick = setInterval(() => { if (g.clock && !g.over) renderClocks(); }, 100);
  document.title = `vs ${bot.name} · Rookery`;

  return () => {
    destroyed = true;
    clearInterval(tick);
    review?.destroy();
    engine.destroy();
    assist?.destroy();
    nav.destroy();
    board.destroy();
    document.removeEventListener('keydown', onKey);
    document.title = 'Rookery';
  };
}
