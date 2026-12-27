// PAGE-KIT — small places drawn for the first screen: a chair before a mirror, a cup at a window, a street of shops. Patterns alone made
// a neighborhood shop cold next to what a good model drew by itself. The seed moves the window, the plant, the lamp and the colors, so two
// shops do not get one picture. What matters stands in the middle, because a narrow frame cuts the sides and a low one the top.
import { A, B, CREAM, F, G, H, S, W, circle, line, mix, n, one, oval, path, rect, type Dice } from './draw.js';

export const WOOD = '#b78a62', WOOD_DARK = '#8f6644', LEAF = '#5d8064', LEAF_DARK = '#456650', POT = '#c67a55';

interface Room { readonly wall: string; readonly floor: string; readonly line: number; readonly side: 1 | -1 }

/** Wall, floor and light. `side`: where the window is; the plant stands on the other one. */
export function room(d: Dice, floorAt: readonly [number, number]): { room: Room; out: string } {
  const wall = one(d, [mix(A, 13, G), mix(B, 26, G), mix(A, 24, G), mix(LEAF, 20, G)]);
  const floor = one(d, [mix(WOOD, 62, G), mix(B, 48, G), mix(A, 38, G)]);
  const line = d(...floorAt), side = d(0, 1) > 0.5 ? 1 : -1;
  const out = rect(0, 0, W, H, wall) + rect(0, line, W, H - line, floor) + rect(0, line - 12, W, 12, mix(F, 9, wall));
  return { room: { wall, floor, line, side }, out };
}

/** A window with something outside: arched, square or round. */
export function windowAt(d: Dice, x: number, y: number, w: number, h: number): string {
  const kind = one(d, ['arch', 'arch', 'square', 'round']), frame = one(d, [CREAM, WOOD, S]), sky = mix('#a9cfe0', 45, G), hill = mix(LEAF, 55, G);
  const id = `win${Math.floor(d(0, 1e9))}x${Math.round(x)}w${Math.round(w)}`; // two scenes of one page never share it
  const shape = (g: number): string => kind === 'arch' ? `M${n(x + g)} ${n(y + h - g)} V${n(y + w / 2)} A${n(w / 2 - g)} ${n(w / 2 - g)} 0 0 1 ${n(x + w - g)} ${n(y + w / 2)} V${n(y + h - g)}Z`
    : kind === 'square' ? `M${n(x + g)} ${n(y + g)} H${n(x + w - g)} V${n(y + h - g)} H${n(x + g)}Z`
      : `M${n(x + g)} ${n(y + h / 2)} A${n(w / 2 - g)} ${n(w / 2 - g)} 0 0 1 ${n(x + w - g)} ${n(y + h / 2)} A${n(w / 2 - g)} ${n(w / 2 - g)} 0 0 1 ${n(x + g)} ${n(y + h / 2)}Z`;
  const view = rect(x, y, w, h, sky) + circle(x + w * d(0.25, 0.75), y + h * 0.36, w * 0.11, CREAM) + path(`M${n(x)} ${n(y + h * 0.72)} Q${n(x + w * 0.3)} ${n(y + h * d(0.5, 0.6))} ${n(x + w * 0.62)} ${n(y + h * 0.7)} T${n(x + w)} ${n(y + h * 0.62)} V${n(y + h)} H${n(x)}Z`, hill)
    + path(`M${n(x)} ${n(y + h * 0.86)} Q${n(x + w * 0.5)} ${n(y + h * 0.7)} ${n(x + w)} ${n(y + h * 0.84)} V${n(y + h)} H${n(x)}Z`, mix(LEAF, 85, G));
  let out = `<clipPath id="${id}"><path d="${shape(16)}"/></clipPath>` + path(shape(0), frame) + `<g clip-path="url(#${id})">${view}${rect(x + w / 2 - 6, y, 12, h, frame)}${rect(x, y + h * 0.55, w, 12, frame)}</g>`;
  if (kind !== 'round') out += rect(x - 18, y + h - 6, w + 36, 20, frame);
  return out;
}

/** A plant in a pot; the leaves are round, long, or on thin stems. `y`: where the pot stands. */
export function plant(d: Dice, x: number, y: number, size: number): string {
  const kind = one(d, ['round', 'long', 'stem']), pot = one(d, [POT, S, B, A]);
  let out = oval(x, y, size * 0.34, size * 0.05, F, ' fill-opacity="0.12"');
  const top = y - size * 0.36;
  const leaves = kind === 'long' ? 9 : 7;
  for (let i = 0; i < leaves; i += 1) {
    const t = (i / (leaves - 1)) * 2 - 1, angle = t * (kind === 'long' ? 58 : 66) + d(-5, 5), reach = size * (kind === 'round' ? 0.78 : 0.95) * (1 - Math.abs(t) * 0.28) * d(0.88, 1.05), color = i % 2 ? LEAF : LEAF_DARK;
    const wide = size * (kind === 'long' ? 0.055 : 0.13);
    const leaf = kind === 'long'
      ? path(`M0 0 C${n(-wide)} ${n(-reach * 0.35)} ${n(-wide)} ${n(-reach * 0.7)} 0 ${n(-reach)} C${n(wide)} ${n(-reach * 0.7)} ${n(wide)} ${n(-reach * 0.35)} 0 0Z`, color)
      : line(`M0 0 V${n(-reach * 0.6)}`, LEAF_DARK, size * 0.018) + path(`M0 ${n(-reach * 0.42)} C${n(-wide * 1.3)} ${n(-reach * 0.6)} ${n(-wide)} ${n(-reach * 0.92)} 0 ${n(-reach)} C${n(wide)} ${n(-reach * 0.92)} ${n(wide * 1.3)} ${n(-reach * 0.6)} 0 ${n(-reach * 0.42)}Z`, color) + line(`M0 ${n(-reach * 0.46)} V${n(-reach * 0.92)}`, mix(CREAM, 45, color), size * 0.008);
    out += `<g transform="translate(${n(x)} ${n(top + size * 0.03)}) rotate(${n(angle)})">${leaf}</g>`;
  }
  return out + path(`M${n(x - size * 0.21)} ${n(top)} H${n(x + size * 0.21)} L${n(x + size * 0.15)} ${n(y)} H${n(x - size * 0.15)}Z`, pot) + rect(x - size * 0.235, top - size * 0.02, size * 0.47, size * 0.075, mix(pot, 88, F), ` rx="${n(size * 0.015)}"`);
}

export function lamp(d: Dice, x: number, drop: number): string {
  const shade = one(d, [A, B, CREAM, F]), kind = one(d, ['dome', 'ball', 'cone']);
  const light = path(`M${n(x - 60)} ${n(drop + 50)} L${n(x - 230)} ${H} H${n(x + 230)} L${n(x + 60)} ${n(drop + 50)}Z`, CREAM, ' fill-opacity="0.13"');
  const body = kind === 'ball' ? circle(x, drop + 20, 62, CREAM) + circle(x, drop + 20, 62, B, ' fill-opacity="0.25"')
    : kind === 'cone' ? path(`M${n(x - 22)} ${n(drop - 40)} H${n(x + 22)} L${n(x + 92)} ${n(drop + 52)} H${n(x - 92)}Z`, shade)
      : path(`M${n(x - 92)} ${n(drop + 46)} A92 92 0 0 1 ${n(x + 92)} ${n(drop + 46)}Z`, shade) + oval(x, drop + 46, 92, 13, CREAM);
  return light + line(`M${n(x)} 0 V${n(drop - 36)}`, mix(F, 70, G), 5) + body;
}

/** A shelf with bottles and jars. */
function shelf(d: Dice, x: number, y: number, w: number): string {
  let out = rect(x - 10, y, w + 20, 14, WOOD) , at = x;
  while (at < x + w - 26) {
    const bw = d(24, 44), bh = d(44, 96), fill = one(d, [A, B, S, mix(A, 45, G), CREAM]);
    out += rect(at, y - bh, bw, bh, fill, ' rx="7"') + rect(at + bw * 0.28, y - bh - 14, bw * 0.44, 16, mix(F, 65, G), ' rx="3"') + rect(at + 5, y - bh * 0.62, bw - 10, bh * 0.26, fill === S || fill === CREAM ? mix(A, 40, G) : CREAM, ' fill-opacity="0.8"');
    at += bw + d(8, 20);
  }
  return out;
}

export const shadow = (x: number, y: number, rx: number): string => oval(x, y, rx, rx * 0.13, F, ' fill-opacity="0.14"');

/** A chair before a mirror. */
function salon(d: Dice): string {
  const { room: r, out: base } = room(d, [600, 640]);
  let out = base + windowAt(d, r.side > 0 ? 880 : 60, 130, 260, 380) + shelf(d, r.side > 0 ? 90 : 890, 330, 230) + shelf(d, r.side > 0 ? 90 : 890, 480, 230);
  const x = 600 + d(-40, 40), glass = mix('#c9dfe2', 55, S), rim = one(d, [WOOD, A, B, F]), tone = one(d, [A, B, mix(A, 70, F), LEAF_DARK]);
  const kind = one(d, ['oval', 'arch', 'round']);
  const mirror = (g: number, fill: string): string => kind === 'oval' ? oval(x, 300, 150 - g, 205 - g, fill) : kind === 'round' ? circle(x, 290, 178 - g, fill)
    : path(`M${n(x - 148 + g)} ${510 - g} V270 A${148 - g} ${148 - g} 0 0 1 ${n(x + 148 - g)} 270 V${510 - g}Z`, fill);
  out += mirror(0, rim) + mirror(14, glass) + line(`M${n(x - 70)} 330 L${n(x + 10)} 190`, CREAM, 12, ' stroke-opacity="0.75"') + line(`M${n(x - 34)} 352 L${n(x + 34)} 236`, CREAM, 7, ' stroke-opacity="0.75"');
  out += rect(x - 190, 512, 380, 20, WOOD, ' rx="6"') + rect(x - 168, 474, 26, 40, A, ' rx="5"') + rect(x - 134, 456, 20, 58, CREAM, ' rx="5"') + rect(x + 120, 466, 34, 48, B, ' rx="6"');
  // the chair, seen from behind its shoulder
  out += shadow(x, 838, 190) + oval(x, 830, 120, 17, mix(F, 82, G)) + rect(x - 12, 736, 24, 92, mix(F, 60, G)) + rect(x - 150, 664, 300, 82, mix(tone, 86, F), ' rx="34"');
  out += rect(x - 128, 470, 256, 236, tone, ' rx="58"') + rect(x - 100, 494, 200, 118, mix(tone, 88, CREAM), ' rx="40"');
  out += rect(x - 196, 612, 62, 104, mix(tone, 78, F), ' rx="26"') + rect(x + 134, 612, 62, 104, mix(tone, 78, F), ' rx="26"');
  return out + plant(d, r.side > 0 ? 200 : 1000, 860, d(290, 350)) + (d(0, 1) > 0.4 ? lamp(d, r.side > 0 ? 330 : 870, d(110, 170)) : '');
}

/** A cup on a table by the window. */
function cafe(d: Dice): string {
  const { room: r, out: base } = room(d, [560, 600]);
  let out = base + windowAt(d, 600 - 170 - r.side * d(20, 90), 70, 380, 470) + (d(0, 1) > 0.35 ? lamp(d, 600 + r.side * 330, d(110, 180)) : shelf(d, r.side > 0 ? 890 : 80, 300, 240));
  const top = 640, table = one(d, [WOOD, mix(A, 70, F), CREAM]);
  out += rect(120, top, 960, 34, table, ' rx="12"') + rect(180, top + 34, 34, 260, mix(table, 80, F)) + rect(986, top + 34, 34, 260, mix(table, 80, F));
  const x = 600 + d(-30, 30), body = one(d, [CREAM, B, A, S]), inside = '#4a2b1b', band = body === CREAM || body === S ? A : CREAM;
  out += shadow(x, top + 4, 190) + oval(x, top - 6, 178, 18, mix(body, 86, F)) + oval(x, top - 12, 176, 16, body);
  out += line(`M${n(x + 118)} ${top - 176} C${n(x + 230)} ${top - 190} ${n(x + 218)} ${top - 66} ${n(x + 84)} ${top - 72}`, mix(body, 92, F), 26);
  out += path(`M${n(x - 134)} ${top - 206} H${n(x + 134)} C${n(x + 130)} ${top - 84} ${n(x + 78)} ${top - 18} 0 0Z`.replace('0 0Z', `${n(x + 58)} ${top - 18} H${n(x - 58)} C${n(x - 78)} ${top - 18} ${n(x - 130)} ${top - 84} ${n(x - 134)} ${top - 206}Z`), body);
  out += path(`M${n(x - 124)} ${top - 140} Q${n(x)} ${top - 116} ${n(x + 124)} ${top - 140} L${n(x + 114)} ${top - 108} Q${n(x)} ${top - 84} ${n(x - 114)} ${top - 108}Z`, band, ' fill-opacity="0.85"');
  out += oval(x, top - 206, 134, 22, mix(body, 90, F)) + oval(x, top - 204, 118, 16, inside);
  for (let i = -1; i < 2; i += 1) out += line(`M${n(x + i * 46)} ${top - 246} c${n(d(-26, -14))} -28 ${n(d(14, 26))} -46 0 -${n(d(74, 104))}`, CREAM, 9, ' stroke-opacity="0.8"');
  // beside it: bread on a plate, or a little plant
  const beside = x - r.side * 300;
  out += shadow(beside, top + 3, 110);
  if (d(0, 1) > 0.45) {
    out += oval(beside, top - 8, 112, 13, S) + path(`M${n(beside - 84)} ${top - 14} C${n(beside - 92)} ${top - 92} ${n(beside + 92)} ${top - 92} ${n(beside + 84)} ${top - 14} C${n(beside + 40)} ${top - 34} ${n(beside - 40)} ${top - 34} ${n(beside - 84)} ${top - 14}Z`, '#cf8f4b');
    for (let i = -2; i < 3; i += 1) out += line(`M${n(beside + i * 28)} ${n(top - 30 - (2 - Math.abs(i)) * 5)} l${n(i * 4)} -${n(38 - Math.abs(i) * 9)}`, '#a9682c', 6);
  } else out += plant(d, beside, top, 190);
  return out + plant(d, r.side > 0 ? 1010 : 190, 880, d(260, 330));
}

/** A basin with a glass and brushes, under a round mirror. */
function basin(d: Dice): string {
  const { room: r, out: base } = room(d, [640, 680]);
  let out = base;
  const tile = mix(S, 70, r.wall);
  for (let row = 0; row < 8; row += 1) for (let col = 0; col < 13; col += 1) out += rect(col * 96 - (row % 2) * 48, row * 60 + 160, 90, 54, tile, ' rx="8" fill-opacity="0.55"');
  out += windowAt(d, r.side > 0 ? 900 : 50, 90, 250, 360);
  const x = 600 - r.side * d(10, 50), glass = mix('#c9dfe2', 55, S);
  out += circle(x, 270, 178, one(d, [WOOD, A, B])) + circle(x, 270, 162, glass) + line(`M${n(x - 80)} 300 L${n(x + 10)} 160`, CREAM, 13, ' stroke-opacity="0.8"') + line(`M${n(x - 38)} 330 L${n(x + 40)} 210`, CREAM, 8, ' stroke-opacity="0.8"');
  out += rect(200, 560, 800, 36, S, ' rx="14"') + path('M330 596 H870 C856 700 770 742 600 742 C430 742 344 700 330 596Z', S) + path('M330 596 H870 L866 622 H334Z', F, ' fill-opacity="0.07"') + rect(570, 742, 60, 160, mix(S, 88, F));
  out += line(`M${n(x)} 562 V486 C${n(x)} 440 ${n(x + r.side * 84)} 440 ${n(x + r.side * 84)} 492`, mix(F, 42, S), 20);
  const g = 600 + r.side * 250;
  const brush = (dx: number, lean: number, color: string): string => `<g transform="rotate(${lean} ${n(g + dx)} 550)">${rect(g + dx - 7, 366, 14, 184, color, ' rx="7"')}${rect(g + dx - 9, 340, 18, 44, color, ' rx="6"')}${rect(g + dx + 7, 344, 16, 36, CREAM, ' rx="3"')}</g>`;
  out += brush(-16, -11, A) + brush(16, 12, B) + path(`M${n(g - 50)} 462 H${n(g + 50)} L${n(g + 42)} 560 H${n(g - 42)}Z`, glass, ' fill-opacity="0.85"') + line(`M${n(g - 30)} 482 L${n(g - 25)} 540`, CREAM, 7, ' stroke-opacity="0.9"');
  const p = 600 - r.side * 290;
  return out + rect(p - 34, 470, 68, 92, A, ' rx="14"') + rect(p - 8, 440, 16, 34, mix(F, 55, S)) + rect(p - 34, 432, 46, 14, mix(F, 55, S), ' rx="7"') + rect(p - 34, 502, 68, 26, CREAM, ' fill-opacity="0.85"')
    + plant(d, r.side > 0 ? 130 : 1070, 880, d(320, 390));
}

/** A reading corner: an armchair, a lamp and books. */
function reading(d: Dice): string {
  const { room: r, out: base } = room(d, [620, 660]);
  let out = base + windowAt(d, 600 - r.side * 400 - 130, 110, 270, 400);
  const x = 600, tone = one(d, [A, B, LEAF_DARK, mix(A, 65, F)]), lampAt = x + r.side * 270;
  const spines = [A, B, F, S, mix(A, 50, G), LEAF];
  for (const y of [170, 300]) { // two shelves of books behind
    let at = x - 190; out += rect(x - 206, y, 412, 14, WOOD_DARK);
    while (at < x + 176) { const w = d(16, 34), h = d(66, 100); out += rect(at, y - h, w, h, one(d, spines), ' rx="2"'); at += w + (d(0, 1) > 0.86 ? 24 : 2); }
  }
  out += oval(x, 846, 420, 42, mix(B, 55, G)) + oval(x, 846, 350, 32, mix(A, 28, G)) + shadow(x, 832, 230);
  out += rect(x - 168, 800, 26, 44, WOOD_DARK) + rect(x + 142, 800, 26, 44, WOOD_DARK);
  out += rect(x - 162, 400, 324, 330, tone, ' rx="88"') + rect(x - 128, 432, 256, 210, mix(tone, 88, CREAM), ' rx="62"') + rect(x - 150, 668, 300, 96, mix(tone, 82, CREAM), ' rx="34"');
  out += rect(x - 226, 588, 96, 222, mix(tone, 86, F), ' rx="44"') + rect(x + 130, 588, 96, 222, mix(tone, 86, F), ' rx="44"') + rect(x - 180, 744, 360, 66, mix(tone, 86, F), ' rx="26"');
  out += `<g transform="rotate(${n(d(-14, 14))} ${x} 640)">${path(`M${x - 92} 622 Q${x - 46} 600 ${x} 624 Q${x + 46} 600 ${x + 92} 622 V690 Q${x + 46} 668 ${x} 692 Q${x - 46} 668 ${x - 92} 690Z`, CREAM)}${line(`M${x} 626 V690`, mix(F, 40, CREAM), 4)}</g>`;
  out += line(`M${n(lampAt)} 838 V330`, mix(F, 75, G), 10) + oval(lampAt, 840, 58, 11, mix(F, 75, G)) + path(`M${n(lampAt - 58)} 250 H${n(lampAt + 58)} L${n(lampAt + 98)} 364 H${n(lampAt - 98)}Z`, one(d, [CREAM, B])) + path(`M${n(lampAt - 98)} 364 H${n(lampAt + 98)} L${n(lampAt + 210)} 820 H${n(lampAt - 210)}Z`, CREAM, ' fill-opacity="0.16"');
  let y = 846; const pile = x - r.side * 330;
  for (let i = 0; i < 5; i += 1) { const w = d(110, 160), h = d(22, 34); y -= h; out += rect(pile - w / 2 + d(-10, 10), y, w, h, spines[(i * 2 + 1) % spines.length]!, ' rx="4"'); }
  return out + (d(0, 1) > 0.5 ? plant(d, pile, y, 170) : oval(pile, y - 4, 44, 7, S) + path(`M${n(pile - 34)} ${n(y - 58)} H${n(pile + 34)} L${n(pile + 26)} ${n(y - 5)} H${n(pile - 26)}Z`, S) + line(`M${n(pile + 32)} ${n(y - 46)} q30 2 -4 28`, S, 8));
}

/** A row of small shops with awnings. */
function street(d: Dice): string {
  const ground = 690, sky = one(d, [mix(B, 24, G), mix('#a9cfe0', 38, G), mix(A, 12, G)]);
  let out = rect(0, 0, W, H, sky) + circle(d(220, 980), d(90, 150), d(44, 60), CREAM);
  for (let i = 0; i < 9; i += 1) { const w = d(120, 210), x = i * 145 - 40, h = d(300, 470); out += rect(x, ground - h, w, h, mix(F, 9, sky)); }
  const walls = [CREAM, mix(A, 42, G), mix(B, 58, G), S, mix(LEAF, 45, G)];
  let x = -d(20, 150), i = Math.floor(d(0, 5));
  while (x < W) {
    const w = d(290, 380), h = d(380, 460), y = ground - h, wall = walls[i % walls.length]!, trim = one(d, [A, F, LEAF_DARK]), cloth = one(d, [A, B, LEAF_DARK, mix(A, 70, F)]);
    out += rect(x, y, w, h, wall) + rect(x - 8, y - 20, w + 16, 24, trim);
    for (const at of [0.2, 0.5, 0.8]) out += rect(x + w * at - 30, y + 44, 60, 82, mix('#a9cfe0', 45, S), ` stroke="${trim}" stroke-width="7" rx="${d(0, 1) > 0.5 ? 30 : 4}"`);
    const a = ground - 232, stripes = 8, sw = (w - 28) / stripes;
    const door = d(0, 1) > 0.5, dx = door ? x + w - 116 : x + 34, wx = door ? x + 34 : x + 134;
    out += rect(wx, a + 44, w - 168, 134, mix(F, 62, G), ' rx="4"') + rect(wx + 8, a + 52, w - 184, 118, mix(B, 45, CREAM)) + rect(wx + (w - 168) / 2 - 4, a + 44, 8, 134, trim);
    for (let k = 0; k < 3; k += 1) out += circle(wx + 40 + k * ((w - 250) / 2), a + 152, d(12, 20), one(d, [A, LEAF, '#cf8f4b']));
    out += rect(dx, a + 44, 82, 188, trim, ' rx="5"') + rect(dx + 13, a + 60, 56, 88, mix(B, 45, CREAM), ' rx="4"') + circle(dx + (door ? 16 : 66), a + 172, 5, CREAM);
    for (let k = 0; k < stripes; k += 1) { const cx = x + 14 + k * sw; out += path(`M${n(cx)} ${n(a - 22)} H${n(cx + sw)} V${n(a + 34)} A${n(sw / 2)} ${n(sw / 2)} 0 0 1 ${n(cx)} ${n(a + 34)}Z`, k % 2 ? CREAM : cloth); }
    out += rect(x + w * 0.24, a - 70, w * 0.52, 36, trim, ' rx="6"') + rect(x + w * 0.32, a - 56, w * 0.36, 8, CREAM, ' rx="4"');
    x += w; i += 1 + Math.floor(d(0, 3));
  }
  out += rect(0, ground, W, H - ground, mix(F, 15, G)) + rect(0, ground, W, 16, mix(F, 28, G));
  for (let k = 0; k < 2; k += 1) { // round trees
    const tx = k ? d(900, 1130) : d(60, 260), r = d(52, 68);
    out += shadow(tx, ground + 58, 80) + rect(tx - 8, ground - 100, 16, 158, WOOD_DARK) + circle(tx, ground - 160, r, LEAF) + circle(tx - r * 0.5, ground - 126, r * 0.72, LEAF_DARK) + circle(tx + r * 0.5, ground - 132, r * 0.66, mix(LEAF, 85, CREAM));
  }
  return out;
}

/** One shop front from across the street: a wide window, a door, an awning, a sign, a bench or a board outside. */
function front(d: Dice): string {
  const ground = 720, wall = one(d, [mix(A, 46, G), mix(B, 60, G), CREAM, mix(LEAF, 52, G)]), trim = one(d, [A, LEAF_DARK, F]), cloth = one(d, [A, B, LEAF_DARK]), glow = mix(B, 38, CREAM), side = d(0, 1) > 0.5;
  let out = rect(0, 0, W, H, mix(B, 20, G)) + rect(70, 40, 1060, ground - 40, wall);
  for (let row = 0; row < 11; row += 1) for (let col = 0; col < 9; col += 1) if (d(0, 1) > 0.72) out += rect(90 + col * 118 + (row % 2) * 40, 60 + row * 32, 44, 13, mix(F, 9, wall), ' rx="3"');
  const wx = side ? 150 : 400, wide = 650, door = side ? 850 : 160;
  out += rect(110, 176, 980, 66, trim, ' rx="8"') + rect(480, 200, 240, 16, CREAM, ' rx="8"') + circle(450, 208, 11, B) + circle(750, 208, 11, B);
  // the window: shelves, a plant, a hanging light
  out += rect(wx, 330, wide, 270, trim, ' rx="8"') + rect(wx + 16, 346, wide - 32, 238, glow);
  for (const at of [0.22, 0.5, 0.78]) { const x = wx + wide * at; out += line(`M${n(x)} 346 V${n(392)}`, F, 4) + path(`M${n(x - 34)} 424 A34 34 0 0 1 ${n(x + 34)} 424Z`, one(d, [A, B, F])) + oval(x, 424, 34, 6, CREAM); }
  let at = wx + 44; while (at < wx + wide - 90) { const w = d(36, 76), h = d(30, 84), kind = one(d, ['box', 'round', 'jar']), color = one(d, [A, B, LEAF, S, '#cf8f4b']); out += kind === 'round' ? circle(at + w / 2, 566 - w / 2, w / 2, color) : rect(at, 566 - h, w, h, color, ` rx="${kind === 'jar' ? 14 : 4}"`) + (kind === 'jar' ? rect(at + w * 0.2, 558 - h, w * 0.6, 12, WOOD_DARK, ' rx="4"') : ''); at += w + d(14, 34); }
  out += rect(wx + 16, 566, wide - 32, 18, WOOD) + rect(wx + wide / 2 - 5, 346, 10, 238, trim) + path(`M${wx + 40} 584 L${wx + 150} 346 H${wx + 200} L${wx + 90} 584Z`, CREAM, ' fill-opacity="0.35"') + rect(wx, 600, wide, 120, mix(trim, 84, G)) + rect(wx + 26, 622, wide / 2 - 44, 74, mix(trim, 72, G), ' rx="6"') + rect(wx + wide / 2 + 18, 622, wide / 2 - 44, 74, mix(trim, 72, G), ' rx="6"');
  out += rect(door, 330, 190, 390, mix(trim, 88, F), ' rx="6"') + rect(door + 24, 354, 142, 216, glow, ` rx="${d(0, 1) > 0.5 ? 71 : 6}"`) + rect(door + 24, 596, 142, 96, mix(trim, 74, G), ' rx="6"') + circle(door + (side ? 20 : 170), 590, 9, B) + rect(door + 60, 430, 70, 42, CREAM, ' rx="6"') + rect(door + 74, 447, 42, 7, A, ' rx="3"');
  const stripes = 14, sw = 1000 / stripes;
  for (let k = 0; k < stripes; k += 1) { const x = 100 + k * sw; out += path(`M${n(x)} 242 H${n(x + sw)} V318 A${n(sw / 2)} ${n(sw / 2)} 0 0 1 ${n(x)} 318Z`, k % 2 ? CREAM : cloth); }
  out += rect(100, 242, 1000, 12, F, ' fill-opacity="0.14"') + rect(0, ground, W, H - ground, mix(F, 14, G)) + rect(0, ground, W, 14, mix(F, 26, G));
  const x = wx + wide / 2 + d(-60, 60);
  out += shadow(x, 822, 190);
  if (d(0, 1) > 0.45) out += rect(x - 160, 716, 320, 22, WOOD, ' rx="6"') + rect(x - 160, 668, 320, 18, WOOD, ' rx="6"') + rect(x - 160, 640, 320, 18, WOOD, ' rx="6"') + rect(x - 138, 640, 14, 182, F) + rect(x + 124, 640, 14, 182, F);
  else out += path(`M${n(x - 66)} 820 L${n(x - 48)} 640 H${n(x + 48)} L${n(x + 66)} 820Z`, WOOD) + path(`M${n(x - 50)} 798 L${n(x - 37)} 658 H${n(x + 37)} L${n(x + 50)} 798Z`, F) + rect(x - 24, 684, 48, 8, CREAM, ' rx="4"') + rect(x - 28, 710, 56, 6, CREAM, ' rx="3" fill-opacity="0.7"') + rect(x - 30, 732, 44, 6, CREAM, ' rx="3" fill-opacity="0.7"') + circle(x, 766, 12, B);
  return out + plant(d, side ? 800 : 390, 800, d(210, 260)) + plant(d, side ? 1090 : 110, 810, d(230, 290));
}

/** A waiting room: chairs, a clock, a low table. */
function waiting(d: Dice): string {
  const { room: r, out: base } = room(d, [620, 660]);
  let out = base + windowAt(d, 600 + r.side * 190 - 150, 90, 300, 330);
  const c = 600 - r.side * 210, hand = d(0, 360), tone = one(d, [A, B, mix(A, 60, S)]), other = tone === B ? A : B;
  out += circle(c, 230, 84, one(d, [A, WOOD, F])) + circle(c, 230, 70, S) + line(`M${n(c)} 230 v-44`, F, 8) + `<g transform="rotate(${n(hand)} ${n(c)} 230)">${line(`M${n(c)} 230 v-28`, A, 8)}</g>` + circle(c, 230, 7, F);
  out += oval(600, 838, 440, 44, mix(A, 22, G));
  const seat = (x: number, color: string): string => shadow(x, 826, 130) + line(`M${n(x - 78)} 736 L${n(x - 96)} 826 M${n(x + 78)} 736 L${n(x + 96)} 826`, WOOD_DARK, 15) + rect(x - 108, 476, 216, 226, color, ' rx="60"') + rect(x - 82, 500, 164, 130, mix(color, 86, CREAM), ' rx="42"') + rect(x - 122, 660, 244, 84, mix(color, 84, F), ' rx="34"');
  out += seat(600 - r.side * 150, tone) + seat(600 + r.side * 150, other);
  const t = 600 + r.side * 360;
  out += shadow(t, 834, 90) + rect(t - 92, 706, 184, 16, WOOD, ' rx="8"') + line(`M${n(t - 60)} 722 L${n(t - 72)} 832 M${n(t + 60)} 722 L${n(t + 72)} 832`, WOOD_DARK, 12) + rect(t - 62, 692, 96, 14, A, ' rx="3"') + rect(t - 54, 680, 84, 12, CREAM, ' rx="3"');
  return out + plant(d, t + r.side * 20, 680, 170) + plant(d, 600 - r.side * 430, 870, d(330, 400));
}

/** A work table: lamp, screen, pencils, pictures on the wall. */
function desk(d: Dice): string {
  const { room: r, out: base } = room(d, [690, 730]);
  let out = base + windowAt(d, r.side > 0 ? 880 : 50, 110, 270, 380);
  const x = 600, top = 600;
  [[-190, 90, 150, 190], [-10, 60, 190, 130], [-10, 214, 190, 96]].forEach(([dx, y, w, h], i) => {
    const px = x + dx! - r.side * 60; out += rect(px, y!, w!, h!, i === 1 ? F : WOOD) + rect(px + 10, y! + 10, w! - 20, h! - 20, one(d, [CREAM, mix(A, 25, G), mix(B, 45, G)])) + circle(px + w! * d(0.35, 0.65), y! + h! * 0.5, Math.min(w!, h!) * 0.24, one(d, [A, B, LEAF]));
  });
  out += rect(150, top, 900, 32, WOOD, ' rx="8"') + line(`M230 ${top + 32} L190 880`, WOOD_DARK, 22) + line(`M970 ${top + 32} L1010 880`, WOOD_DARK, 22);
  out += rect(x - 170, top - 236, 340, 206, F, ' rx="14"') + rect(x - 156, top - 222, 312, 178, S) + rect(x - 156, top - 222, 118, 178, one(d, [A, B, LEAF])) + rect(x - 14, top - 196, 140, 16, mix(F, 70, S)) + rect(x - 14, top - 166, 104, 10, mix(F, 30, S)) + rect(x - 14, top - 146, 122, 10, mix(F, 30, S)) + rect(x - 14, top - 108, 66, 28, A, ' rx="6"') + rect(x - 16, top - 30, 32, 26, mix(F, 60, G)) + rect(x - 70, top - 8, 140, 10, mix(F, 60, G), ' rx="5"');
  const l = x + r.side * 270, bend = -r.side;
  out += oval(l, top - 3, 52, 9, F) + line(`M${n(l)} ${top - 6} L${n(l - bend * 40)} ${top - 150} L${n(l + bend * 34)} ${top - 250}`, F, 10) + `<g transform="rotate(${bend * -28} ${n(l + bend * 34)} ${top - 250})">${path(`M${n(l + bend * 34 - 24)} ${top - 272} h48 l34 66 h-116Z`, one(d, [A, B]))}</g>`;
  const p = x - r.side * 270;
  for (let i = -2; i < 3; i += 1) out += line(`M${n(p + i * 9)} ${top - 60} l${i * 9} -${n(d(56, 84))}`, one(d, [A, B, LEAF, F]), 9);
  return out + path(`M${n(p - 34)} ${top - 78} h68 l-6 78 h-56Z`, one(d, [CREAM, B, S])) + shadow(x, 884, 330) + plant(d, r.side > 0 ? 150 : 1050, 880, d(330, 400));
}

export const SCENES = { salon, cafe, basin, reading, front, street, waiting, desk } as const;
