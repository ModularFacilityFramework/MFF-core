// The puck kinds coreApi.ui.PuckDiagram draws: the numbers of each, measured from photographs of the real pucks (each in its own
// photo's pixel frame; the drawing is scaled to fit). To change a position or a number, change it here, nowhere else.
// Colours are the theme's --item-* variables (styles/theme.css).

const w = (n, x, y) => ({ n, x, y });
const deg = (d) => (d * Math.PI) / 180;

// MiTeGen Gen 2.0 cryo-EM puck (M-CEMG2-1): violet anodised, 12 wells, a clear rotating lid with a slot
const MITEGEN = {
    label: 'MiTeGen Gen 2.0 cryo-EM puck (M-CEMG2-1)',
    family: 'wells',
    cx: 390, cy: 385, R: 275,
    body: ['var(--item-puck-violet-a)', 'var(--item-puck-violet-b)'],
    bite: { x: 0, y: -275, r: 23 },                          // round bite at the top centre of the rim
    wellR: 57,                                               // 58 in the photo; one less so wells 5 and 11 do not touch
    wellFill: 'var(--item-puck-violet-well)',
    floorFill: 'var(--item-puck-violet-floor)',
    lobes: { r: 8, angle: 0.9 },                             // two tweezer lobes at +-0.9 rad from the way out of the puck
    wells: [
        w(1, 450, 188), w(2, 566, 280), w(3, 592, 412), w(4, 466, 555), w(5, 333, 555), w(6, 196, 437), w(7, 206, 315), w(8, 306, 190),
        w(9, 448, 307), w(10, 466, 437), w(11, 326, 440), w(12, 330, 310)
    ],
    // printed in white on the lid
    numbers: [
        { n: 1, x: 390, y: 157 }, { n: 2, x: 572, y: 212 }, { n: 3, x: 560, y: 478 }, { n: 4, x: 426, y: 622 }, { n: 5, x: 376, y: 636 }, { n: 6, x: 223, y: 500 },
        { n: 7, x: 192, y: 240 }, { n: 8, x: 233, y: 184 }, { n: 9, x: 524, y: 222 }, { n: 10, x: 405, y: 488 }, { n: 11, x: 372, y: 500 }, { n: 12, x: 262, y: 366 }
    ],
    numberSize: 22, rotateNumbers: false,
    smallHoles: [{ x: 232, y: 210, r: 7 }, { x: 540, y: 195, r: 7 }],
    bigHole: { x: 390, y: 233, r: 16 },
    screw: { x: 520, y: 362, r: 12, window: 22 },            // under a round window of the lid
    pin: { x: 390, y: 378, r: 14 },                          // slotted centre pin
    lid: { slotLeft: 320, slotRight: 460, slotTopCentreY: 395 },  // the slot runs from the bottom edge up to the pin
    // the side view (PuckSide.js), in the same units as the top view above, so both are drawn at one scale (diameter 2R = 550).
    // Worked out from the user's oblique photo of 23/12/2026: the top face is an ellipse of minor / major 0.77 (camera 50 degrees
    // above the horizontal); the wall (170 px) and the lid band (45 px) corrected by cos 50 give a body of 0.285 and a lid of 0.075
    // of the diameter: the puck is 0.36 of its diameter high. The round barcode label is 0.2 of the diameter across.
    side: { lidH: 41, bodyH: 157, labelR: 55, labelY: 0.56 }
};

// Molecular Dimensions cryo-EM puck: red, 11 wells, no lid, numbers engraved reading outward from the centre
const MOLDIM = {
    label: 'Molecular Dimensions cryo-EM puck',
    family: 'wells',
    cx: 597, cy: 575, R: 305,
    body: ['var(--item-puck-red-a)', 'var(--item-puck-red-b)'],
    bite: { x: 523 - 597, y: 290 - 575, r: 30 },             // on the upper-left rim
    wellR: 65,
    wellFill: 'color-mix(in srgb, var(--item-puck-red-b) 45%, black)',
    floorFill: 'color-mix(in srgb, var(--item-puck-red-b) 62%, black)',
    lobes: null,
    wells: [
        w(1, 657, 365), w(2, 792, 465), w(3, 817, 598), w(4, 727, 762), w(5, 572, 800), w(6, 432, 725), w(7, 378, 578), w(8, 437, 412),
        w(9, 655, 512), w(10, 617, 672), w(11, 515, 548)
    ],
    numbers: [
        { n: 1, x: 595, y: 297 }, { n: 2, x: 790, y: 378 }, { n: 3, x: 878, y: 565 }, { n: 4, x: 842, y: 750 }, { n: 5, x: 640, y: 852 }, { n: 6, x: 437, y: 812 },
        { n: 7, x: 325, y: 640 }, { n: 8, x: 352, y: 440 }, { n: 9, x: 602, y: 440 }, { n: 10, x: 708, y: 655 }, { n: 11, x: 512, y: 632 }
    ],
    numberSize: 28, rotateNumbers: true,
    throughHole: { x: 553, y: 425, r: 22 },
    darkHoles: [{ x: 528, y: 715, r: 20 }, { x: 472, y: 838, r: 20 }],
    hexScrew: { x: 592, y: 590, r: 24 }
};

// The Unipuck (MX): dark anodised, 16 sockets for pins, a key notch at the top.
// Where each socket is: ring ('inner' radius 0.33 R, 'outer' radius 0.70 R) and angle from the top, clockwise positive, in degrees.
// Read from a small photo: the user still has to check the numbering, so this is the one table to change.
export const UNIPUCK_SOCKETS = {
    1: { ring: 'inner', angle: -36 }, 2: { ring: 'inner', angle: -108 }, 3: { ring: 'inner', angle: 180 }, 4: { ring: 'inner', angle: 108 }, 5: { ring: 'inner', angle: 36 },
    6: { ring: 'outer', angle: -16.4 }, 7: { ring: 'outer', angle: -49.1 }, 8: { ring: 'outer', angle: -81.8 }, 9: { ring: 'outer', angle: -114.5 },
    10: { ring: 'outer', angle: -147.3 }, 11: { ring: 'outer', angle: -180 }, 12: { ring: 'outer', angle: -212.7 }, 13: { ring: 'outer', angle: -245.4 },
    14: { ring: 'outer', angle: -278.2 }, 15: { ring: 'outer', angle: -310.9 }, 16: { ring: 'outer', angle: 16.4 }
};
const UNI_R = 300;
const UNI_C = 320;
const uniAt = (ring, angle, radius = ring === 'inner' ? 0.33 : 0.7) => ({ x: UNI_C + UNI_R * radius * Math.sin(deg(angle)), y: UNI_C - UNI_R * radius * Math.cos(deg(angle)) });
const UNIPUCK = {
    label: 'Unipuck (MX)',
    family: 'pins',
    cx: UNI_C, cy: UNI_C, R: UNI_R,
    body: ['var(--item-unipuck-a)', 'var(--item-unipuck-b)'],
    bite: { x: 0, y: -UNI_R, r: 22 },
    socketR: 32, holeR: 22,
    // the socket's centre and the place of its engraved number (just outside it, further from the centre)
    wells: Object.entries(UNIPUCK_SOCKETS).map(([n, s]) => ({ n: Number(n), ...uniAt(s.ring, s.angle) })),
    numbers: Object.entries(UNIPUCK_SOCKETS).map(([n, s]) => ({ n: Number(n), ...uniAt(s.ring, s.angle, (s.ring === 'inner' ? 0.33 : 0.7) + (s.ring === 'inner' ? 0.155 : 0.155)) })),
    numberSize: 22, rotateNumbers: false
};

export const PUCK_KINDS = { 'mitegen-gen2-cryoem': MITEGEN, 'moldim-cryoem': MOLDIM, unipuck: UNIPUCK };
