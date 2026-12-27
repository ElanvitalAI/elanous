// PAGE-KIT — more places that are asked for often: a flower shop, a workshop, a classroom, a place to stay (a room, a cabin).
// A model can draw these itself, but it took Terra 20 seconds more a page. Same pen and same rules as scenes.ts.
import { A, B, CREAM, F, G, H, S, W, circle, line, mix, n, one, oval, path, rect, type Dice } from './draw.js';
import { LEAF, LEAF_DARK, WOOD, WOOD_DARK, lamp, plant, room, shadow, windowAt } from './scenes.js';

const PINK = '#e58f86', BUTTER = '#f0c869', LILAC = '#a68fc0', CLAY = '#c67a55';

/** One flower head: a daisy, a tulip, a ball of small petals or a sprig. */
function bloom(kind: string, x: number, y: number, r: number, color: string): string {
  if (kind === 'daisy') {
    let out = '';
    for (let i = 0; i < 8; i += 1) out += oval(x, y - r * 0.62, r * 0.27, r * 0.46, color, ` transform="rotate(${i * 45} ${n(x)} ${n(y)})"`);
    return out + circle(x, y, r * 0.3, color === BUTTER ? WOOD_DARK : BUTTER);
  }
  if (kind === 'tulip') return path(`M${n(x - r * 0.62)} ${n(y - r * 0.7)} L${n(x - r * 0.28)} ${n(y - r * 0.2)} L${n(x)} ${n(y - r)} L${n(x + r * 0.28)} ${n(y - r * 0.2)} L${n(x + r * 0.62)} ${n(y - r * 0.7)} C${n(x + r * 0.9)} ${n(y + r * 0.7)} ${n(x + r * 0.3)} ${n(y + r * 0.9)} ${n(x)} ${n(y + r * 0.9)} C${n(x - r * 0.3)} ${n(y + r * 0.9)} ${n(x - r * 0.9)} ${n(y + r * 0.7)} ${n(x - r * 0.62)} ${n(y - r * 0.7)}Z`, color);
  if (kind === 'ball') {
    let out = circle(x, y, r * 0.86, color);
    for (let i = 0; i < 6; i += 1) out += circle(x + Math.cos(i * 1.047) * r * 0.5, y + Math.sin(i * 1.047) * r * 0.5, r * 0.34, mix(color, i % 2 ? 80 : 88, i % 2 ? CREAM : F));
    return out + circle(x, y, r * 0.3, mix(color, 74, CREAM));
  }
  let out = '';
  for (let i = 0; i < 5; i += 1) out += oval(x + (i % 2 ? 1 : -1) * r * 0.42, y + (i - 2) * r * 0.42, r * 0.42, r * 0.2, color, ` transform="rotate(${i % 2 ? -32 : 32} ${n(x)} ${n(y)})"`);
  return out;
}

/** A bucket full of one kind of flower. `y`: where it stands. */
function bunch(d: Dice, x: number, y: number, size: number, color: string, kind: string): string {
  const pot = one(d, [S, CREAM, mix('#9fb3b5', 70, G), mix(A, 70, F)]), top = y - size * 0.5, count = kind === 'ball' ? 5 : 7;
  let out = shadow(x, y, size * 0.4);
  for (let i = 0; i < count; i += 1) {
    const t = (i / (count - 1)) * 2 - 1, hx = x + t * size * 0.46, hy = top - size * (0.62 - Math.abs(t) * 0.26) - (i % 2) * size * 0.14 + d(-6, 6);
    const mx = (x + hx) / 2, my = (top + hy) / 2;
    out += line(`M${n(x + t * size * 0.16)} ${n(top + 8)} Q${n(x + t * size * 0.2)} ${n(my)} ${n(hx)} ${n(hy)}`, LEAF_DARK, size * 0.022);
    out += oval(mx + t * 8, my, size * 0.11, size * 0.04, i % 2 ? LEAF : LEAF_DARK, ` transform="rotate(${n(t * 40 - 50)} ${n(mx)} ${n(my)})"`);
    out += bloom(kind, hx, hy, size * (kind === 'ball' ? 0.17 : 0.14), kind === 'sprig' ? LEAF : i % 3 === 1 ? mix(color, 78, CREAM) : color);
  }
  return out + path(`M${n(x - size * 0.27)} ${n(top)} H${n(x + size * 0.27)} L${n(x + size * 0.2)} ${n(y)} H${n(x - size * 0.2)}Z`, pot)
    + rect(x - size * 0.29, top - size * 0.02, size * 0.58, size * 0.07, mix(pot, 88, F), ` rx="${n(size * 0.02)}"`) + rect(x - size * 0.21, y - size * 0.24, size * 0.42, size * 0.035, mix(pot, 80, F));
}

/** Buckets of flowers on steps, before a window. */
function flower(d: Dice): string {
  const { room: r, out: base } = room(d, [640, 680]);
  const colors = [A, B, PINK, BUTTER, LILAC, CREAM], kinds = ['daisy', 'tulip', 'ball', 'sprig'];
  let c = Math.floor(d(0, 6)), k = Math.floor(d(0, 4));
  const next = (x: number, y: number, size: number): string => { c += 1; k += 1; return bunch(d, x, y, size, colors[c % 6]!, kinds[k % 4]!); };
  let out = base + windowAt(d, 600 + r.side * 300 - 140, 60, 290, 330) + lamp(d, 600 - r.side * d(150, 210), d(90, 140));
  const s = r.side > 0 ? 60 : 850;
  out += rect(s, 300, 290, 16, WOOD_DARK) + next(s + 80, 300, 150) + next(s + 210, 300, 140);
  out += rect(300, 530, 600, 26, WOOD, ' rx="5"') + rect(316, 556, 568, 130, WOOD_DARK) + next(390, 532, 230) + next(600, 532, 250) + next(810, 532, 230);
  out += rect(200, 684, 800, 28, WOOD, ' rx="5"') + rect(218, 712, 764, 150, mix(WOOD_DARK, 86, F));
  for (let i = 0; i < 5; i += 1) out += next(286 + i * 157, 690, 178);
  return out + next(r.side > 0 ? 100 : 1100, 868, 280) + plant(d, r.side > 0 ? 1100 : 100, 872, 330);
}

/** A thrown pot with a band of glaze. */
function vase(d: Dice, x: number, y: number, size: number, color: string): string {
  const kind = one(d, ['belly', 'tall', 'bowl']), px = (k: number): string => n(x + size * k), py = (k: number): string => n(y - size * k);
  if (kind === 'bowl') return path(`M${px(-0.4)} ${py(0.42)} H${px(0.4)} C${px(0.36)} ${py(0.1)} ${px(0.18)} ${py(0)} ${px(0)} ${py(0)} C${px(-0.18)} ${py(0)} ${px(-0.36)} ${py(0.1)} ${px(-0.4)} ${py(0.42)}Z`, color) + oval(x, y - size * 0.42, size * 0.4, size * 0.06, mix(color, 74, F));
  const w = kind === 'tall' ? 0.24 : 0.4, h = kind === 'tall' ? 1.05 : 0.8;
  return path(`M${px(-0.13)} ${py(h)} H${px(0.13)} C${px(0.11)} ${py(h * 0.76)} ${px(w)} ${py(h * 0.7)} ${px(w)} ${py(h * 0.42)} C${px(w)} ${py(0.12)} ${px(0.2)} ${py(0)} ${px(0.17)} ${py(0)} H${px(-0.17)} C${px(-0.2)} ${py(0)} ${px(-w)} ${py(0.12)} ${px(-w)} ${py(h * 0.42)} C${px(-w)} ${py(h * 0.7)} ${px(-0.11)} ${py(h * 0.76)} ${px(-0.13)} ${py(h)}Z`, color)
    + oval(x, y - size * h, size * 0.13, size * 0.03, mix(color, 66, F)) + line(`M${px(-w * 0.96)} ${py(h * 0.44)} Q${px(0)} ${py(h * 0.36)} ${px(w * 0.96)} ${py(h * 0.44)}`, mix(color, 70, CREAM), size * 0.045);
}

/** A bench under a wall of tools; pots drying, one on the wheel. */
function workshop(d: Dice): string {
  const { room: r, out: base } = room(d, [680, 720]);
  const board = r.side > 0 ? 80 : 560, clay = [CLAY, '#dcb48c', S, A, B], steel = mix('#9fb3b5', 78, F);
  let out = base + windowAt(d, r.side > 0 ? 790 : 110, 90, 300, 350) + rect(board, 90, 560, 300, mix(WOOD, 58, G), ' rx="10"');
  for (let y = 0; y < 5; y += 1) for (let x = 0; x < 10; x += 1) out += circle(board + 40 + x * 54, 122 + y * 60, 4, WOOD_DARK, ' fill-opacity="0.45"');
  const tools = [
    (x: number) => rect(x - 8, 170, 16, 170, WOOD_DARK, ' rx="6"') + rect(x - 46, 140, 92, 40, steel, ' rx="6"'), // a hammer
    (x: number) => path(`M${x - 28} 136 H${x + 28} L${x + 12} 280 H${x - 12}Z`, steel) + rect(x - 24, 276, 48, 64, A, ' rx="14"'), // a saw
    (x: number) => rect(x - 9, 212, 18, 130, B, ' rx="8"') + rect(x - 15, 186, 30, 32, steel) + path(`M${x - 15} 188 Q${x - 18} 150 ${x} 128 Q${x + 18} 150 ${x + 15} 188Z`, F), // a brush
    (x: number) => line(`M${x - 20} 136 L${x + 14} 268 M${x + 20} 136 L${x - 14} 268`, steel, 13) + circle(x - 24, 300, 24, 'none', ` stroke="${A}" stroke-width="12"`) + circle(x + 24, 300, 24, 'none', ` stroke="${A}" stroke-width="12"`), // scissors
    (x: number) => rect(x - 7, 136, 14, 104, steel) + rect(x - 16, 234, 32, 104, mix(B, 82, F), ' rx="12"'), // a chisel
  ];
  const from = Math.floor(d(0, 5)), top = 600, wheel = 600 + r.side * d(-20, 60);
  for (let i = 0; i < 4; i += 1) out += tools[(from + i) % 5]!(board + 84 + i * 131);
  out += rect(140, top, 920, 40, WOOD, ' rx="8"') + rect(180, top + 40, 40, 240, WOOD_DARK) + rect(980, top + 40, 40, 240, WOOD_DARK) + rect(200, 770, 800, 24, WOOD_DARK);
  out += shadow(wheel, top + 4, 190) + rect(wheel - 34, top - 34, 68, 34, mix(F, 70, G)) + oval(wheel, top - 36, 158, 20, mix(F, 58, G)) + oval(wheel, top - 42, 158, 18, mix('#9fb3b5', 74, G)) + vase(d, wheel, top - 44, 230, CLAY);
  [-340, -230, 250, 350].forEach((dx, i) => { out += vase(d, 600 + dx, top, d(120, 170), clay[(i + from) % 5]!); });
  for (let i = 0; i < 4; i += 1) out += vase(d, 320 + i * 186, 770, d(84, 112), clay[(i * 2 + from + 1) % 5]!);
  return out + plant(d, r.side > 0 ? 1110 : 90, 880, d(270, 330));
}

/** A small desk with an open book and its chair. */
function seat(x: number, y: number, k: number, color: string): string {
  const px = (v: number): string => n(x + v * k), py = (v: number): string => n(y + v * k), legs = mix(F, 60, G);
  return shadow(x, y + 176 * k, 150 * k) + line(`M${px(-120)} ${py(0)} V${py(168)} M${px(120)} ${py(0)} V${py(168)}`, legs, 11 * k) + rect(x - 142 * k, y - 14 * k, 284 * k, 24 * k, WOOD, ' rx="6"')
    + path(`M${px(-54)} ${py(-24)} Q${px(-26)} ${py(-38)} ${px(0)} ${py(-22)} Q${px(26)} ${py(-38)} ${px(54)} ${py(-24)} V${py(-14)} H${px(-54)}Z`, CREAM)
    + rect(x + 82 * k, y - 62 * k, 30 * k, 48 * k, color === A ? B : A, ' rx="4"') + line(`M${px(91)} ${py(-62)} L${px(84)} ${py(-88)} M${px(102)} ${py(-62)} L${px(111)} ${py(-86)}`, F, 5 * k)
    + rect(x - 66 * k, y + 34 * k, 132 * k, 74 * k, color, ` rx="${n(18 * k)}"`) + rect(x - 74 * k, y + 118 * k, 148 * k, 20 * k, mix(color, 82, F), ' rx="8"')
    + line(`M${px(-60)} ${py(138)} L${px(-68)} ${py(186)} M${px(60)} ${py(138)} L${px(68)} ${py(186)}`, legs, 9 * k);
}

/** A board, two desks, a clock, a globe on the books. */
function classroom(d: Dice): string {
  const { room: r, out: base } = room(d, [600, 640]);
  const green = one(d, [LEAF_DARK, mix(F, 82, A), mix(A, 72, F)]), chalk = mix(CREAM, 88, green), x = 600 - r.side * 60, X = (v: number): string => n(x + v);
  let out = base + windowAt(d, r.side > 0 ? 950 : 40, 110, 210, 340);
  out += rect(x - 300, 110, 600, 350, WOOD, ' rx="10"') + rect(x - 280, 130, 560, 310, green) + rect(x - 300, 456, 600, 20, WOOD_DARK, ' rx="4"') + rect(x - 120, 446, 60, 12, CREAM, ' rx="4"') + rect(x - 40, 446, 40, 12, B, ' rx="4"');
  const sketch = one(d, ['shapes', 'graph', 'planet']);
  if (sketch === 'shapes') out += line(`M${X(-200)} 350 L${X(-120)} 200 L${X(-40)} 350Z`, chalk, 8) + circle(x + 60, 280, 66, 'none', ` stroke="${B}" stroke-width="8"`) + line(`M${X(60)} 280 H${X(126)}`, chalk, 6) + line(`M${X(170)} 220 h70 v110 h-70Z`, chalk, 8);
  else if (sketch === 'graph') out += line(`M${X(-200)} 190 V370 H${X(60)}`, chalk, 8) + line(`M${X(-190)} 350 C${X(-110)} 340 ${X(-90)} 220 ${X(40)} 210`, B, 9) + line(`M${X(120)} 210 H${X(230)} M${X(120)} 256 H${X(200)} M${X(120)} 302 H${X(220)}`, chalk, 8);
  else out += circle(x - 40, 284, 70, 'none', ` stroke="${chalk}" stroke-width="8"`) + line(`M${X(-150)} 320 C${X(-120)} 360 ${X(60)} 300 ${X(76)} 248`, B, 9) + circle(x + 150, 210, 18, chalk) + circle(x - 200, 200, 10, chalk) + circle(x + 210, 340, 12, B) + circle(x - 170, 390, 8, chalk);
  const c = r.side > 0 ? 130 : 1070;
  out += circle(c, 190, 66, one(d, [A, WOOD, F])) + circle(c, 190, 54, S) + line(`M${c} 190 v-34 M${c} 190 l24 14`, F, 7);
  out += rect(c - 110, 560, 220, 200, WOOD, ' rx="6"') + rect(c - 96, 576, 192, 80, WOOD_DARK) + rect(c - 96, 668, 192, 80, WOOD_DARK);
  for (const y of [656, 748]) { let at = c - 90; while (at < c + 74) { const w = d(14, 22), h = d(48, 72); out += rect(at, y - h, w, h, one(d, [A, B, S, LEAF, PINK]), ' rx="2"'); at += w + 2; } }
  out += line(`M${c} 560 v-20`, WOOD_DARK, 10) + circle(c, 490, 52, mix('#a9cfe0', 70, S)) + path(`M${c - 34} 470 q20 -26 40 -12 q18 14 0 30 q-24 16 -40 -18Z M${c + 10} 510 q22 -14 34 0 q-12 22 -30 18Z`, LEAF) + rect(c - 34, 546, 68, 14, WOOD_DARK, ' rx="6"');
  const tone = one(d, [A, B, LEAF]);
  return out + seat(430, 640, 0.92, tone) + seat(770, 640, 0.92, mix(tone, 60, S)) + plant(d, r.side > 0 ? 1090 : 110, 860, d(270, 330));
}

/** A made bed under a window, a bedside lamp. */
function bedroom(d: Dice): string {
  const { room: r, out: base } = room(d, [650, 690]);
  const linen = one(d, [S, CREAM]), blanket = one(d, [A, B, LEAF, mix(A, 55, S)]), head = one(d, [WOOD, WOOD_DARK, mix(A, 60, S)]), drape = mix(B, 34, S);
  let out = base + windowAt(d, 410 + r.side * d(0, 40), 50, 380, 400);
  for (const s of [-1, 1]) { // the curtains
    const X = (v: number): string => n(600 + s * v);
    out += path(`M${X(330)} 30 H${X(210)} C${X(190)} 220 ${X(250)} 330 ${X(280)} 470 H${X(330)}Z`, drape) + line(`M${X(300)} 40 V460 M${X(262)} 40 C${X(250)} 220 ${X(290)} 330 ${X(294)} 460`, mix(F, 12, drape), 5);
  }
  out += rect(240, 18, 720, 14, WOOD_DARK, ' rx="7"') + oval(600, 850, 520, 44, mix(B, 42, G));
  out += rect(300, 440, 600, 260, head, ` rx="${one(d, [20, 90])}"`) + rect(330, 466, 540, 120, mix(head, 86, CREAM), ' rx="26"');
  for (const x of [472, 728]) out += rect(x - 112, 520, 224, 110, linen, ' rx="34"') + line(`M${x - 70} 604 Q${x} 620 ${x + 70} 604`, mix(F, 14, linen), 5);
  out += rect(530, 560, 140, 84, one(d, [A, B, PINK]), ' rx="24"') + path('M286 630 Q600 596 914 630 V800 H286Z', linen) + path('M280 690 Q600 650 920 690 V836 Q600 862 280 836Z', blanket) + path('M280 690 Q600 650 920 690 V716 Q600 676 280 716Z', mix(blanket, 72, CREAM));
  for (let i = 0; i < 6; i += 1) out += line(`M${330 + i * 108} ${i === 0 || i === 5 ? 706 : 690} l${i * 5 - 12} 118`, mix(blanket, 86, F), 4, ' stroke-opacity="0.6"');
  const t = 600 + r.side * 430, frame = 525 - r.side * 450;
  out += rect(300, 832, 26, 40, WOOD_DARK) + rect(874, 832, 26, 40, WOOD_DARK) + shadow(t, 846, 96) + rect(t - 78, 676, 156, 20, WOOD, ' rx="6"') + rect(t - 68, 696, 136, 70, WOOD_DARK) + circle(t, 731, 7, CREAM) + line(`M${t - 58} 766 V842 M${t + 58} 766 V842`, WOOD_DARK, 13);
  out += path(`M${t - 58} 610 L${t - 34} 530 H${t + 34} L${t + 58} 610Z`, one(d, [CREAM, B])) + rect(t - 5, 610, 10, 44, F) + oval(t, 664, 32, 13, F) + circle(t, 600, 130, CREAM, ' fill-opacity="0.18"');
  return out + plant(d, 600 - r.side * 470, 860, d(320, 390)) + (d(0, 1) > 0.5 ? rect(frame, 170, 150, 190, WOOD) + rect(frame + 12, 182, 126, 166, CREAM) + circle(frame + 75, 250, 34, one(d, [A, B, PINK])) + path(`M${frame + 12} 320 Q${frame + 75} 270 ${frame + 138} 316 V348 H${frame + 12}Z`, LEAF) : '');
}

function pine(x: number, y: number, size: number, color: string): string {
  let out = rect(x - size * 0.04, y - size * 0.16, size * 0.08, size * 0.18, WOOD_DARK);
  for (let i = 0; i < 3; i += 1) { const wide = size * (0.17 + i * 0.075); out += path(`M${n(x)} ${n(y - size * (1 - i * 0.18))} L${n(x + wide)} ${n(y - size * (0.62 - i * 0.24))} H${n(x - wide)}Z`, color); }
  return out;
}

/** A small house in the trees, its windows lit. */
function cabin(d: Dice): string {
  const evening = d(0, 1) > 0.5, sky = evening ? mix(B, 52, G) : mix('#a9cfe0', 48, G), side = d(0, 1) > 0.5 ? 1 : -1, x = 600 + side * d(0, 40), X = (v: number): string => n(x + v);
  const wall = one(d, [WOOD, CREAM, mix(A, 62, S)]), roof = one(d, [A, F, WOOD_DARK]), glow = mix(BUTTER, 72, CREAM);
  let out = rect(0, 0, W, H, sky) + circle(600 - side * d(240, 360), d(130, 200), evening ? 74 : 56, CREAM, ' fill-opacity="0.92"');
  out += path(`M0 430 L190 ${n(d(230, 290))} L370 400 L590 ${n(d(170, 230))} L800 390 L990 ${n(d(240, 300))} L1200 420 V${H} H0Z`, mix(LEAF, 38, sky)) + path(`M0 540 Q240 ${n(d(400, 460))} 520 520 T${W} 480 V${H} H0Z`, mix(LEAF, 66, sky));
  for (let i = 0; i < 9; i += 1) out += pine(40 + i * 140 + d(-24, 24), 640, d(200, 300), i % 2 ? mix(LEAF_DARK, 82, sky) : mix(LEAF, 84, sky));
  out += path(`M0 640 Q600 590 ${W} 640 V${H} H0Z`, mix(LEAF, 74, G));
  if (d(0, 1) > 0.45) { // roof down to the ground
    out += path(`M${X(0)} 210 L${X(290)} 720 H${X(-290)}Z`, roof) + path(`M${X(0)} 286 L${X(232)} 720 H${X(-232)}Z`, wall) + path(`M${X(0)} 350 L${X(104)} 540 H${X(-104)}Z`, glow) + line(`M${X(0)} 350 V540 M${X(-62)} 462 H${X(62)}`, WOOD_DARK, 9);
    out += rect(x - 46, 568, 92, 152, WOOD_DARK, ' rx="6"') + rect(x - 32, 584, 64, 74, glow, ' rx="4"') + rect(x - 142, 590, 76, 82, glow, ' rx="4"') + rect(x + 66, 590, 76, 82, glow, ' rx="4"') + line(`M${X(-104)} 590 v82 M${X(104)} 590 v82`, WOOD_DARK, 7);
  } else {
    out += rect(x + side * 150 - 30, 250, 60, 130, mix(roof, 70, F)) + rect(x - 260, 430, 520, 290, wall);
    for (let y = 462; y < 716; y += 34) out += rect(x - 260, y, 520, 4, F, ' fill-opacity="0.1"');
    out += path(`M${X(-316)} 446 L${X(0)} 262 L${X(316)} 446 L${X(296)} 474 L${X(0)} 304 L${X(-296)} 474Z`, roof) + path(`M${X(-262)} 456 L${X(0)} 304 L${X(262)} 456Z`, wall) + circle(x, 390, 34, glow) + line(`M${X(0)} 356 v68 M${X(-34)} 390 h68`, WOOD_DARK, 7);
    for (const s of [-162, 162]) out += rect(x + s - 58, 510, 116, 116, WOOD_DARK, ' rx="5"') + rect(x + s - 48, 520, 96, 96, glow) + line(`M${X(s)} 520 v96 M${X(s - 48)} 568 h96`, WOOD_DARK, 7);
    out += rect(x - 54, 530, 108, 190, mix(roof, 88, G), ' rx="6"') + rect(x - 36, 550, 72, 70, glow, ' rx="4"') + circle(x + 36, 646, 6, B);
  }
  out += path(`M${X(-60)} 760 H${X(60)} C${X(90)} 820 ${X(40 - side * 90)} 850 ${X(130 - side * 120)} ${H} H${X(-150 - side * 120)} C${X(-70 - side * 90)} 850 ${X(-30)} 820 ${X(-60)} 760Z`, mix(B, 34, CREAM), ' fill-opacity="0.85"') + rect(x - 330, 718, 660, 22, WOOD, ' rx="4"') + rect(x - 310, 740, 620, 26, WOOD_DARK);
  return out + pine(d(70, 130), 850, d(400, 470), LEAF_DARK) + pine(d(1070, 1130), 860, d(380, 450), LEAF_DARK) + pine(side > 0 ? 230 : 970, 876, d(230, 280), LEAF);
}

export const PLACES = { flower, workshop, classroom, bedroom, cabin } as const;
