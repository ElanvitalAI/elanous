// PAGE-KIT — the pictures of a made page. A small model cannot draw a good picture, and nothing may load from the internet, so the page
// only names one («data-art») and this draws it, from the theme's own colors. The same name and seed always give the same picture.
// Pure, for the browser and the server. Our own drawings; no outside source.

import { A, B, CREAM, F, G, H, S, W, circle, dice, mix, n, path, rect, type Dice } from './draw.js';
import { PLACES } from './places.js';
import { SCENES } from './scenes.js';

/** Long falling hair: overlapping ribbons, each with a thin light along its edge. */
function strands(d: Dice): string {
  const tone = [A, mix(A, 78, F), mix(A, 60, B), mix(A, 55, F), B, mix(A, 85, G)];
  const bend = d(-90, 90);
  let out = rect(0, 0, W, H, mix(A, 14, G));
  for (let i = 0; i < 30; i += 1) {
    const x = -260 + i * 56 + d(-14, 14), w = d(80, 150), s = 150 + bend + Math.sin(i / 4) * 70;
    const edge = (o: number): string => `C ${n(x + o + s)} 230, ${n(x + o - s)} 520, ${n(x + o + 170)} ${H + 20}`;
    const back = `L ${n(x + w + 170)} ${H + 20} C ${n(x + w - s)} 520, ${n(x + w + s)} 230, ${n(x + w)} -20 Z`;
    out += path(`M ${n(x)} -20 ${edge(0)} ${back}`, tone[i % tone.length]!);
    for (let k = 1; k < 4; k += 1) out += `<path d="M ${n(x + (w * k) / 5)} -20 ${edge((w * k) / 5)}" fill="none" stroke="${k === 1 ? G : F}" stroke-opacity="${k === 1 ? 0.35 : 0.12}" stroke-width="${n(d(1, 3))}"/>`;
  }
  return out;
}

/** A table seen from above: cups, saucers and one plate, cut off by the edge. */
function cups(d: Dice): string {
  let out = rect(0, 0, W, H, A) + path(`M0 ${n(d(520, 640))} L${W} ${n(d(300, 420))} L${W} ${H} L0 ${H}Z`, mix(A, 82, F));
  const spots: [number, number, number][] = [[300, 330, 215], [830, 250, 165], [700, 690, 245], [1130, 600, 150], [110, 790, 170]];
  spots.forEach(([cx, cy, r], i) => {
    const x = cx + d(-20, 20), y = cy + d(-20, 20), angle = d(0, 360);
    out += circle(x + r * 0.12, y + r * 0.16, r, F, ' fill-opacity="0.22"') + circle(x, y, r, i % 2 ? B : CREAM) + circle(x, y, r * 0.9, 'none', ` stroke="${F}" stroke-opacity="0.12" stroke-width="3"`);
    out += `<g transform="rotate(${n(angle)} ${n(x)} ${n(y)})">${rect(x + r * 0.5, y - r * 0.09, r * 0.42, r * 0.18, i % 2 ? CREAM : '#e9dfd0', ` rx="${n(r * 0.09)}"`)}</g>`;
    out += circle(x + r * 0.05, y + r * 0.07, r * 0.64, F, ' fill-opacity="0.18"') + circle(x, y, r * 0.62, i % 2 ? CREAM : '#f4ebdd') + circle(x, y, r * 0.53, '#3b2115');
    if (i % 2 === 0) for (let k = 0; k < 4; k += 1) {
      const s = r * (0.34 - k * 0.075), top = y + r * (0.2 - k * 0.13);
      out += path(`M${n(x)} ${n(top)} C ${n(x - s * 1.5)} ${n(top - s * 0.5)}, ${n(x - s * 0.8)} ${n(top - s * 1.6)}, ${n(x)} ${n(top - s * 0.7)} C ${n(x + s * 0.8)} ${n(top - s * 1.6)}, ${n(x + s * 1.5)} ${n(top - s * 0.5)}, ${n(x)} ${n(top)}Z`, k % 2 ? '#3b2115' : '#f3e3cb');
    } else out += path(`M${n(x - r * 0.36)} ${n(y - r * 0.2)} A ${n(r * 0.42)} ${n(r * 0.42)} 0 0 1 ${n(x + r * 0.1)} ${n(y - r * 0.4)}`, 'none', ` stroke="#f3e3cb" stroke-opacity="0.5" stroke-width="${n(r * 0.035)}" stroke-linecap="round"`);
  });
  return out;
}

/** Quiet large rounds, one inside the light of another: for care and health. */
function calm(d: Dice): string {
  let out = rect(0, 0, W, H, mix(A, 16, G));
  const x = d(690, 800), y = d(400, 480);
  for (let i = 6; i > 0; i -= 1) out += circle(x, y, i * 118, mix(A, 16 + (6 - i) * 13, G));
  out += circle(x, y, 118, S) + path(`M${n(x - 66)} ${n(y + 8)} A 66 66 0 0 0 ${n(x + 66)} ${n(y + 8)}`, 'none', ` stroke="${A}" stroke-width="13" stroke-linecap="round"`);
  out += circle(x - 430, y + 250, 92, B) + circle(x + 360, y - 280, 46, B) + circle(x - 300, y - 270, 26, A);
  for (let i = 0; i < 5; i += 1) out += path(`M-20 ${n(690 + i * 42)} C 280 ${n(600 + i * 46)}, 620 ${n(890 + i * 20)}, ${W + 20} ${n(700 + i * 40)}`, 'none', ` stroke="${S}" stroke-opacity="0.8" stroke-width="3"`);
  return out;
}

/** Quarter rounds, half rounds and stripes on a grid. */
function tiles(d: Dice): string {
  const tone = [A, B, F, S, mix(A, 35, G), mix(B, 55, G)];
  const s = 150;
  let out = rect(0, 0, W, H, G);
  for (let row = 0; row < 6; row += 1) for (let col = 0; col < 8; col += 1) {
    const x = col * s, y = row * s, ground = Math.floor(d(0, 6)), shape = tone[(ground + 1 + Math.floor(d(0, 5))) % 6]!, kind = Math.floor(d(0, 6)), turn = Math.floor(d(0, 4)) * 90;
    let inner = '';
    if (kind <= 1) inner = path(`M0 0 H${s} A${s} ${s} 0 0 1 0 ${s}Z`, shape);
    else if (kind === 2) inner = path(`M0 ${s / 2} A${s / 2} ${s / 2} 0 0 1 ${s} ${s / 2}Z`, shape) + path(`M0 ${s} A${s / 2} ${s / 2} 0 0 1 ${s} ${s}Z`, shape);
    else if (kind === 3) inner = circle(s / 2, s / 2, s * 0.36, shape) + circle(s / 2, s / 2, s * 0.14, tone[ground]!);
    else if (kind === 4) for (let i = 0; i < 4; i += 1) inner += rect(0, i * (s / 4), s, s / 8, shape);
    else inner = path(`M0 0 L${s} 0 L0 ${s}Z`, shape);
    out += `<g transform="translate(${x} ${y})">${rect(0, 0, s + 1, s + 1, tone[ground]!)}<g transform="rotate(${turn} ${s / 2} ${s / 2})">${inner}</g></g>`;
  }
  return out;
}

/** Shelves of books, some leaning. */
function books(d: Dice): string {
  const tone = [A, B, F, S, mix(A, 55, G), mix(B, 60, F), mix(A, 70, F)];
  let out = rect(0, 0, W, H, mix(A, 12, G));
  for (const [floor, max] of [[285, 250], [580, 250], [875, 250]] as const) {
    let x = -30, i = Math.floor(d(0, 7));
    while (x < W) {
      const w = d(34, 88), h = max * d(0.68, 1), fill = tone[i % tone.length]!, line = fill === S || fill === B ? F : S, lean = d(0, 1) > 0.88 ? d(5, 9) : 0;
      let book = rect(x, floor - h, w, h, fill, ' rx="3"') + rect(x, floor - h + 28, w, 7, line, ' fill-opacity="0.75"') + rect(x, floor - 50, w, 7, line, ' fill-opacity="0.75"');
      if (w > 56) book += rect(x + w / 2 - 6, floor - h + 62, 12, h * 0.42, line, ' fill-opacity="0.8" rx="6"');
      out += lean ? `<g transform="rotate(${n(lean)} ${n(x + w)} ${floor})">${book}</g>` : book;
      x += w + (lean ? 46 : 4); i += 1 + Math.floor(d(0, 3));
    }
    out += rect(0, floor, W, 24, mix(F, 88, G));
  }
  return out;
}

/** Height lines of a hill, drawn as one landscape. */
function contour(d: Dice): string {
  const cx = d(480, 800), cy = d(380, 520), p = [d(0, 6), d(0, 6), d(0, 6)];
  let out = rect(0, 0, W, H, A);
  for (let i = 15; i > 0; i -= 1) {
    const points: string[] = [];
    for (let k = 0; k < 72; k += 1) {
      const t = (k / 72) * Math.PI * 2, r = i * 58 * (1 + 0.16 * Math.sin(t * 2 + p[0]!) + 0.1 * Math.sin(t * 3 + p[1]!) + 0.05 * Math.sin(t * 5 + p[2]! + i / 3));
      points.push(`${n(cx + Math.cos(t) * r * 1.2)} ${n(cy + Math.sin(t) * r * 0.82)}`);
    }
    out += path(`M${points.join('L')}Z`, i % 5 === 1 ? B : mix(A, 100 - (15 - i) * 5.5, G), ` stroke="${G}" stroke-opacity="0.35" stroke-width="2"`);
  }
  return out;
}

/** A low sun cut by stripes, over water. */
function sun(d: Dice): string {
  const x = d(420, 780), y = 470, r = d(270, 320);
  let out = rect(0, 0, W, H, mix(B, 45, G)) + circle(x, y, r, A);
  for (let i = 0; i < 6; i += 1) out += rect(x - r - 10, y + 40 + i * 44, r * 2 + 20, 8 + i * 5, mix(B, 45, G));
  out += path(`M0 640 Q 300 ${n(d(540, 600))} 640 660 T ${W} 610 V${H} H0Z`, mix(A, 55, F)) + path(`M0 760 Q 360 ${n(d(640, 700))} 720 770 T ${W} 720 V${H} H0Z`, F);
  return out;
}

/** Rows of arches, a street of doors and windows. */
function arches(d: Dice): string {
  const tone = [A, B, S, mix(A, 60, F), mix(B, 50, G)];
  let out = rect(0, 0, W, H, mix(A, 20, G));
  let x = -40, i = Math.floor(d(0, 5));
  while (x < W) {
    const w = d(150, 260), top = d(160, 430);
    for (let k = 0; k < 4; k += 1) {
      const inset = k * w * 0.115, r = w / 2 - inset;
      out += path(`M${n(x + inset)} ${H} V${n(top + w / 2)} A${n(r)} ${n(r)} 0 0 1 ${n(x + w - inset)} ${n(top + w / 2)} V${H}Z`, tone[(i + k) % tone.length]!);
    }
    x += w + 10; i += 1;
  }
  return out + rect(0, H - 36, W, 36, F);
}

/** Streets around one place. A sketch, not a real map: the page says so. */
function map(d: Dice): string {
  const street = mix(F, 17, G);
  let out = rect(0, 0, W, H, mix(F, 5, G));
  const across = [130, 300, 520, 700, 850].map((y) => y + d(-20, 20)), down = [150, 340, 610, 860, 1050].map((x) => x + d(-25, 25));
  out += rect(down[1]! + 30, across[0]! + 30, down[2]! - down[1]! - 60, across[1]! - across[0]! - 60, mix(B, 55, G), ' rx="14"');
  across.forEach((y, i) => { out += path(`M-20 ${n(y)} L${W + 20} ${n(y + 46)}`, 'none', ` stroke="${street}" stroke-width="${i === 2 ? 46 : 20}"`); });
  down.forEach((x, i) => { out += path(`M${n(x)} -20 L${n(x - 60)} ${H + 20}`, 'none', ` stroke="${street}" stroke-width="${i === 2 ? 40 : 18}"`); });
  out += path(`M-20 ${n(d(740, 780))} C 300 660, 700 910, ${W + 20} 770`, 'none', ` stroke="${mix(A, 30, G)}" stroke-width="52"`);
  const x = down[2]! + 74, y = across[2]! - 66;
  return out + circle(x, y, 74, A, ' fill-opacity="0.2"') + path(`M${n(x)} ${n(y + 34)} C ${n(x - 58)} ${n(y - 26)}, ${n(x - 42)} ${n(y - 92)}, ${n(x)} ${n(y - 92)} C ${n(x + 42)} ${n(y - 92)}, ${n(x + 58)} ${n(y - 26)}, ${n(x)} ${n(y + 34)}Z`, A) + circle(x, y - 44, 17, S);
}

const ARTS = { strands, cups, calm, tiles, books, contour, sun, arches, map, ...SCENES, ...PLACES } as const;
export type PageArt = keyof typeof ARTS;
export const PAGE_ARTS = Object.keys(ARTS) as readonly PageArt[];

/** An unknown name still gives a picture: an empty frame is the one thing a page must not have. */
export function pageArt(kind: string, seed = 1): string {
  const draw = Object.hasOwn(ARTS, kind) ? ARTS[kind as PageArt] : ARTS.tiles;
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">${draw(dice(seed))}</svg>`;
}
