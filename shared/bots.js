// Computer opponents. Ratings are rough guides, not calibrated.
// depth/noise/blunder control strength; noise is in centipawns.
export const BOTS = [
  { id: 'bram', name: 'Bram', rating: 250, color: '#8a9a5b', depth: 1, noise: 220, blunder: 0.4, timeMs: 300,
    hello: 'Hi! Is the horse the one that jumps?', win: 'Wait, I won? Can we play again?', lose: 'Good game! I think I lost my queen somewhere.',
    bio: 'Learned the moves last week. Loves pushing pawns and has never heard of a fork.' },
  { id: 'lottie', name: 'Lottie', rating: 550, color: '#c47f4a', depth: 1, noise: 120, blunder: 0.22, timeMs: 400,
    hello: "Hello! I brought snacks. Let\'s play.", win: 'Ha! The library champion strikes again.', lose: "Well played. I'll get you next Saturday.",
    bio: 'Plays at the library on Saturdays. Will take anything you leave hanging.' },
  { id: 'felix', name: 'Felix', rating: 850, color: '#5b7f9a', depth: 2, noise: 80, blunder: 0.12, timeMs: 600,
    hello: 'I know this opening. Probably.', win: 'As I planned all along.', lose: 'Hm. That was not in my book.',
    bio: 'Knows his openings to move four, then improvises. Usually with confidence.' },
  { id: 'ingrid', name: 'Ingrid', rating: 1150, color: '#9a5b7a', depth: 3, noise: 50, blunder: 0.05, timeMs: 900,
    hello: 'Good afternoon. Shall we?', win: 'A solid game. Thank you.', lose: 'Fair enough. You earned that one.',
    bio: 'Club regular. Solid, a little stubborn, rarely gives away pieces for free.' },
  { id: 'mateus', name: 'Mateus', rating: 1450, color: '#6b8f6b', depth: 4, noise: 30, blunder: 0.02, timeMs: 1200,
    hello: "Let\'s see if you can keep up.", win: 'Saw that coming three moves ago.', lose: 'Okay, okay. Nice tactics.',
    bio: 'Tactically sharp and impatient. Sees two moves ahead and wants you to know it.' },
  { id: 'odile', name: 'Odile', rating: 1750, color: '#7a6b9a', depth: 5, noise: 14, blunder: 0, timeMs: 1500,
    hello: 'Take your time, dear. I always do.', win: 'Endgames are where games are won.', lose: 'Lovely play. My old students would be impressed.',
    bio: 'Retired schoolteacher, former county champion. Grinds endgames for fun.' },
  { id: 'konstantin', name: 'Konstantin', rating: 2050, color: '#9a7a4a', depth: 7, noise: 5, blunder: 0, timeMs: 2000,
    hello: 'I have analysed this position before.', win: 'As expected.', lose: 'I will be writing to you about this game.',
    bio: 'Plays correspondence chess by post and takes every game personally.' },
  { id: 'archivist', name: 'The Archivist', rating: 2300, color: '#3f4a52', depth: 64, noise: 0, blunder: 0, timeMs: 3000,
    hello: 'Every game is already written somewhere.', win: 'Filed under: decisive.', lose: 'Remarkable. Adding this one to the shelves.',
    bio: 'Has read every book in the building. Thinks as long as it is allowed to.' },
];

export function getBot(id) {
  return BOTS.find((b) => b.id === id) || null;
}
