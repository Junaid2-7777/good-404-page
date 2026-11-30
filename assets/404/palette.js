// 404 — shared palette. Every pixel on screen should come from this list.
// Warm amber light against cool indigo shadow; verdigris walls, umber wood,
// teal phosphor on the radio gear, red only for the listener / danger / breaker,
// bone-white for lettering.
// The four hackathon "Haunted" tokens are included: cabinet, bone, ink, phosphor.

export const C = {
  // darks
  void: '#06050a',
  cabinet: '#12090c',
  ink: '#0d0a10',
  ink2: '#171119',
  soot: '#211820',

  // umber / wood / plaster
  umber0: '#2a2019',
  umber1: '#3a2d22',
  umber2: '#4f3d2c',
  umber3: '#6a5238',
  umber4: '#87693f',
  tan: '#a88a5c',
  sand: '#c9ad7b',
  paper: '#e2d2b2',
  bone: '#f1e6d6',

  // verdigris walls / map floors (named olive for history)
  olive0: '#152019',
  olive1: '#1f3026',
  olive2: '#2d4431',
  olive3: '#405e3d',
  olive4: '#5a7b4b',
  olive5: '#7f9b5d',

  // amber: lamps, visitor marker, meter
  amber0: '#5a2f0c',
  amber1: '#9a5212',
  amber2: '#d4801c',
  amber3: '#f5a524',
  amber4: '#ffc75e',
  amber5: '#ffe9b0',

  // red: the listener, breaker, recording ink
  red0: '#2a0709',
  red1: '#5e0d14',
  red2: '#a3141f',
  red3: '#e0303a',
  red4: '#ff5c61',

  // tuning phosphor (use sparingly)
  green: '#9dff7a',
  green0: '#2f5a2c',

  // teal phosphor: radio screens, tuning dials
  teal0: '#0f3b3f',
  teal1: '#1b6b6b',
  teal2: '#2fa79a',
  teal3: '#6fe0c8',

  // violet: night sky, the coldest shadows
  violet0: '#1a1230',
  violet1: '#2e1f4f',
  violet2: '#4b3478',

  // visitor: yellow work jacket, brown trousers, boots
  jacket0: '#5e400e',
  jacket1: '#a6751a',
  jacket2: '#e0aa2e',
  jacket3: '#f7d36a',
  cloth0: '#2e2219',
  cloth1: '#4d3a28',
  cloth2: '#6f5539',
  cloth3: '#93754f',

  // skin (visitor)
  skin0: '#5a3427',
  skin1: '#9c6248',
  skin2: '#d29a74',
  skin3: '#f0c49c',

  // pale skin (the listener)
  pale0: '#2b2a24',
  pale1: '#4c4a3f',
  pale2: '#77745f',
  pale3: '#a29d82',
  pale4: '#c9c3a6',
};

/** Ordered list (for quantising / validation). */
export const PALETTE = Object.values(C);

/** Named ramps, darkest → lightest. Handy for shading. */
export const RAMPS = {
  umber: [C.ink, C.soot, C.umber0, C.umber1, C.umber2, C.umber3, C.umber4, C.tan, C.sand, C.paper, C.bone],
  olive: [C.ink, C.olive0, C.olive1, C.olive2, C.olive3, C.olive4, C.olive5],
  teal: [C.teal0, C.teal1, C.teal2, C.teal3],
  violet: [C.ink, C.violet0, C.violet1, C.violet2],
  amber: [C.amber0, C.amber1, C.amber2, C.amber3, C.amber4, C.amber5],
  red: [C.red0, C.red1, C.red2, C.red3, C.red4],
  jacket: [C.jacket0, C.jacket1, C.jacket2, C.jacket3],
  cloth: [C.ink2, C.cloth0, C.cloth1, C.cloth2, C.cloth3],
  skin: [C.skin0, C.skin1, C.skin2, C.skin3],
  pale: [C.pale0, C.pale1, C.pale2, C.pale3, C.pale4],
};
