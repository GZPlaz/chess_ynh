// Profile cosmetics. Players unlock more of them the more games they finish.
// Some items are never unlocked by playing:
//   owner: the owner's private collection, invisible to everyone else unless granted;
//   special: prizes the owner hands out (to tournament winners, say).
// The owner has everything and can grant any item to any player.
// Used by the server (to check choices) and the browser (to draw them).

export const COSMETICS = {
  nameColor: {
    label: 'Name colour',
    items: [
      { id: 'plain', name: 'Plain', games: 0 },
      { id: 'sand', name: 'Sand', games: 3 },
      { id: 'mint', name: 'Mint', games: 6 },
      { id: 'sage', name: 'Sage', games: 10 },
      { id: 'coral', name: 'Coral', games: 15 },
      { id: 'sky', name: 'Sky', games: 20 },
      { id: 'lavender', name: 'Lavender', games: 28 },
      { id: 'rose', name: 'Rose', games: 35 },
      { id: 'copper', name: 'Copper', games: 45 },
      { id: 'ember', name: 'Ember', games: 60 },
      { id: 'ice', name: 'Ice', games: 80 },
      { id: 'violet', name: 'Violet', games: 100 },
      { id: 'emerald', name: 'Emerald', games: 130 },
      { id: 'sapphire', name: 'Sapphire', games: 160 },
      { id: 'gold', name: 'Gold', games: 200 },
      { id: 'ruby', name: 'Ruby', games: 260 },
      { id: 'sunset', name: 'Sunset', games: 350, animated: true },
      { id: 'ocean', name: 'Ocean', games: 450, animated: true },
      { id: 'champion', name: 'Champion', special: true },
      { id: 'inferno', name: 'Inferno', special: true },
      { id: 'holo', name: 'Holographic', owner: true },
      { id: 'molten', name: 'Molten gold', owner: true },
      { id: 'nebula', name: 'Nebula', owner: true },
      { id: 'prism', name: 'Prism', owner: true },
    ],
  },
  avatar: {
    label: 'Avatar colour',
    items: [
      { id: 'auto', name: 'From your name', games: 0 },
      { id: 'walnut', name: 'Walnut', games: 1 },
      { id: 'moss', name: 'Moss', games: 5 },
      { id: 'sandstone', name: 'Sandstone', games: 8 },
      { id: 'slate', name: 'Slate', games: 15 },
      { id: 'rust', name: 'Rust', games: 22 },
      { id: 'plum', name: 'Plum', games: 30 },
      { id: 'olive', name: 'Olive', games: 40 },
      { id: 'teal', name: 'Teal', games: 50 },
      { id: 'crimson', name: 'Crimson', games: 80 },
      { id: 'indigo', name: 'Indigo', games: 110 },
      { id: 'midnight', name: 'Midnight', games: 150 },
      { id: 'sunrise', name: 'Sunrise', games: 220 },
      { id: 'lagoon', name: 'Lagoon', games: 300 },
      { id: 'trophy', name: 'Trophy gold', special: true },
      { id: 'holo', name: 'Holographic', owner: true },
      { id: 'obsidian', name: 'Obsidian', owner: true },
      { id: 'galaxy', name: 'Galaxy', owner: true },
    ],
  },
  frame: {
    label: 'Avatar frame',
    items: [
      { id: 'none', name: 'None', games: 0 },
      { id: 'thin', name: 'Thin ring', games: 5 },
      { id: 'dashed', name: 'Stitched', games: 10 },
      { id: 'double', name: 'Double ring', games: 15 },
      { id: 'wood', name: 'Wood', games: 22 },
      { id: 'bronze', name: 'Bronze', games: 30 },
      { id: 'jade', name: 'Jade', games: 50 },
      { id: 'silver', name: 'Silver', games: 75 },
      { id: 'ice', name: 'Frost', games: 110 },
      { id: 'gold', name: 'Gold', games: 150 },
      { id: 'flame', name: 'Flame', games: 220, animated: true },
      { id: 'laurel', name: 'Laurel', games: 300 },
      { id: 'neon', name: 'Neon', games: 400, animated: true },
      { id: 'champion', name: 'Champion', special: true },
      { id: 'holo', name: 'Holographic', owner: true },
      { id: 'royal', name: 'Royal', owner: true },
      { id: 'galaxy', name: 'Galaxy', owner: true },
    ],
  },
  flair: {
    label: 'Flair',
    items: [
      { id: 'none', name: 'None', games: 0 },
      { id: 'pawn', name: 'Pawn', games: 10, glyph: '♟' },
      { id: 'clover', name: 'Clover', games: 18, glyph: '☘' },
      { id: 'knight', name: 'Knight', games: 25, glyph: '♞' },
      { id: 'bolt', name: 'Bolt', games: 35, glyph: 'ϟ' },
      { id: 'bishop', name: 'Bishop', games: 50, glyph: '♝' },
      { id: 'snow', name: 'Snowflake', games: 70, glyph: '❄' },
      { id: 'rook', name: 'Rook', games: 100, glyph: '♜' },
      { id: 'sun', name: 'Sun', games: 140, glyph: '☀' },
      { id: 'swords', name: 'Crossed swords', games: 180, glyph: '⚔' },
      { id: 'queen', name: 'Queen', games: 250, glyph: '♛' },
      { id: 'heart', name: 'Heart', games: 320, glyph: '♥' },
      { id: 'king', name: 'King', games: 500, glyph: '♚' },
      { id: 'laurels', name: 'Laurels', special: true, glyph: '❦' },
      { id: 'crown', name: 'Crown', owner: true, glyph: '♔' },
      { id: 'star', name: 'Star', owner: true, glyph: '✦' },
      { id: 'diamond', name: 'Diamond', owner: true, glyph: '◆' },
    ],
  },
  banner: {
    label: 'Profile banner',
    items: [
      { id: 'plain', name: 'Plain', games: 0 },
      { id: 'dusk', name: 'Dusk', games: 8 },
      { id: 'forest', name: 'Forest', games: 20 },
      { id: 'sakura', name: 'Sakura', games: 30 },
      { id: 'harbour', name: 'Harbour', games: 40 },
      { id: 'desert', name: 'Desert', games: 55 },
      { id: 'ember', name: 'Ember', games: 80 },
      { id: 'glacier', name: 'Glacier', games: 110 },
      { id: 'royal', name: 'Royal', games: 150 },
      { id: 'noir', name: 'Noir', games: 200 },
      { id: 'checker', name: 'Checkerboard', games: 250 },
      { id: 'sunset', name: 'Sunset', games: 350 },
      { id: 'hall', name: 'Hall of fame', special: true },
      { id: 'holo', name: 'Holographic', owner: true },
      { id: 'aurora', name: 'Aurora', owner: true },
      { id: 'starfield', name: 'Starfield', owner: true },
      { id: 'galaxy', name: 'Galaxy', owner: true },
    ],
  },
};

export const SLOTS = Object.keys(COSMETICS);
export const DEFAULT_LOOK = Object.fromEntries(SLOTS.map((s) => [s, COSMETICS[s].items[0].id]));

export function findItem(slot, id) {
  return COSMETICS[slot]?.items.find((i) => i.id === id) ?? null;
}

// who: { games, role, grants: Set of 'slot:id' }
export function isUnlocked(item, who = {}, slot = null) {
  if (!item) return false;
  if (who.role === 'owner') return true;
  if (slot && who.grants?.has(`${slot}:${item.id}`)) return true;
  if (item.owner || item.special) return false;
  return (who.games ?? 0) >= item.games;
}

// The choices actually shown: anything no longer unlocked falls back to the default.
export function effectiveLook(chosen, who) {
  const out = {};
  for (const slot of SLOTS) {
    const item = findItem(slot, chosen?.[slot]);
    out[slot] = isUnlocked(item, who, slot) ? item.id : DEFAULT_LOOK[slot];
  }
  return out;
}

// Levels follow the unlock steps: each one opens something new.
export const LEVEL_STEPS = [...new Set(SLOTS.flatMap((s) => COSMETICS[s].items.filter((i) => i.games != null).map((i) => i.games)))].sort((a, b) => a - b);

export function levelFor(games) {
  let level = 0;
  for (const g of LEVEL_STEPS) if (games >= g) level++;
  const next = LEVEL_STEPS.find((g) => g > games) ?? null;
  return { level, next };
}

export const STAFF_TAGS = { mod: 'Mod', admin: 'Admin', owner: 'Owner' };

// Rating tags, from a player's best established rating against people
// (bullet, blitz or rapid, at least RATED_GAMES_FOR_TAG games played).
export const RATED_GAMES_FOR_TAG = 10;
export const RATING_TAGS = [
  { id: 'legend', name: 'Legend', min: 2400 },
  { id: 'grandmaster', name: 'Grandmaster', min: 2200 },
  { id: 'master', name: 'Master', min: 2000 },
  { id: 'expert', name: 'Expert', min: 1800 },
  { id: 'club', name: 'Club', min: 1600 },
];

export function ratingTagFor(rating) {
  return RATING_TAGS.find((t) => rating >= t.min) ?? null;
}
