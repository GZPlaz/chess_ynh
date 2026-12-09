// Chess rules: move generation, make/unmake, SAN, FEN, PGN.
// Shared by the server (move validation) and the browser (board + engine).
// Board is 0x88: square = rank * 16 + file, a1 = 0, h8 = 0x77.

export const WHITE = 0;
export const BLACK = 8;
export const PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6;

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const FLAG_EP = 1;
export const FLAG_CASTLE = 2;
export const FLAG_DOUBLE = 4;

const WK = 1, WQ = 2, BK = 4, BQ = 8;

const KNIGHT_OFFSETS = [33, 31, 18, 14, -33, -31, -18, -14];
const KING_OFFSETS = [1, -1, 16, -16, 17, 15, -17, -15];
const BISHOP_DIRS = [17, 15, -17, -15];
const ROOK_DIRS = [1, -1, 16, -16];

const PIECE_CHARS = ' pnbrqk';

export const moveFrom = (m) => m & 127;
export const moveTo = (m) => (m >> 7) & 127;
export const movePromo = (m) => (m >> 14) & 7;
export const moveFlag = (m) => m >> 17;
const encode = (from, to, promo, flag) => from | (to << 7) | (promo << 14) | (flag << 17);

export function sqName(sq) {
  return 'abcdefgh'[sq & 7] + ((sq >> 4) + 1);
}
export function sqParse(name) {
  if (typeof name !== 'string' || name.length !== 2) return -1;
  const f = name.charCodeAt(0) - 97;
  const r = name.charCodeAt(1) - 49;
  if (f < 0 || f > 7 || r < 0 || r > 7) return -1;
  return r * 16 + f;
}

// Castling rights mask: moving from or to these squares clears rights.
const CASTLE_MASK = new Uint8Array(128).fill(15);
CASTLE_MASK[0] = 15 & ~WQ;
CASTLE_MASK[4] = 15 & ~(WK | WQ);
CASTLE_MASK[7] = 15 & ~WK;
CASTLE_MASK[112] = 15 & ~BQ;
CASTLE_MASK[116] = 15 & ~(BK | BQ);
CASTLE_MASK[119] = 15 & ~BK;

// Zobrist keys from a fixed seed, so every client and the server agree.
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}
const rnd = mulberry32(0x5eed1e55);
const Z_PIECE_LO = new Uint32Array(16 * 128), Z_PIECE_HI = new Uint32Array(16 * 128);
for (let i = 0; i < 16 * 128; i++) { Z_PIECE_LO[i] = rnd(); Z_PIECE_HI[i] = rnd(); }
const Z_CASTLE_LO = new Uint32Array(16), Z_CASTLE_HI = new Uint32Array(16);
for (let i = 0; i < 16; i++) { Z_CASTLE_LO[i] = rnd(); Z_CASTLE_HI[i] = rnd(); }
const Z_EP_LO = new Uint32Array(8), Z_EP_HI = new Uint32Array(8);
for (let i = 0; i < 8; i++) { Z_EP_LO[i] = rnd(); Z_EP_HI[i] = rnd(); }
const Z_SIDE_LO = rnd(), Z_SIDE_HI = rnd();

export class Chess {
  constructor(fen = START_FEN) {
    this.board = new Int8Array(128);
    this.load(fen);
  }

  // ---------------------------------------------------------------- FEN

  load(fen) {
    const parts = String(fen).trim().split(/\s+/);
    if (parts.length < 4) throw new Error('Invalid FEN');
    const board = new Int8Array(128);
    const rows = parts[0].split('/');
    if (rows.length !== 8) throw new Error('Invalid FEN');
    const kings = [-1, -1];
    for (let i = 0; i < 8; i++) {
      const rank = 7 - i;
      let file = 0;
      for (const ch of rows[i]) {
        if (ch >= '1' && ch <= '8') { file += +ch; continue; }
        const lower = ch.toLowerCase();
        const type = PIECE_CHARS.indexOf(lower);
        if (type <= 0 || file > 7) throw new Error('Invalid FEN');
        const color = ch === lower ? BLACK : WHITE;
        const sq = rank * 16 + file;
        board[sq] = type | color;
        if (type === KING) {
          if (kings[color >> 3] !== -1) throw new Error('Invalid FEN: two kings');
          kings[color >> 3] = sq;
        }
        if (type === PAWN && (rank === 0 || rank === 7)) throw new Error('Invalid FEN: pawn on back rank');
        file++;
      }
      if (file !== 8) throw new Error('Invalid FEN');
    }
    if (kings[0] < 0 || kings[1] < 0) throw new Error('Invalid FEN: missing king');
    if (parts[1] !== 'w' && parts[1] !== 'b') throw new Error('Invalid FEN');
    this.board = board;
    this.kings = kings;
    this.turn = parts[1] === 'w' ? WHITE : BLACK;
    let c = 0;
    if (parts[2] !== '-') {
      for (const ch of parts[2]) {
        if (ch === 'K' && board[4] === (KING | WHITE) && board[7] === (ROOK | WHITE)) c |= WK;
        else if (ch === 'Q' && board[4] === (KING | WHITE) && board[0] === (ROOK | WHITE)) c |= WQ;
        else if (ch === 'k' && board[116] === (KING | BLACK) && board[119] === (ROOK | BLACK)) c |= BK;
        else if (ch === 'q' && board[116] === (KING | BLACK) && board[112] === (ROOK | BLACK)) c |= BQ;
      }
    }
    this.castling = c;
    this.ep = -1;
    if (parts[3] !== '-') {
      const ep = sqParse(parts[3]);
      if (ep >= 0) this.ep = this._epIfCapturable(ep, this.turn);
    }
    this.halfmove = parts[4] ? Math.max(0, parseInt(parts[4], 10) || 0) : 0;
    this.fullmove = parts[5] ? Math.max(1, parseInt(parts[5], 10) || 1) : 1;
    // the side not to move must not be in check
    if (this.isAttacked(this.kings[(this.turn ^ BLACK) >> 3], this.turn)) {
      throw new Error('Invalid FEN: side not to move is in check');
    }
    this.stack = [];
    this.sanHistory = [];
    this.moveHistory = [];
    this.startFen = this.fen();
    this._computeHash();
    this.histLo = [this.hashLo];
    this.histHi = [this.hashHi];
    return this;
  }

  // ep square stored only when the side to move could actually capture there
  _epIfCapturable(epSq, side) {
    const pawn = PAWN | side;
    const from = side === WHITE ? epSq - 16 : epSq + 16; // square of the pawn that just moved
    const l = from - 1, r = from + 1;
    if ((!(l & 0x88) && this.board[l] === pawn) || (!(r & 0x88) && this.board[r] === pawn)) return epSq;
    return -1;
  }

  _computeHash() {
    let lo = 0, hi = 0;
    for (let sq = 0; sq < 128; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      const p = this.board[sq];
      if (p) { lo ^= Z_PIECE_LO[p * 128 + sq]; hi ^= Z_PIECE_HI[p * 128 + sq]; }
    }
    lo ^= Z_CASTLE_LO[this.castling]; hi ^= Z_CASTLE_HI[this.castling];
    if (this.ep >= 0) { lo ^= Z_EP_LO[this.ep & 7]; hi ^= Z_EP_HI[this.ep & 7]; }
    if (this.turn === BLACK) { lo ^= Z_SIDE_LO; hi ^= Z_SIDE_HI; }
    this.hashLo = lo >>> 0; this.hashHi = hi >>> 0;
  }

  fen() {
    let s = '';
    for (let rank = 7; rank >= 0; rank--) {
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const p = this.board[rank * 16 + file];
        if (!p) { empty++; continue; }
        if (empty) { s += empty; empty = 0; }
        const ch = PIECE_CHARS[p & 7];
        s += p & BLACK ? ch : ch.toUpperCase();
      }
      if (empty) s += empty;
      if (rank) s += '/';
    }
    let c = '';
    if (this.castling & WK) c += 'K';
    if (this.castling & WQ) c += 'Q';
    if (this.castling & BK) c += 'k';
    if (this.castling & BQ) c += 'q';
    return `${s} ${this.turn === WHITE ? 'w' : 'b'} ${c || '-'} ${this.ep >= 0 ? sqName(this.ep) : '-'} ${this.halfmove} ${this.fullmove}`;
  }

  // ---------------------------------------------------------- attacks

  isAttacked(sq, by) {
    const b = this.board;
    if (by === WHITE) {
      if (!((sq - 15) & 0x88) && b[sq - 15] === (PAWN | WHITE)) return true;
      if (!((sq - 17) & 0x88) && b[sq - 17] === (PAWN | WHITE)) return true;
    } else {
      if (!((sq + 15) & 0x88) && b[sq + 15] === (PAWN | BLACK)) return true;
      if (!((sq + 17) & 0x88) && b[sq + 17] === (PAWN | BLACK)) return true;
    }
    const n = KNIGHT | by, k = KING | by;
    for (let i = 0; i < 8; i++) {
      let t = sq + KNIGHT_OFFSETS[i];
      if (!(t & 0x88) && b[t] === n) return true;
      t = sq + KING_OFFSETS[i];
      if (!(t & 0x88) && b[t] === k) return true;
    }
    const bq = BISHOP | by, rq = ROOK | by, q = QUEEN | by;
    for (let i = 0; i < 4; i++) {
      const d = BISHOP_DIRS[i];
      let t = sq + d;
      while (!(t & 0x88)) {
        const p = b[t];
        if (p) { if (p === bq || p === q) return true; break; }
        t += d;
      }
    }
    for (let i = 0; i < 4; i++) {
      const d = ROOK_DIRS[i];
      let t = sq + d;
      while (!(t & 0x88)) {
        const p = b[t];
        if (p) { if (p === rq || p === q) return true; break; }
        t += d;
      }
    }
    return false;
  }

  inCheck(side = this.turn) {
    return this.isAttacked(this.kings[side >> 3], side ^ BLACK);
  }

  // ---------------------------------------------------- move generation

  // Pseudo-legal moves (may leave own king in check). capturesOnly also
  // includes queen promotions, for quiescence search.
  generate(out, capturesOnly = false) {
    const b = this.board, us = this.turn, them = us ^ BLACK;
    for (let sq = 0; sq < 128; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      const p = b[sq];
      if (!p || (p & BLACK) !== us) continue;
      const type = p & 7;
      if (type === PAWN) {
        const dir = us === WHITE ? 16 : -16;
        const rank = sq >> 4;
        const promoRank = us === WHITE ? 6 : 1; // rank pawn is on before promoting
        const startRank = us === WHITE ? 1 : 6;
        const to = sq + dir;
        if (b[to] === 0) {
          if (rank === promoRank) {
            out.push(encode(sq, to, QUEEN, 0));
            if (!capturesOnly) {
              out.push(encode(sq, to, KNIGHT, 0));
              out.push(encode(sq, to, ROOK, 0));
              out.push(encode(sq, to, BISHOP, 0));
            }
          } else if (!capturesOnly) {
            out.push(encode(sq, to, 0, 0));
            if (rank === startRank && b[to + dir] === 0) out.push(encode(sq, to + dir, 0, FLAG_DOUBLE));
          }
        }
        for (let side = -1; side <= 1; side += 2) {
          const t = to + side;
          if (t & 0x88) continue;
          const target = b[t];
          if (target && (target & BLACK) === them) {
            if (rank === promoRank) {
              out.push(encode(sq, t, QUEEN, 0));
              if (!capturesOnly) {
                out.push(encode(sq, t, KNIGHT, 0));
                out.push(encode(sq, t, ROOK, 0));
                out.push(encode(sq, t, BISHOP, 0));
              }
            } else out.push(encode(sq, t, 0, 0));
          } else if (t === this.ep) {
            out.push(encode(sq, t, 0, FLAG_EP));
          }
        }
      } else if (type === KNIGHT || type === KING) {
        const offs = type === KNIGHT ? KNIGHT_OFFSETS : KING_OFFSETS;
        for (let i = 0; i < 8; i++) {
          const t = sq + offs[i];
          if (t & 0x88) continue;
          const target = b[t];
          if (target) { if ((target & BLACK) === them) out.push(encode(sq, t, 0, 0)); }
          else if (!capturesOnly) out.push(encode(sq, t, 0, 0));
        }
        if (type === KING && !capturesOnly) this._genCastles(out, sq);
      } else {
        const dirs = type === BISHOP ? BISHOP_DIRS : type === ROOK ? ROOK_DIRS : KING_OFFSETS;
        for (let i = 0; i < dirs.length; i++) {
          const d = dirs[i];
          let t = sq + d;
          while (!(t & 0x88)) {
            const target = b[t];
            if (target) {
              if ((target & BLACK) === them) out.push(encode(sq, t, 0, 0));
              break;
            }
            if (!capturesOnly) out.push(encode(sq, t, 0, 0));
            t += d;
          }
        }
      }
    }
    return out;
  }

  _genCastles(out, sq) {
    const b = this.board, us = this.turn, them = us ^ BLACK;
    const base = us === WHITE ? 0 : 112;
    if (sq !== base + 4) return;
    const kRight = us === WHITE ? WK : BK, qRight = us === WHITE ? WQ : BQ;
    if (this.castling & kRight && !b[base + 5] && !b[base + 6] && b[base + 7] === (ROOK | us) &&
        !this.isAttacked(base + 4, them) && !this.isAttacked(base + 5, them) && !this.isAttacked(base + 6, them)) {
      out.push(encode(sq, base + 6, 0, FLAG_CASTLE));
    }
    if (this.castling & qRight && !b[base + 3] && !b[base + 2] && !b[base + 1] && b[base] === (ROOK | us) &&
        !this.isAttacked(base + 4, them) && !this.isAttacked(base + 3, them) && !this.isAttacked(base + 2, them)) {
      out.push(encode(sq, base + 2, 0, FLAG_CASTLE));
    }
  }

  legalMoves() {
    const pseudo = this.generate([]);
    const legal = [];
    const us = this.turn;
    for (const m of pseudo) {
      this.makeMove(m);
      if (!this.isAttacked(this.kings[us >> 3], us ^ BLACK)) legal.push(m);
      this.undoMove();
    }
    return legal;
  }

  // ------------------------------------------------------ make / unmake

  makeMove(m) {
    const b = this.board;
    const from = m & 127, to = (m >> 7) & 127, promo = (m >> 14) & 7, flag = m >> 17;
    const piece = b[from], us = this.turn, them = us ^ BLACK;
    let capSq = to;
    if (flag & FLAG_EP) capSq = us === WHITE ? to - 16 : to + 16;
    const captured = b[capSq];
    this.stack.push({ m, captured, castling: this.castling, ep: this.ep, halfmove: this.halfmove, lo: this.hashLo, hi: this.hashHi });
    let lo = this.hashLo, hi = this.hashHi;
    if (captured) {
      b[capSq] = 0;
      lo ^= Z_PIECE_LO[captured * 128 + capSq]; hi ^= Z_PIECE_HI[captured * 128 + capSq];
    }
    const placed = promo ? (promo | us) : piece;
    b[from] = 0;
    b[to] = placed;
    lo ^= Z_PIECE_LO[piece * 128 + from] ^ Z_PIECE_LO[placed * 128 + to];
    hi ^= Z_PIECE_HI[piece * 128 + from] ^ Z_PIECE_HI[placed * 128 + to];
    if (flag & FLAG_CASTLE) {
      let rf, rt;
      if (to === from + 2) { rf = from + 3; rt = from + 1; } else { rf = from - 4; rt = from - 1; }
      const rook = b[rf];
      b[rf] = 0; b[rt] = rook;
      lo ^= Z_PIECE_LO[rook * 128 + rf] ^ Z_PIECE_LO[rook * 128 + rt];
      hi ^= Z_PIECE_HI[rook * 128 + rf] ^ Z_PIECE_HI[rook * 128 + rt];
    }
    if ((piece & 7) === KING) this.kings[us >> 3] = to;
    const newCastling = this.castling & CASTLE_MASK[from] & CASTLE_MASK[to];
    if (newCastling !== this.castling) {
      lo ^= Z_CASTLE_LO[this.castling] ^ Z_CASTLE_LO[newCastling];
      hi ^= Z_CASTLE_HI[this.castling] ^ Z_CASTLE_HI[newCastling];
      this.castling = newCastling;
    }
    if (this.ep >= 0) { lo ^= Z_EP_LO[this.ep & 7]; hi ^= Z_EP_HI[this.ep & 7]; }
    this.ep = -1;
    if (flag & FLAG_DOUBLE) {
      const epSq = (from + to) >> 1;
      const enemyPawn = PAWN | them;
      if ((!((to - 1) & 0x88) && b[to - 1] === enemyPawn) || (!((to + 1) & 0x88) && b[to + 1] === enemyPawn)) {
        this.ep = epSq;
        lo ^= Z_EP_LO[epSq & 7]; hi ^= Z_EP_HI[epSq & 7];
      }
    }
    if ((piece & 7) === PAWN || captured) this.halfmove = 0; else this.halfmove++;
    if (us === BLACK) this.fullmove++;
    this.turn = them;
    lo ^= Z_SIDE_LO; hi ^= Z_SIDE_HI;
    this.hashLo = lo >>> 0; this.hashHi = hi >>> 0;
    this.histLo.push(this.hashLo); this.histHi.push(this.hashHi);
  }

  undoMove() {
    const u = this.stack.pop();
    if (!u) return;
    this.histLo.pop(); this.histHi.pop();
    const b = this.board, m = u.m;
    const from = m & 127, to = (m >> 7) & 127, promo = (m >> 14) & 7, flag = m >> 17;
    const them = this.turn, us = them ^ BLACK;
    const moved = b[to];
    b[from] = promo ? (PAWN | us) : moved;
    b[to] = 0;
    if (flag & FLAG_EP) b[us === WHITE ? to - 16 : to + 16] = u.captured;
    else b[to] = u.captured;
    if (flag & FLAG_CASTLE) {
      let rf, rt;
      if (to === from + 2) { rf = from + 3; rt = from + 1; } else { rf = from - 4; rt = from - 1; }
      b[rf] = b[rt]; b[rt] = 0;
    }
    if ((b[from] & 7) === KING) this.kings[us >> 3] = from;
    this.turn = us;
    if (us === BLACK) this.fullmove--;
    this.castling = u.castling; this.ep = u.ep; this.halfmove = u.halfmove;
    this.hashLo = u.lo; this.hashHi = u.hi;
  }

  // Null move for the engine's null-move pruning.
  makeNull() {
    this.stack.push({ m: -1, captured: 0, castling: this.castling, ep: this.ep, halfmove: this.halfmove, lo: this.hashLo, hi: this.hashHi });
    let lo = this.hashLo, hi = this.hashHi;
    if (this.ep >= 0) { lo ^= Z_EP_LO[this.ep & 7]; hi ^= Z_EP_HI[this.ep & 7]; }
    this.ep = -1;
    this.halfmove++;
    this.turn ^= BLACK;
    lo ^= Z_SIDE_LO; hi ^= Z_SIDE_HI;
    this.hashLo = lo >>> 0; this.hashHi = hi >>> 0;
    this.histLo.push(this.hashLo); this.histHi.push(this.hashHi);
  }
  undoNull() {
    const u = this.stack.pop();
    this.histLo.pop(); this.histHi.pop();
    this.turn ^= BLACK;
    this.ep = u.ep; this.halfmove = u.halfmove; this.hashLo = u.lo; this.hashHi = u.hi;
  }

  // ------------------------------------------------------- draw rules

  // How many times the current position occurred before (same side to move).
  repetitions() {
    const n = this.histLo.length - 1;
    const lo = this.hashLo, hi = this.hashHi;
    let count = 0;
    const limit = Math.max(0, n - this.halfmove);
    for (let i = n - 2; i >= limit; i -= 2) {
      if (this.histLo[i] === lo && this.histHi[i] === hi) count++;
    }
    return count;
  }

  insufficientMaterial() {
    let minors = 0, bishopsLight = 0, bishopsDark = 0, knights = 0;
    for (let sq = 0; sq < 128; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      const p = this.board[sq];
      if (!p) continue;
      const t = p & 7;
      if (t === PAWN || t === ROOK || t === QUEEN) return false;
      if (t === KNIGHT) { knights++; minors++; }
      if (t === BISHOP) {
        minors++;
        if (((sq >> 4) + (sq & 7)) % 2) bishopsLight++; else bishopsDark++;
      }
    }
    if (minors <= 1) return true;
    if (knights === 0 && (bishopsLight === 0 || bishopsDark === 0)) return true;
    return false;
  }

  // True if `side` has nothing that could ever deliver mate (used for timeouts).
  cannotWin(side) {
    let others = 0;
    for (let sq = 0; sq < 128; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      const p = this.board[sq];
      if (!p || (p & BLACK) !== side) continue;
      const t = p & 7;
      if (t === PAWN || t === ROOK || t === QUEEN) return false;
      if (t !== KING) others++;
    }
    return others <= 1;
  }

  // Game status for the current position.
  status() {
    const legal = this.legalMoves();
    if (legal.length === 0) {
      if (this.inCheck()) return { over: true, result: this.turn === WHITE ? '0-1' : '1-0', reason: 'checkmate' };
      return { over: true, result: '1/2-1/2', reason: 'stalemate' };
    }
    if (this.insufficientMaterial()) return { over: true, result: '1/2-1/2', reason: 'insufficient material' };
    if (this.repetitions() >= 2) return { over: true, result: '1/2-1/2', reason: 'threefold repetition' };
    if (this.halfmove >= 100) return { over: true, result: '1/2-1/2', reason: 'fifty-move rule' };
    return { over: false, result: null, reason: null };
  }

  // --------------------------------------------------- notation helpers

  uci(m) {
    const p = movePromo(m);
    return sqName(moveFrom(m)) + sqName(moveTo(m)) + (p ? PIECE_CHARS[p] : '');
  }

  san(m, legal = this.legalMoves()) {
    const from = moveFrom(m), to = moveTo(m), promo = movePromo(m), flag = moveFlag(m);
    const piece = this.board[from], type = piece & 7;
    let s;
    if (flag & FLAG_CASTLE) {
      s = to > from ? 'O-O' : 'O-O-O';
    } else {
      const capture = this.board[to] !== 0 || (flag & FLAG_EP);
      if (type === PAWN) {
        s = capture ? 'abcdefgh'[from & 7] + 'x' : '';
        s += sqName(to);
        if (promo) s += '=' + PIECE_CHARS[promo].toUpperCase();
      } else {
        s = PIECE_CHARS[type].toUpperCase();
        let ambiguous = false, sameFile = false, sameRank = false;
        for (const o of legal) {
          if (o === m) continue;
          const of = moveFrom(o);
          if (moveTo(o) === to && of !== from && this.board[of] === piece) {
            ambiguous = true;
            if ((of & 7) === (from & 7)) sameFile = true;
            if ((of >> 4) === (from >> 4)) sameRank = true;
          }
        }
        if (ambiguous) {
          if (!sameFile) s += 'abcdefgh'[from & 7];
          else if (!sameRank) s += (from >> 4) + 1;
          else s += sqName(from);
        }
        if (capture) s += 'x';
        s += sqName(to);
      }
    }
    this.makeMove(m);
    if (this.inCheck()) {
      s += this.legalMoves().length === 0 ? '#' : '+';
    }
    this.undoMove();
    return s;
  }

  // Find a legal move from UCI ("e2e4", "e7e8q"), SAN ("Nf3", "exd5", "O-O")
  // or an object {from, to, promotion}.
  parseMove(input, legal = this.legalMoves()) {
    if (input && typeof input === 'object') {
      const from = sqParse(input.from), to = sqParse(input.to);
      const promo = input.promotion ? PIECE_CHARS.indexOf(String(input.promotion).toLowerCase()) : 0;
      return legal.find((m) => moveFrom(m) === from && moveTo(m) === to && movePromo(m) === (promo > 0 ? promo : movePromo(m) && QUEEN)) ?? null;
    }
    if (typeof input !== 'string') return null;
    const str = input.trim();
    if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(str)) {
      const from = sqParse(str.slice(0, 2)), to = sqParse(str.slice(2, 4));
      const promo = str[4] ? PIECE_CHARS.indexOf(str[4]) : 0;
      return legal.find((m) => moveFrom(m) === from && moveTo(m) === to && movePromo(m) === promo) ?? null;
    }
    const clean = (s) => s.replace(/[+#?!]/g, '').replace(/0/g, 'O').replace(/=/g, '');
    const target = clean(str);
    for (const m of legal) {
      if (clean(this.san(m, legal)) === target) return m;
    }
    return null;
  }

  // High-level move: records SAN history. Returns a description or null.
  move(input) {
    const legal = this.legalMoves();
    const m = typeof input === 'number' ? (legal.includes(input) ? input : null) : this.parseMove(input, legal);
    if (m === null) return null;
    const info = this.describe(m, legal);
    this.makeMove(m);
    this.sanHistory.push(info.san);
    this.moveHistory.push(info);
    return info;
  }

  undo() {
    if (!this.moveHistory.length) return null;
    this.undoMove();
    this.sanHistory.pop();
    return this.moveHistory.pop();
  }

  describe(m, legal = this.legalMoves()) {
    const from = moveFrom(m), to = moveTo(m), flag = moveFlag(m);
    const capSq = flag & FLAG_EP ? (this.turn === WHITE ? to - 16 : to + 16) : to;
    const cap = this.board[capSq];
    const promo = movePromo(m);
    return {
      from: sqName(from),
      to: sqName(to),
      piece: PIECE_CHARS[this.board[from] & 7],
      color: this.turn === WHITE ? 'w' : 'b',
      captured: cap ? PIECE_CHARS[cap & 7] : null,
      promotion: promo ? PIECE_CHARS[promo] : null,
      castle: flag & FLAG_CASTLE ? (to > from ? 'k' : 'q') : null,
      enPassant: !!(flag & FLAG_EP),
      san: this.san(m, legal),
      uci: this.uci(m),
    };
  }

  // { 'e2': ['e3','e4'], ... } for the board UI
  legalDests() {
    const dests = {};
    for (const m of this.legalMoves()) {
      const f = sqName(moveFrom(m));
      (dests[f] ||= []);
      const t = sqName(moveTo(m));
      if (!dests[f].includes(t)) dests[f].push(t);
    }
    return dests;
  }

  turnColor() { return this.turn === WHITE ? 'w' : 'b'; }

  // { a1: 'wR', ... }
  pieces() {
    const out = {};
    for (let sq = 0; sq < 128; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      const p = this.board[sq];
      if (p) out[sqName(sq)] = (p & BLACK ? 'b' : 'w') + PIECE_CHARS[p & 7].toUpperCase();
    }
    return out;
  }

  get(square) {
    const p = this.board[sqParse(square)];
    return p ? { color: p & BLACK ? 'b' : 'w', type: PIECE_CHARS[p & 7] } : null;
  }

  checkSquare() {
    return this.inCheck() ? sqName(this.kings[this.turn >> 3]) : null;
  }

  // Material balance in pawns from white's view and captured lists.
  material() {
    const values = [0, 1, 3, 3, 5, 9, 0];
    const start = [0, 8, 2, 2, 2, 1, 1];
    const counts = { w: [0, 0, 0, 0, 0, 0, 0], b: [0, 0, 0, 0, 0, 0, 0] };
    for (let sq = 0; sq < 128; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      const p = this.board[sq];
      if (p) counts[p & BLACK ? 'b' : 'w'][p & 7]++;
    }
    let diff = 0;
    const captured = { w: [], b: [] }; // pieces of that color that were taken
    for (let t = 1; t <= 5; t++) {
      diff += (counts.w[t] - counts.b[t]) * values[t];
      for (const c of ['w', 'b']) {
        for (let i = counts[c][t]; i < start[t]; i++) captured[c].push(PIECE_CHARS[t]);
      }
    }
    return { diff, captured };
  }

  pgn(headers = {}) {
    const h = { Event: 'Casual game', Site: 'Rookery', Date: '????.??.??', White: '?', Black: '?', Result: '*', ...headers };
    if (this.startFen !== START_FEN) { h.SetUp = '1'; h.FEN = this.startFen; }
    let out = '';
    for (const [k, v] of Object.entries(h)) out += `[${k} "${String(v).replace(/["\\]/g, '')}"]\n`;
    out += '\n';
    const startWhite = this.startFen.split(' ')[1] === 'w';
    let num = parseInt(this.startFen.split(' ')[5] || '1', 10);
    const parts = [];
    this.sanHistory.forEach((san, i) => {
      const whiteMove = startWhite ? i % 2 === 0 : i % 2 === 1;
      if (whiteMove) parts.push(`${num}. ${san}`);
      else {
        if (i === 0) parts.push(`${num}... ${san}`); else parts.push(san);
        num++;
      }
    });
    parts.push(h.Result);
    // wrap at 80 columns
    let line = '';
    for (const p of parts) {
      if (line.length + p.length + 1 > 80) { out += line.trimEnd() + '\n'; line = ''; }
      line += p + ' ';
    }
    return out + line.trimEnd() + '\n';
  }
}

// Parse a PGN into { headers, game } (game is a Chess with moves played).
export function parsePgn(text) {
  const headers = {};
  const headerRe = /^\s*\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm;
  let m;
  while ((m = headerRe.exec(text))) headers[m[1]] = m[2];
  let body = text.replace(/^\s*\[.*\]\s*$/gm, ' ');
  body = body.replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ');
  // strip nested variations
  let prev;
  do { prev = body; body = body.replace(/\([^()]*\)/g, ' '); } while (body !== prev);
  body = body.replace(/\$\d+/g, ' ').replace(/\d+\.(\.\.)?/g, ' ');
  const tokens = body.split(/\s+/).filter((t) => t && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t));
  const game = new Chess(headers.FEN || START_FEN);
  for (const t of tokens) {
    if (!game.move(t)) throw new Error(`Illegal or unreadable move: ${t}`);
  }
  return { headers, game };
}

// Replay a list of UCI moves from the start position (server-side validation).
export function replay(uciMoves, fen = START_FEN) {
  const game = new Chess(fen);
  for (const u of uciMoves) {
    if (!game.move(u)) throw new Error(`Illegal move ${u}`);
  }
  return game;
}
