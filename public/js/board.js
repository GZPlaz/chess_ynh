// Interactive chessboard: click or drag to move, right-drag to draw arrows,
// right-click to mark squares, premoves, promotion picker, move animation.

import { pieceUrl } from './pieces.js';
import { settings } from './settings.js';

const FILES = 'abcdefgh';
const sqXY = (sq) => [FILES.indexOf(sq[0]), +sq[1] - 1];
const xySq = (x, y) => FILES[x] + (y + 1);
const isLight = (sq) => { const [x, y] = sqXY(sq); return (x + y) % 2 === 1; };

export class Board {
  constructor(container, opts = {}) {
    this.opts = {
      orientation: 'w',
      movable: null, // 'w' | 'b' | 'both' | null
      turn: 'w',
      dests: {},
      premove: false,
      onMove: null,
      onPremove: null,
      coordinates: settings.get('coordinates'),
      showDests: settings.get('showDests'),
      autoQueen: settings.get('autoQueen'),
      viewOnly: false,
      ...opts,
    };
    this.pieces = {}; // sq -> code
    this.els = {}; // sq -> element
    this.selected = null;
    this.lastMove = null;
    this.check = null;
    this.premoveSq = null;
    this.arrows = []; // user-drawn {from,to}
    this.marks = new Set();
    this.autoArrows = []; // e.g. hints / engine {from,to,color}
    this.drag = null;

    this.root = document.createElement('div');
    this.root.className = 'board';
    this.root.innerHTML = `
      <div class="board-coords"></div>
      <div class="board-hl"></div>
      <div class="board-pieces"></div>
      <svg class="board-arrows" viewBox="0 0 800 800" preserveAspectRatio="none">
        <defs>
          <marker id="ah-user" markerWidth="4" markerHeight="4" refX="2.05" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 z" fill="#e0902e"/></marker>
          <marker id="ah-hint" markerWidth="4" markerHeight="4" refX="2.05" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 z" fill="#3f8f6a"/></marker>
          <marker id="ah-engine" markerWidth="4" markerHeight="4" refX="2.05" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 z" fill="#4a7fbf"/></marker>
        </defs>
        <g class="arrows"></g>
      </svg>
      <div class="board-promo" hidden></div>`;
    this.coordsEl = this.root.querySelector('.board-coords');
    this.hlEl = this.root.querySelector('.board-hl');
    this.piecesEl = this.root.querySelector('.board-pieces');
    this.arrowsEl = this.root.querySelector('.arrows');
    this.promoEl = this.root.querySelector('.board-promo');
    container.append(this.root);

    this._down = this._onDown.bind(this);
    this._move = this._onMove.bind(this);
    this._up = this._onUp.bind(this);
    this.root.addEventListener('pointerdown', this._down);
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
    // Escape drops a premove or a selection.
    this._key = (e) => {
      if (e.key !== 'Escape' || this.drag) return;
      if (!this.cancelPremove() && this.selected) { this.selected = null; this._renderHighlights(); }
    };
    window.addEventListener('keydown', this._key);
    this.unsub = settings.onChange((k, v) => {
      if (k === 'coordinates') { this.opts.coordinates = v; this._renderCoords(); }
      if (k === 'showDests') { this.opts.showDests = v; this._renderHighlights(); }
      if (k === 'autoQueen') this.opts.autoQueen = v;
    });
    this._renderCoords();
    this.root.classList.toggle('view-only', !!this.opts.viewOnly);
  }

  destroy() {
    this.unsub?.();
    window.removeEventListener('keydown', this._key);
    window.removeEventListener('pointermove', this._move);
    window.removeEventListener('pointerup', this._up);
    this.root.remove();
  }

  // ------------------------------------------------------------- geometry

  _pos(sq) {
    const [x, y] = sqXY(sq);
    return this.opts.orientation === 'w' ? [x, 7 - y] : [7 - x, y];
  }

  _sqAt(clientX, clientY) {
    const r = this.root.getBoundingClientRect();
    const px = Math.floor(((clientX - r.left) / r.width) * 8);
    const py = Math.floor(((clientY - r.top) / r.height) * 8);
    if (px < 0 || px > 7 || py < 0 || py > 7) return null;
    return this.opts.orientation === 'w' ? xySq(px, 7 - py) : xySq(7 - px, py);
  }

  _place(node, sq) {
    const [x, y] = this._pos(sq);
    node.style.transform = `translate(${x * 100}%, ${y * 100}%)`;
  }

  // --------------------------------------------------------------- public

  set(opts) {
    const orientationChanged = opts.orientation && opts.orientation !== this.opts.orientation;
    Object.assign(this.opts, opts);
    if (orientationChanged) {
      this._renderCoords();
      for (const [sq, node] of Object.entries(this.els)) {
        node.classList.add('no-anim');
        this._place(node, sq);
        requestAnimationFrame(() => node.classList.remove('no-anim'));
      }
      this._renderArrows();
    }
    if ('movable' in opts || 'dests' in opts || 'turn' in opts) {
      if (this.selected && !this._canSelect(this.selected)) this.selected = null;
    }
    this.root.classList.toggle('view-only', !!this.opts.viewOnly);
    this._renderHighlights();
  }

  flip() { this.set({ orientation: this.opts.orientation === 'w' ? 'b' : 'w' }); }

  // pieces: { e4: 'wP', ... }
  setPosition(pieces, { lastMove = null, check = null, animate = true } = {}) {
    this.lastMove = lastMove;
    this.check = check;
    const old = this.els;
    const next = {};
    const fresh = []; // squares needing a node
    for (const [sq, code] of Object.entries(pieces)) {
      if (old[sq] && this.pieces[sq] === code) {
        next[sq] = old[sq];
        // Put it back on its square in case a drag left it elsewhere.
        if (old[sq] !== this.drag?.node) this._place(old[sq], sq);
      }
      else fresh.push(sq);
    }
    const vanished = Object.keys(old).filter((sq) => next[sq] !== old[sq]);
    const pool = vanished.map((sq) => ({ sq, code: this.pieces[sq], node: old[sq] }));
    const dist = (a, b) => { const [ax, ay] = sqXY(a), [bx, by] = sqXY(b); return Math.abs(ax - bx) + Math.abs(ay - by); };
    // Bring over moved pieces: match by same code, nearest first.
    for (const sq of fresh) {
      const code = pieces[sq];
      let best = -1;
      for (let i = 0; i < pool.length; i++) {
        if (pool[i].code !== code) continue;
        if (best < 0 || dist(pool[i].sq, sq) < dist(pool[best].sq, sq)) best = i;
      }
      let node;
      if (best >= 0) {
        node = pool[best].node;
        pool.splice(best, 1);
        if (!animate || this._skipAnim === sq) node.classList.add('no-anim');
        this._place(node, sq);
        if (!animate || this._skipAnim === sq) requestAnimationFrame(() => node.classList.remove('no-anim'));
      } else {
        node = document.createElement('div');
        node.className = 'piece no-anim';
        node.style.backgroundImage = pieceUrl(code);
        this._place(node, sq);
        this.piecesEl.append(node);
        requestAnimationFrame(() => node.classList.remove('no-anim'));
      }
      node.dataset.code = code;
      next[sq] = node;
    }
    for (const { node } of pool) {
      if (animate) { node.classList.add('captured'); setTimeout(() => node.remove(), 200); }
      else node.remove();
    }
    this._skipAnim = null;
    this.pieces = { ...pieces };
    this.els = next;
    if (this.selected && !this.pieces[this.selected]) this.selected = null;
    this._renderHighlights();
  }

  setAutoArrows(list) { this.autoArrows = list || []; this._renderArrows(); }

  clearUserDrawings() {
    if (!this.arrows.length && !this.marks.size) return;
    this.arrows = []; this.marks.clear();
    this._renderArrows(); this._renderHighlights();
  }

  setPremove(sqs) { this.premoveSq = sqs; this._renderHighlights(); }

  // Drop a queued premove (and any half-made one), telling the owner.
  cancelPremove() {
    const had = !!this.premoveSq || (this.selected && this._isPremoveMode(this.selected));
    if (!had) return false;
    this.premoveSq = null;
    this.selected = null;
    this.opts.onPremove?.(null);
    this._renderHighlights();
    return true;
  }

  // ------------------------------------------------------------- rendering

  _renderCoords() {
    this.coordsEl.innerHTML = '';
    if (!this.opts.coordinates) return;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 8; i++) {
      const file = this.opts.orientation === 'w' ? FILES[i] : FILES[7 - i];
      const bottomSq = this.opts.orientation === 'w' ? file + '1' : file + '8';
      const f = document.createElement('span');
      f.className = 'coord coord-file ' + (isLight(bottomSq) ? 'on-light' : 'on-dark');
      f.textContent = file;
      f.style.left = `${i * 12.5}%`;
      frag.append(f);
      const rank = this.opts.orientation === 'w' ? 8 - i : i + 1;
      const leftSq = (this.opts.orientation === 'w' ? 'a' : 'h') + rank;
      const r = document.createElement('span');
      r.className = 'coord coord-rank ' + (isLight(leftSq) ? 'on-light' : 'on-dark');
      r.textContent = rank;
      r.style.top = `${i * 12.5}%`;
      frag.append(r);
    }
    this.coordsEl.append(frag);
  }

  _hl(sq, cls) {
    const d = document.createElement('div');
    d.className = 'hl ' + cls;
    this._place(d, sq);
    return d;
  }

  _renderHighlights() {
    const frag = document.createDocumentFragment();
    if (this.lastMove && settings.get('highlightLast')) {
      frag.append(this._hl(this.lastMove[0], 'hl-last'), this._hl(this.lastMove[1], 'hl-last'));
    }
    if (this.premoveSq) for (const sq of this.premoveSq) frag.append(this._hl(sq, 'hl-premove'));
    for (const sq of this.marks) frag.append(this._hl(sq, 'hl-mark'));
    if (this.check) frag.append(this._hl(this.check, 'hl-check'));
    if (this.selected) {
      frag.append(this._hl(this.selected, 'hl-selected'));
      if (this.opts.showDests) {
        for (const d of this._destsFor(this.selected)) {
          frag.append(this._hl(d, this.pieces[d] ? 'hl-dest-capture' : 'hl-dest'));
        }
      }
    }
    if (this.drag?.over && this.drag.over !== this.drag.from) frag.append(this._hl(this.drag.over, 'hl-hover'));
    this.hlEl.replaceChildren(frag);
  }

  _renderArrows() {
    const parts = [];
    const center = (sq) => { const [x, y] = this._pos(sq); return [x * 100 + 50, y * 100 + 50]; };
    const draw = (a, kind) => {
      const [x1, y1] = center(a.from), [x2, y2] = center(a.to);
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
      const ex = x2 - (dx / len) * 30, ey = y2 - (dy / len) * 30;
      const sx = x1 + (dx / len) * 22, sy = y1 + (dy / len) * 22;
      const opacity = a.opacity ?? 0.8;
      parts.push(`<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" class="arrow arrow-${kind}" marker-end="url(#ah-${kind})" opacity="${opacity}"/>`);
    };
    for (const a of this.autoArrows) draw(a, a.kind || 'hint');
    for (const a of this.arrows) draw(a, 'user');
    if (this.drawing && this.drawing.to && this.drawing.to !== this.drawing.from) draw(this.drawing, 'user');
    this.arrowsEl.innerHTML = parts.join('');
  }

  // ------------------------------------------------------------- moving

  _myColor(sq) { return this.pieces[sq]?.[0]; }

  _canSelect(sq) {
    if (this.opts.viewOnly || !this.pieces[sq]) return false;
    const c = this._myColor(sq);
    const mv = this.opts.movable;
    if (!mv) return false;
    if (mv === 'both') return c === this.opts.turn;
    if (c !== mv) return false;
    return c === this.opts.turn || this.opts.premove;
  }

  _isPremoveMode(sq) {
    return this.opts.movable !== 'both' && this._myColor(sq) !== this.opts.turn;
  }

  _destsFor(sq) {
    if (this._isPremoveMode(sq)) return premoveDests(this.pieces, sq);
    return this.opts.dests[sq] || [];
  }

  _tryMove(from, to) {
    const dests = this._destsFor(from);
    if (!dests.includes(to)) return false;
    const code = this.pieces[from];
    const promoting = code[1] === 'P' && (to[1] === '8' || to[1] === '1');
    const premove = this._isPremoveMode(from);
    const finish = (promo) => {
      this.selected = null;
      if (premove) {
        this.opts.onPremove?.(from, to, promo);
      } else {
        this.opts.onMove?.(from, to, promo);
      }
      this._renderHighlights();
    };
    if (promoting && !premove && !this.opts.autoQueen) {
      this._askPromotion(from, to, code[0], finish);
    } else {
      finish(promoting ? 'q' : undefined);
    }
    return true;
  }

  _askPromotion(from, to, color, done) {
    const [x, y] = this._pos(to);
    const box = this.promoEl;
    box.hidden = false;
    box.innerHTML = '';
    const top = y === 0;
    ['q', 'n', 'r', 'b'].forEach((p, i) => {
      const b = document.createElement('button');
      b.className = 'promo-choice';
      b.style.left = `${x * 12.5}%`;
      b.style.top = `${(top ? i : 7 - i) * 12.5}%`;
      b.style.backgroundImage = pieceUrl(color + p.toUpperCase());
      b.setAttribute('aria-label', { q: 'Queen', n: 'Knight', r: 'Rook', b: 'Bishop' }[p]);
      b.addEventListener('pointerdown', (e) => { e.stopPropagation(); box.hidden = true; done(p); });
      box.append(b);
    });
    const cancel = (e) => {
      if (box.contains(e.target)) return;
      box.hidden = true;
      this.selected = null;
      this._renderHighlights();
      this.setPosition(this.pieces, { lastMove: this.lastMove, check: this.check, animate: false });
    };
    box.onpointerdown = (e) => { if (e.target === box) cancel(e); };
  }

  _onDown(e) {
    if (!this.promoEl.hidden) return;
    const sq = this._sqAt(e.clientX, e.clientY);
    if (!sq) return;
    if (e.button === 2) {
      // Right-click first cancels a premove, as on most sites.
      if (this.cancelPremove()) { e.preventDefault(); return; }
      this.drawing = { from: sq, to: sq };
      window.addEventListener('pointermove', this._move);
      window.addEventListener('pointerup', this._up);
      return;
    }
    if (e.button !== 0) return;
    this.clearUserDrawings();
    // Any left click drops the queued premove; it may set up a new one below.
    if (this.premoveSq) {
      this.premoveSq = null;
      this.opts.onPremove?.(null);
    }
    if (this.selected && this.selected !== sq && this._tryMove(this.selected, sq)) return;
    if (this._canSelect(sq)) {
      const wasSelected = this.selected === sq;
      this.selected = sq;
      const node = this.els[sq];
      const r = this.root.getBoundingClientRect();
      this.drag = { from: sq, node, wasSelected, startX: e.clientX, startY: e.clientY, size: r.width / 8, started: false, over: sq };
      window.addEventListener('pointermove', this._move);
      window.addEventListener('pointerup', this._up);
      e.preventDefault();
    } else {
      this.selected = null;
    }
    this._renderHighlights();
  }

  _onMove(e) {
    if (this.drawing) {
      const sq = this._sqAt(e.clientX, e.clientY);
      if (sq && sq !== this.drawing.to) { this.drawing.to = sq; this._renderArrows(); }
      return;
    }
    const d = this.drag;
    if (!d) return;
    if (!d.started && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
    if (!d.started) {
      d.started = true;
      d.node.classList.add('dragging');
    }
    const r = this.root.getBoundingClientRect();
    const x = e.clientX - r.left - d.size / 2, y = e.clientY - r.top - d.size / 2;
    d.node.style.transform = `translate(${x}px, ${y}px)`;
    const over = this._sqAt(e.clientX, e.clientY);
    if (over !== d.over) { d.over = over; this._renderHighlights(); }
  }

  _onUp(e) {
    window.removeEventListener('pointermove', this._move);
    window.removeEventListener('pointerup', this._up);
    if (this.drawing) {
      const { from, to } = this.drawing;
      this.drawing = null;
      if (from === to) {
        if (this.marks.has(from)) this.marks.delete(from); else this.marks.add(from);
        this._renderHighlights();
      } else {
        const i = this.arrows.findIndex((a) => a.from === from && a.to === to);
        if (i >= 0) this.arrows.splice(i, 1); else this.arrows.push({ from, to });
      }
      this._renderArrows();
      return;
    }
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    d.node.classList.remove('dragging');
    const to = this._sqAt(e.clientX, e.clientY);
    if (d.started && to && to !== d.from) {
      this._skipAnim = to;
      d.node.classList.add('no-anim');
      const premove = this._isPremoveMode(d.from);
      if (this._tryMove(d.from, to)) {
        // A premove has not happened yet: the piece goes back until it does.
        if (premove) { this._place(d.node, d.from); this._skipAnim = null; }
        requestAnimationFrame(() => d.node.classList.remove('no-anim'));
        return;
      }
    }
    // snap back
    d.node.classList.add('no-anim');
    this._place(d.node, d.from);
    requestAnimationFrame(() => d.node.classList.remove('no-anim'));
    this._skipAnim = null;
    if (!d.started && d.wasSelected) this.selected = null;
    this._renderHighlights();
  }
}

// Squares a piece could reach on a future turn, ignoring whose turn it is.
// Used for premoves; legality is checked again when the premove fires.
export function premoveDests(pieces, sq) {
  const code = pieces[sq];
  if (!code) return [];
  const color = code[0], type = code[1];
  const [x, y] = sqXY(sq);
  const out = [];
  const add = (nx, ny) => {
    if (nx < 0 || nx > 7 || ny < 0 || ny > 7) return false;
    const t = xySq(nx, ny);
    out.push(t);
    return true;
  };
  const ray = (dx, dy) => { for (let i = 1; i < 8; i++) if (!add(x + dx * i, y + dy * i)) break; };
  if (type === 'P') {
    const dir = color === 'w' ? 1 : -1;
    add(x, y + dir);
    if ((color === 'w' && y === 1) || (color === 'b' && y === 6)) add(x, y + 2 * dir);
    add(x - 1, y + dir); add(x + 1, y + dir);
  } else if (type === 'N') {
    for (const [dx, dy] of [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]) add(x + dx, y + dy);
  } else if (type === 'K') {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dx || dy) add(x + dx, y + dy);
    const home = color === 'w' ? 0 : 7;
    if (x === 4 && y === home) { out.push(xySq(6, home), xySq(2, home)); }
  } else {
    const diag = [[1, 1], [1, -1], [-1, 1], [-1, -1]], orth = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const dirs = type === 'B' ? diag : type === 'R' ? orth : [...diag, ...orth];
    for (const [dx, dy] of dirs) ray(dx, dy);
  }
  // Own-piece squares stay allowed: that piece may be captured first (a planned recapture).
  return [...new Set(out)].filter((t) => t !== sq && pieces[t] !== color + 'K');
}
