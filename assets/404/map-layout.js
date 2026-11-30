// 404 — station map layout data.
// The evacuation plan is authored on a 4-px cell grid. Each digit is 48×68
// cells (walls included). Floors are rectangles of cells; walls are NOT
// authored — the renderer grows them automatically around every floor region,
// so two rooms one cell apart get a shared wall, and a corridor that crosses
// another (same region) stays open. Diagonal clips (in pixels) cut the slanted
// stroke of the 4s and the chamfers of the 0 as clean 45° pixel staircases.
//
// Units: rects are [x0, y0, x1, y1) in CELLS, local to the digit.
// Doors: [axis, cellX, cellY, swing, hinge] — a 3-cell gap in a wall.
//   axis 'h' = gap in a horizontal wall at row cellY, columns cellX..cellX+2.
//   axis 'v' = gap in a vertical wall at column cellX, rows cellY..cellY+2.
//   swing = side the leaf opens into ('up'|'down'|'left'|'right');
//   hinge = 'a' (left/top jamb) or 'b' (right/bottom jamb).
// Clips: { fz, wz, a, b, c } in local PIXELS. Inside zone fz a floor pixel
//   must satisfy a*x + b*y >= c; inside zone wz a wall pixel must satisfy
//   a*x + b*y >= c - 6 (so diagonal walls are as heavy as straight ones).
// Everything else (props, lamps, wiring) is in local pixels too.

export const CELL = 4;
export const MAP_W = 640;
export const MAP_H = 300;
export const DIAG_WALL = 6;

/* ------------------------------------------------------------------ */
/* the "4" template                                                    */
/* ------------------------------------------------------------------ */

function four(variant) {
  const right = variant === 'right';
  const rooms = {
    T1: [12, 9, 26, 22],               // stairwell under the slant
    T2a: right ? [1, 23, 16, 33] : [1, 23, 20, 33],
    T2b: right ? [17, 23, 26, 33] : [21, 23, 26, 33],
    R1: [32, 1, 47, 15],
    R2: [32, 16, 47, 33],
    B1: [1, 39, 18, 50],
    B2: [19, 39, 26, 50],
    B3: right ? [32, 39, 47, 50] : [32, 39, 40, 50],   // right 4: the listener's room
    S1: [32, 51, 40, 59],
    S2: [32, 60, 40, 67],
  };
  if (!right) rooms.B4 = [41, 39, 47, 50];

  const doors = [
    ['v', 26, 12, 'left', 'a'],                     // T1 → V
    ['h', 8, 33, 'up', 'a'],                        // T2a → H
    right ? ['h', 21, 33, 'up', 'a'] : ['h', 22, 33, 'up', 'b'], // T2b → H (junction: home)
    right ? ['v', 16, 27, 'right', 'a'] : ['v', 20, 24, 'right', 'b'],
    ['v', 31, 6, 'right', 'a'],                     // R1 → V
    ['h', 34, 33, 'up', 'b'],                       // R2 → H (junction: alt)
    ['h', 10, 38, 'down', 'a'],                     // B1
    ['v', 26, 43, 'left', 'b'],                     // B2 → V
    ['h', 35, 38, 'down', 'b'],                     // B3
    ['v', 31, 56, 'right', 'b'],                    // S1
    ['v', 31, 62, 'right', 'b'],                    // S2
  ];
  if (!right) doors.push(['v', 40, 44, 'right', 'a']); // B4 ↔ B3

  // props: [spriteName, x, y] local px (top-left), kept clear of door swings.
  const props = right ? [
    ['dish', 154, 12], ['crate', 133, 46], ['boxSmall', 144, 50],
    ['instrument', 168, 70], ['shelf', 134, 72],
    ['stairsS', 84, 62],
    ['boxSmall', 45, 125], ['crate', 53, 121],
    ['cabinet', 92, 96],
    ['desk', 12, 163], ['chair', 36, 172], ['cabinet', 54, 159],
    ['cabinetTall', 130, 160], ['shelf', 156, 160], ['cabinetTall', 172, 160],
    ['reelDeck', 133, 204],
    ['stairsS', 141, 241],
    ['boxSmall', 80, 162],
  ] : [
    ['reelDeck', 140, 16], ['cabinet', 174, 18], ['boxSmall', 131, 46],
    ['instrument', 140, 70], ['shelf', 166, 74],
    ['stairsS', 84, 62],
    ['window', 46, 99],
    ['poster', 12, 160], ['desk', 30, 170],
    ['cabinet', 79, 159], ['boxSmall', 92, 186],
    ['box', 132, 176], ['boxSmall', 133, 169], ['crate', 146, 186],
    ['cabinet', 170, 159],
    ['crate', 134, 206], ['boxSmall', 146, 208],
    ['shelf', 144, 244],
  ];

  return {
    kind: 'four',
    corridors: [[1, 34, 47, 38], [27, 1, 31, 67]],
    rooms,
    doors,
    clips: [{ fz: [0, 0, 104, 136], a: 1, b: 1, c: 140 }],
    lamps: [[24, 144, 'h'], [68, 144, 'h'], [164, 144, 'h'], [116, 28, 'v'], [116, 228, 'v']],
    props,
    // wiring for the breaker (local px polylines; shared vertices join)
    wires: [
      [[4, 148], [24, 148], [40, 148], [40, 150], [84, 150], [84, 148], [111, 148], [150, 148], [188, 148]],
      [[111, 148], [111, 96], [111, 60], [111, 40], [111, 6]],
      [[111, 148], [111, 200], [113, 200], [113, 230], [113, 252], [113, 262]],
      [[40, 148], [40, 118], [26, 118]],
      [[84, 150], [84, 120], [96, 120]],
      [[111, 96], [140, 96], [140, 80]],
      [[111, 40], [146, 40], [146, 30]],
      [[111, 60], [82, 60], [82, 72]],
      [[150, 148], [150, 178], [166, 178]],
      [[24, 148], [24, 180]],
      [[111, 200], [92, 200], [92, 182]],
      [[113, 230], [142, 230]],
      [[113, 252], [142, 252]],
    ],
  };
}

/* ------------------------------------------------------------------ */
/* the "0"                                                             */
/* ------------------------------------------------------------------ */

function zero() {
  return {
    kind: 'zero',
    corridors: [
      [12, 14, 36, 18], [12, 50, 36, 54], [12, 14, 16, 54], [32, 14, 36, 54],
      // inner-corner fills (clipped to triangles → chamfered void)
      [16, 18, 18, 20], [30, 18, 32, 20], [16, 48, 18, 50], [30, 48, 32, 50],
    ],
    rooms: {
      TL: [1, 1, 15, 13], TM: [16, 1, 32, 13], TR: [33, 1, 47, 13],
      L1: [1, 14, 11, 26], L2: [1, 27, 11, 40], L3: [1, 41, 11, 54],
      R1: [37, 14, 47, 26], R2: [37, 27, 47, 40], R3: [37, 41, 47, 54],
      BL: [1, 55, 15, 67], BM: [16, 55, 32, 67], BR: [33, 55, 47, 67],
    },
    doors: [
      ['h', 12, 13, 'up', 'a'], ['h', 27, 13, 'up', 'b'], ['h', 33, 13, 'up', 'b'],
      ['v', 11, 19, 'left', 'a'], ['v', 11, 32, 'left', 'b'], ['v', 11, 46, 'left', 'a'],
      ['v', 36, 22, 'right', 'a'], ['v', 36, 35, 'right', 'b'], ['v', 36, 49, 'right', 'a'],
      ['h', 12, 54, 'down', 'a'], ['h', 18, 54, 'down', 'b'], ['h', 33, 54, 'down', 'b'],
    ],
    clips: [
      // outer octagon
      { fz: [0, 0, 44, 44], a: 1, b: 1, c: 36 },
      { fz: [148, 0, 192, 44], a: -1, b: 1, c: -155 },
      { fz: [0, 224, 44, 272], a: 1, b: -1, c: -235 },
      { fz: [148, 224, 192, 272], a: -1, b: -1, c: -426 },
      // inner void chamfers
      { fz: [64, 72, 72, 80], wz: [68, 76, 100, 108], a: -1, b: -1, c: -143 },
      { fz: [120, 72, 128, 80], wz: [92, 76, 124, 108], a: 1, b: -1, c: 48 },
      { fz: [64, 192, 72, 200], wz: [68, 164, 100, 196], a: -1, b: 1, c: 128 },
      { fz: [120, 192, 128, 200], wz: [92, 164, 124, 196], a: 1, b: 1, c: 319 },
    ],
    lamps: [[96, 64, 'h'], [96, 208, 'h'], [56, 136, 'v'], [136, 136, 'v']],
    props: [
      ['console', 80, 12], ['rack', 66, 10], ['cabinet', 115, 15],
      ['boxSmall', 28, 32], ['box', 36, 38], ['crate', 22, 42],
      ['cabinetTall', 158, 14], ['cabinet', 168, 25], ['boxSmall', 150, 42],
      ['box', 10, 92], ['boxSmall', 22, 95], ['crate', 30, 88],
      ['shelf', 10, 112], ['cabinet', 26, 112],
      ['desk', 9, 177], ['deskLamp', 25, 177], ['chair', 14, 194],
      ['instrument', 152, 60], ['cabinet', 168, 64],
      ['rack', 152, 112], ['rack', 164, 112], ['boxSmall', 177, 145],
      ['cabinetTall', 152, 168], ['shelf', 166, 170],
      ['monitor', 84, 226], ['rack', 112, 224], ['cabinet', 66, 234], ['boxSmall', 113, 250],
      ['crate', 22, 222], ['box', 34, 225], ['boxSmall', 34, 245],
      ['shelf', 150, 224], ['crate', 166, 230],
    ],
    wires: [
      [[4, 148], [24, 148], [53, 148]],
      [[53, 61], [70, 61], [96, 61], [124, 61], [139, 61]],
      [[139, 61], [139, 85], [139, 148], [139, 190], [139, 211]],
      [[139, 211], [124, 211], [96, 211], [70, 211], [53, 211]],
      [[53, 211], [53, 190], [53, 148], [53, 90], [53, 61]],
      [[139, 148], [166, 148], [188, 148]],
      [[96, 61], [96, 30]], [[96, 211], [96, 240]],
      [[53, 90], [24, 90]], [[53, 190], [24, 190]],
      [[139, 85], [166, 85]], [[139, 190], [166, 190]],
      [[70, 61], [70, 40], [36, 40]], [[124, 61], [124, 40], [160, 40]],
      [[70, 211], [70, 232], [36, 232]], [[124, 211], [124, 232], [160, 232]],
    ],
  };
}

/* ------------------------------------------------------------------ */
/* assembly                                                            */
/* ------------------------------------------------------------------ */

/** Digit origins in pixels (top-left of the 48×68-cell box). */
export const DIGITS = [
  { id: 'four-left', ox: 12, oy: 12, ...four('left') },
  { id: 'zero', ox: 224, oy: 12, ...zero() },
  { id: 'four-right', ox: 436, oy: 12, ...four('right') },
];

/** Wires that hop the void between digits (global px). */
export const LINKS = [
  [[200, 160], [228, 160]],
  [[412, 160], [440, 160]],
];

/** The breaker sits at the dead end of the left 4's crossbar corridor. */
export const BREAKER = { digit: 0, x: 6, y: 138, wire: [16, 160] };

/** The visitor's junction in the right-hand 4 (local px of DIGITS[2]). */
export const JUNCTION = {
  digit: 2,
  marker: [116, 144],
  // door gaps on the corridor's north wall (local px): x0, y0 of the 12×4 gap
  doors: {
    home: { gap: [84, 132], room: 'T2b' },
    alt: { gap: [136, 132], room: 'R2' },
  },
  hatch: [109, 160],            // secret trapdoor in the corridor floor (top-left)
  listenerRoom: 'B3',
};
