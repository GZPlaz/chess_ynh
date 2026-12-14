// Profile cosmetics. Players unlock more of them the more games they finish;
// the owner has everything, plus a few pieces nobody else can get.
// Used by the server (to check choices) and the browser (to draw them).

// games: finished games needed. owner: only the site owner can use it.
export const COSMETICS = {
  nameColor: {
    label: 'Name colour',
    items: [
      { id: 'plain', name: 'Plain', games: 0 },
      { id: 'sand', name: 'Sand', games: 3 },
      { id: 'sage', name: 'Sage', games: 10 },
      { id: 'sky', name: 'Sky', games: 20 },
      { id: 'rose', name: 'Rose', games: 35 },
      { id: 'ember', name: 'Ember', games: 60 },
      { id: 'violet', name: 'Violet', games: 100 },
      { id: 'gold', name: 'Gold', games: 200 },
      { id: 'holo', name: 'Holographic', owner: true },
      { id: 'molten', name: 'Molten gold', owner: true },
      { id: 'nebula', name: 'Nebula', owner: true },
    ],
  },
  avatar: {
    label: 'Avatar colour',
    items: [
      { id: 'auto', name: 'From your name', games: 0 },
      { id: 'walnut', name: 'Walnut', games: 1 },
      { id: 'moss', name: 'Moss', games: 5 },
      { id: 'slate', name: 'Slate', games: 15 },
      { id: 'plum', name: 'Plum', games: 30 },
      { id: 'teal', name: 'Teal', games: 50 },
      { id: 'crimson', name: 'Crimson', games: 80 },
      { id: 'midnight', name: 'Midnight', games: 150 },
      { id: 'holo', name: 'Holographic', owner: true },
      { id: 'obsidian', name: 'Obsidian', owner: true },
    ],
  },
  frame: {
    label: 'Avatar frame',
    items: [
      { id: 'none', name: 'None', games: 0 },
      { id: 'thin', name: 'Thin ring', games: 5 },
      { id: 'double', name: 'Double ring', games: 15 },
      { id: 'bronze', name: 'Bronze', games: 30 },
      { id: 'silver', name: 'Silver', games: 75 },
      { id: 'gold', name: 'Gold', games: 150 },
      { id: 'laurel', name: 'Laurel', games: 300 },
      { id: 'holo', name: 'Holographic', owner: true },
      { id: 'royal', name: 'Royal', owner: true },
    ],
  },
  flair: {
    label: 'Flair',
    items: [
      { id: 'none', name: 'None', games: 0 },
      { id: 'pawn', name: 'Pawn', games: 10, glyph: '♟' },
      { id: 'knight', name: 'Knight', games: 25, glyph: '♞' },
      { id: 'bishop', name: 'Bishop', games: 50, glyph: '♝' },
      { id: 'rook', name: 'Rook', games: 100, glyph: '♜' },
      { id: 'queen', name: 'Queen', games: 250, glyph: '♛' },
      { id: 'king', name: 'King', games: 500, glyph: '♚' },
      { id: 'crown', name: 'Crown', owner: true, glyph: '♔' },
      { id: 'star', name: 'Star', owner: true, glyph: '✦' },
    ],
  },
  banner: {
    label: 'Profile banner',
    items: [
      { id: 'plain', name: 'Plain', games: 0 },
      { id: 'dusk', name: 'Dusk', games: 8 },
      { id: 'forest', name: 'Forest', games: 20 },
      { id: 'harbour', name: 'Harbour', games: 40 },
      { id: 'ember', name: 'Ember', games: 80 },
      { id: 'royal', name: 'Royal', games: 150 },
      { id: 'checker', name: 'Checkerboard', games: 250 },
      { id: 'holo', name: 'Holographic', owner: true },
      { id: 'aurora', name: 'Aurora', owner: true },
      { id: 'starfield', name: 'Starfield', owner: true },
    ],
  },
};

export const SLOTS = Object.keys(COSMETICS);
export const DEFAULT_LOOK = Object.fromEntries(SLOTS.map((s) => [s, COSMETICS[s].items[0].id]));

export function findItem(slot, id) {
  return COSMETICS[slot]?.items.find((i) => i.id === id) ?? null;
}

export function isUnlocked(item, { games = 0, role = 'user' } = {}) {
  if (!item) return false;
  if (role === 'owner') return true;
  if (item.owner) return false;
  return games >= item.games;
}

// The choices actually shown: anything no longer unlocked falls back to the default.
export function effectiveLook(chosen, who) {
  const out = {};
  for (const slot of SLOTS) {
    const item = findItem(slot, chosen?.[slot]);
    out[slot] = isUnlocked(item, who) ? item.id : DEFAULT_LOOK[slot];
  }
  return out;
}

// Levels follow the unlock steps: each one opens something new.
export const LEVEL_STEPS = [...new Set(SLOTS.flatMap((s) => COSMETICS[s].items.filter((i) => !i.owner).map((i) => i.games)))].sort((a, b) => a - b);

export function levelFor(games) {
  let level = 0;
  for (const g of LEVEL_STEPS) if (games >= g) level++;
  const next = LEVEL_STEPS.find((g) => g > games) ?? null;
  return { level, next };
}

export const STAFF_TAGS = { mod: 'Mod', admin: 'Admin', owner: 'Owner' };
