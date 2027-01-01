/**
 * DESIGN-FREE-CANVAS (CEO 12-28: «the work we just did with Figma, in Elanous Design») — layers that stand where they are put, drawn
 * from vector paths, on a board with many frames side by side. One drawing for the screen, the picture file and the conversation:
 * `drawFrame` answers a small tree, the page turns it into elements and `frameSvg` into text.
 * A layer without `at` belongs to the older column layout and is not touched here.
 */
import type { DesignBoard, DesignFrame, DesignLayer } from './design-model.js';
import { laidOf } from './embeds/laid.js';
import { quadMatrix3d, type DesignQuad } from './perspective-quad.js';
import { layerLayout, layerPaint } from './layer-style-edit.js';

export interface DesignPlace { readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly rotate?: number }
export interface DesignPath { readonly d: string; readonly fill?: string; readonly stroke?: string; readonly strokeWidth?: number }
export interface DesignShape { readonly viewBox: readonly [number, number, number, number]; readonly paths: readonly DesignPath[] }
export interface DesignGradient { readonly from: string; readonly to: string; readonly angle: number }

export const FREE_PATHS_MAX = 400; // not-policy: a drawing a board file can carry
export const FREE_PATH_CHARS_MAX = 60_000; // not-policy: one path of a traced logo
const PLACE_MAX = 100_000; // not-policy: far beyond any board, keeps numbers printable
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/u;
const PATH = /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]+$/u;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= PLACE_MAX;
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const paint = (v: unknown): v is string => typeof v === 'string' && (v === 'none' || HEX.test(v));

export function validPlace(v: unknown): DesignPlace | null {
  if (!obj(v) || !num(v.x) || !num(v.y) || !num(v.w) || !num(v.h) || v.w <= 0 || v.h <= 0) return null;
  if (v.rotate !== undefined && !num(v.rotate)) return null;
  return { x: v.x, y: v.y, w: v.w, h: v.h, ...(v.rotate ? { rotate: v.rotate as number } : {}) };
}
export function validShape(v: unknown): DesignShape | null {
  if (!obj(v) || !Array.isArray(v.viewBox) || v.viewBox.length !== 4 || !v.viewBox.every(num) || v.viewBox[2] <= 0 || v.viewBox[3] <= 0) return null;
  if (!Array.isArray(v.paths) || v.paths.length === 0 || v.paths.length > FREE_PATHS_MAX) return null;
  const paths: DesignPath[] = [];
  for (const p of v.paths) {
    if (!obj(p) || typeof p.d !== 'string' || p.d.length > FREE_PATH_CHARS_MAX || !PATH.test(p.d)) return null;
    if ((p.fill !== undefined && !paint(p.fill)) || (p.stroke !== undefined && !paint(p.stroke))) return null;
    if (p.strokeWidth !== undefined && (!num(p.strokeWidth) || p.strokeWidth < 0)) return null;
    paths.push({ d: p.d, ...(p.fill !== undefined ? { fill: p.fill as string } : {}), ...(p.stroke !== undefined ? { stroke: p.stroke as string } : {}), ...(p.strokeWidth !== undefined ? { strokeWidth: p.strokeWidth as number } : {}) });
  }
  return { viewBox: [v.viewBox[0], v.viewBox[1], v.viewBox[2], v.viewBox[3]], paths };
}
export function validGradient(v: unknown): DesignGradient | null {
  return obj(v) && typeof v.from === 'string' && HEX.test(v.from) && typeof v.to === 'string' && HEX.test(v.to) && num(v.angle)
    ? { from: v.from, to: v.to, angle: v.angle } : null;
}

/** Has this frame a layer that stands on its own place? Then the whole frame is drawn here. */
export const isFreeFrame = (frame: DesignFrame): boolean => frame.fill !== undefined || frame.gradient !== undefined || frame.layers.length === 0 || frame.layers.some((layer) => layer.at !== undefined);

/** A frame whose layers stood in a column gets a place for each of them, where the column showed them: a first free layer, or a ground colour, hides nothing. */
export function standFree(frame: DesignFrame): DesignFrame {
  const put = (layer: DesignLayer, x: number, y: number, width: number): DesignLayer => {
    const box = layerLayout(layer), [py, px] = box.padding, w = layer.at?.w ?? width;
    let cursor = py;
    const children = layer.children?.map((child, i) => {
      if (i > 0) cursor += box.gap;
      const next = put(child, px, cursor, Math.max(1, w - px * 2));
      cursor += child.at ? 0 : next.at!.h;
      return next;
    });
    if (layer.at) return children ? { ...layer, children } : layer;
    const size = Number(/(\d+(?:\.\d+)?)\s*$/u.exec(layer.style?.font ?? '')?.[1] ?? 16); // not-policy: the paint's own size of a text without one
    const h = box.height ?? (children ? cursor + py : layer.kind === 'image' ? Math.min(w * 0.6, frame.height / 2) : py * 2 + (layer.kind === 'container' ? 0 : Math.round(size * 1.5))); // not-policy: a picture's first height, a person changes it
    return { ...layer, at: { x, y, w, h: Math.max(1, h) }, ...(layer.kind === 'text' && (py || px) ? { style: { padding: [py, px] as const, ...layer.style } } : {}), ...(children ? { children } : {}) };
  };
  let y = 0;
  const layers = frame.layers.map((layer) => { const next = put(layer, 0, y, frame.width); if (!layer.at) y += next.at!.h; return next; });
  return { ...frame, layers };
}

export interface DrawNode { readonly tag: string; readonly attrs: Readonly<Record<string, string | number>>; readonly style?: Readonly<Record<string, string | number>>; readonly kids?: readonly DrawNode[]; readonly text?: string; readonly layerId?: string }

/** Advance widths of Pretendard Variable 1.3.9 in hundredths of the letter size, space to «~», regular and bold. 출처: measured in the page (canvas measureText, 2026-12-28) */
const REGULAR = '25 26 38 60 61 86 61 20 34 34 47 63 26 43 25 33 60 44 59 62 62 60 61 55 61 61 25 25 63 63 63 48 88 65 62 69 69 57 56 71 71 24 52 62 53 85 72 73 60 73 61 61 61 71 65 92 61 63 59 34 33 34 44 42 47 54 59 53 59 55 34 58 56 22 22 52 22 83 56 57 58 58 35 50 34 55 53 78 51 53 51 34 31 34 63'.split(' ').map(Number);
const BOLD = '23 31 38 62 63 96 65 20 39 39 54 65 29 45 28 37 66 47 61 64 66 63 64 58 64 64 28 28 65 65 65 54 87 72 64 72 70 59 56 73 72 27 55 66 55 88 71 75 62 75 63 63 64 70 72 100 69 70 64 39 37 39 47 46 48 56 61 56 61 57 37 61 60 26 26 56 26 88 60 59 61 61 39 54 37 60 56 82 55 56 55 39 36 39 65'.split(' ').map(Number);
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/u, WIDE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uff60]|\p{Extended_Pictographic}/u;
/** The letters words are set in: how heavy, which face, how far apart. */
export interface Lettering { readonly weight?: number; readonly family?: string; readonly spacing?: number }
/** Ours, or a name that only says «some plain face»: then ours is drawn. */
const PLAIN = /pretendard|^["']?(?:sans-serif|system-ui|ui-sans-serif)["']?$/iu, KOREAN = /noto (?:sans|serif)|nanum|gothic|myeongjo|batang|spoqa|gmarket|고딕|명조|바탕/iu;
const MONO = /mono|courier|consol|menlo|\bcode\b/iu, SERIF = /(?<!sans[- ])serif|georgia|times|garamond|playfair|merriweather|myeongjo|batang|명조|바탕/iu;

/** How much of the letter size one letter takes: the same number for the screen, the picture file and the check, so lines break alike everywhere. */
export function letterWidth(c: string, face: Lettering = {}): number {
  const first = (face.family ?? 'Pretendard').split(',')[0]!, code = c.codePointAt(0)! - 32, ascii = code >= 0 && code < REGULAR.length;
  if (MONO.test(first) && ascii) return 0.6;
  const heavy = Math.min(1, Math.max(0, ((face.weight ?? 400) - 400) / 300));
  const width = ascii ? (REGULAR[code]! + (BOLD[code]! - REGULAR[code]!) * heavy) / 100 : HANGUL.test(c) ? 0.87 : WIDE.test(c) ? 0.94 : /\p{Extended_Pictographic}/u.test(c) ? 1 : 0.6;
  if (PLAIN.test(first) || (MONO.test(first) && !ascii)) return width;
  // A face without Korean letters leaves them to ours; the other Korean faces are a little wider, and so are most Latin ones.
  return HANGUL.test(c) ? (KOREAN.test(first) ? 0.93 : 0.87) : Math.min(1, width * 1.06); // 출처: advance widths of Noto Sans KR and Inter, rounded
}
export const wordsWidth = (text: string, size: number, face: Lettering = {}): number => [...text].reduce((sum, c) => sum + letterWidth(c, face) * size + (face.spacing ?? 0), 0);

/** Numeric figures retain their full precision in a scrollable place instead of growing into neighboring layers. */
export const isLongFigure = (text: string, width: number, size: number, face: Lettering = {}): boolean =>
  /^(?=.*\d)[\d\s.,+−\-%$€£₩]+$/u.test(text) && !/[\r\n]/u.test(text) && wordsWidth(text, size, face) > width;

/** Lines as they are drawn: between words, spaces inside a line kept. `letters` also breaks a word that is longer than the whole line. */
export function wrapText(text: string, width: number, size: number, face: Lettering = {}, letters = false): string[] {
  const out: string[] = [], room = width + size * 0.05; // not-policy: a hair of difference between two programs is no new line
  for (const line of text.replace(/\t/gu, '    ').split('\n')) {
    let now = '', used = 0;
    for (const word of line.split(/(\s+)/u)) {
      const w = wordsWidth(word, size, face);
      if (now.trim() && used + w > room && word.trim()) { out.push(now.trimEnd()); now = ''; used = 0; }
      if (letters && w > room && word.trim()) {
        for (const c of word) { const one = wordsWidth(c, size, face); if (now && used + one > room) { out.push(now); now = ''; used = 0; } now += c; used += one; }
      } else { now += word; used += w; }
    }
    out.push(now.trimEnd());
  }
  return out;
}

const guessed = (c: string): number => (/[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\uff00-\uff60]|\p{Extended_Pictographic}/u.test(c) ? 1 : c === ' ' ? 0.28 : /[A-Z0-9mwMW@%]/u.test(c) ? 0.64 : 0.52); // 출처: the widths older drawings were made with
/** The lines of an older drawing, as the person saw and left them. */
function linesOfBefore(text: string, width: number, size: number): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    let now = '', used = 0;
    for (const word of line.split(/(\s+)/u)) {
      const w = [...word].reduce((sum, c) => sum + guessed(c), 0) * size;
      if (now.trim() && used + w > width) { out.push(now.trimEnd()); now = word.trimStart(); used = now ? w : 0; } else { now += word; used += w; }
    }
    out.push(now.trimEnd());
  }
  return out;
}
/** The lines a layer is drawn with; `width` is the room between its paddings. */
export const linesOf = (layer: DesignLayer, words: string, width: number, size: number, face: Lettering = {}): string[] => (layer.measured ? wrapText(words, width, size, face, layer.kind === 'text') : linesOfBefore(words, width, size));

/** The faces that stand in when the asked one is not on this device: ours for plain words, a code face for code, a serif only for a serif. */
export function fontStack(family: string): string {
  const own = family.split(',').map((f) => f.trim().replace(/^["']|["']$/gu, '')).filter(Boolean), first = own[0] ?? 'Pretendard';
  const rest = MONO.test(first) ? ['JetBrains Mono', 'JetBrainsMono Nerd Font', 'Menlo', 'Consolas', 'Pretendard Variable', 'Pretendard', 'monospace']
    : SERIF.test(first) ? ['Noto Serif KR', 'AppleMyungjo', 'Batang', 'Georgia', 'serif'] : ['Pretendard Variable', 'Pretendard', 'Apple SD Gothic Neo', 'Noto Sans KR', 'Noto Sans CJK KR', 'Malgun Gothic', 'sans-serif'];
  const all = PLAIN.test(first) ? [...own.slice(1), ...rest] : [...own, ...rest];
  return [...new Set(all)].map((f) => (/^[a-z-]+$/u.test(f) ? f : `"${f.replace(/["\\]/gu, '')}"`)).join(', ');
}

/** A drawing joins spaces that stand together; these stay. */
const keepSpaces = (line: string): string => line.replace(/^ +| {2,}/gu, (run) => '\u00a0'.repeat(run.length));

function gradientNode(id: string, g: DesignGradient): DrawNode {
  const a = ((g.angle - 90) * Math.PI) / 180, dx = Math.cos(a) / 2, dy = Math.sin(a) / 2; // 0 = upwards, 90 = to the right, like CSS
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return { tag: 'linearGradient', attrs: { id, x1: r(0.5 - dx), y1: r(0.5 - dy), x2: r(0.5 + dx), y2: r(0.5 + dy) },
    kids: [{ tag: 'stop', attrs: { offset: 0, 'stop-color': g.from } }, { tag: 'stop', attrs: { offset: 1, 'stop-color': g.to } }] };
}

export interface WarpedImage {
  readonly href: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface DrawFrameOptions {
  readonly warped?: ReadonlyMap<string, WarpedImage>;
  readonly skipCorners?: boolean;
}

function drawLayer(board: DesignBoard, layer: DesignLayer, prefix: string, opts?: DrawFrameOptions): DrawNode | null {
  if (layer.hidden || !layer.at) return null;
  if (opts?.skipCorners && layer.kind === 'image' && layer.style?.corners) return null;
  const { x, y, w, h, rotate } = layer.at;
  const v = layerPaint(board, layer), s = layer.style ?? {};
  const gid = `${prefix}-${layer.id}-g`, fid = `${prefix}-${layer.id}-f`, cid = `${prefix}-${layer.id}-c`;
  const kids: DrawNode[] = [];
  if (s.gradient) kids.push(gradientNode(gid, s.gradient));
  const hasFilter = Boolean(s.shadow || (s.blur !== undefined && s.blur > 0));
  if (hasFilter) {
    const filterKids: DrawNode[] = [];
    if (s.blur !== undefined && s.blur > 0) {
      filterKids.push({ tag: 'feGaussianBlur', attrs: { in: 'SourceGraphic', stdDeviation: s.blur / 2, ...(s.shadow ? { result: 'blurred' } : {}) } });
    }
    if (s.shadow) {
      filterKids.push({ tag: 'feDropShadow', attrs: { ...(s.blur !== undefined && s.blur > 0 ? { in: 'blurred' } : {}), dx: s.shadow.x, dy: s.shadow.y, stdDeviation: s.shadow.blur / 2, 'flood-color': s.shadow.colour } });
    }
    kids.push({ tag: 'filter', attrs: { id: fid, x: '-50%', y: '-50%', width: '200%', height: '200%' }, kids: filterKids });
  }
  const fill = s.gradient ? `url(#${gid})` : v.fill ?? null;
  const stroke: Record<string, string | number> = s.stroke ? { stroke: s.stroke, 'stroke-width': s.strokeWidth ?? 1 } : {};
  const bodyKids: DrawNode[] = [];
  if (layer.shape) {
    const [vx, vy, vw, vh] = layer.shape.viewBox;
    bodyKids.push({ tag: 'svg', attrs: { x: 0, y: 0, width: w, height: h, viewBox: `${vx} ${vy} ${vw} ${vh}`, preserveAspectRatio: 'none', overflow: 'visible' },
      kids: layer.shape.paths.map((p): DrawNode => {
        if (p.fill === 'none' && p.stroke) {
          return { tag: 'path', attrs: { d: p.d, fill: 'none', stroke: s.stroke ?? s.fill ?? s.color ?? p.stroke, 'stroke-width': s.strokeWidth ?? p.strokeWidth ?? 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } };
        }
        return { tag: 'path', attrs: { d: p.d, fill: fill ?? p.fill ?? '#1d2751', 'stroke-linejoin': 'round',
          ...(s.stroke ? stroke : p.stroke ? { stroke: p.stroke, 'stroke-width': p.strokeWidth ?? 1 } : {}) } };
      }) });
  } else if (layer.kind === 'image' && layer.imageSrc && s.corners) {
    const warped = opts?.warped?.get(layer.id);
    if (warped) {
      bodyKids.push({
        tag: 'image',
        attrs: { href: warped.href, x: warped.x - x, y: warped.y - y, width: warped.w, height: warped.h, preserveAspectRatio: 'none' },
        ...(s.blend && s.blend !== 'normal' ? { style: { mixBlendMode: s.blend } } : {}),
      });
    } else {
      const localQuad: DesignQuad = [
        { x: s.corners[0].x - x, y: s.corners[0].y - y },
        { x: s.corners[1].x - x, y: s.corners[1].y - y },
        { x: s.corners[2].x - x, y: s.corners[2].y - y },
        { x: s.corners[3].x - x, y: s.corners[3].y - y },
      ];
      const matrix3d = quadMatrix3d(w, h, localQuad);
      if (matrix3d) {
        bodyKids.push({
          tag: 'foreignObject',
          attrs: { x: 0, y: 0, width: w, height: h },
          style: { overflow: 'visible', pointerEvents: 'none' },
          kids: [{
            tag: 'img',
            attrs: { xmlns: 'http://www.w3.org/1999/xhtml', src: layer.imageSrc, alt: layer.name },
            style: {
              display: 'block',
              width: `${w}px`,
              height: `${h}px`,
              maxWidth: 'none',
              objectFit: s.fit === 'contain' ? 'contain' : 'cover',
              transformOrigin: '0 0',
              transform: matrix3d,
              ...(s.blend && s.blend !== 'normal' ? { mixBlendMode: s.blend } : {}),
            },
          }],
        });
      }
    }
  } else if (layer.kind === 'image' && layer.imageSrc) {
    const rx = s.radius ? Math.min(s.radius, w / 2, h / 2) : 0;
    if (rx > 0) {
      kids.push({ tag: 'clipPath', attrs: { id: cid }, kids: [{ tag: 'rect', attrs: { width: w, height: h, rx } }] });
    }
    bodyKids.push({ tag: 'image', attrs: { href: layer.imageSrc, width: w, height: h, preserveAspectRatio: s.fit === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice', ...(rx > 0 ? { 'clip-path': `url(#${cid})` } : {}) } });
  } else {
    if (fill || s.stroke || layer.kind === 'input') {
      bodyKids.push({ tag: 'rect', attrs: { width: w, height: h, rx: Math.min(s.radius ?? (layer.kind === 'button' || layer.kind === 'input' ? 8 : 0), w / 2, h / 2), fill: fill ?? 'none',
        ...(layer.kind === 'input' && !s.stroke ? { stroke: '#d4d4d4', 'stroke-width': 1 } : stroke) } });
    }
    const words = v.text ?? (layer.kind === 'input' && !layer.children?.length ? layer.text : undefined);
    if (words) {
      const middle = layer.kind === 'button', [py, px] = s.padding ?? (layer.kind === 'input' ? [0, 12] : [0, 0]);
      const face: Lettering = { weight: v.fontWeight, family: v.fontFamily, spacing: s.letterSpacing };
      const align = s.align ?? (middle ? 'center' : 'left');
      if (layer.kind === 'text' && isLongFigure(words, w - px * 2, v.fontSize, face)) {
        bodyKids.push({ tag: 'foreignObject', attrs: { x: px, y: py, width: Math.max(0, w - px * 2), height: Math.max(0, h - py * 2) }, kids: [{
          tag: 'div', attrs: { xmlns: 'http://www.w3.org/1999/xhtml', tabIndex: 0, 'aria-label': words, title: 'Scroll to see the full figure' },
          style: { boxSizing: 'border-box', width: '100%', height: '100%', overflow: 'auto', scrollbarWidth: 'none', whiteSpace: 'nowrap', color: v.color, fontFamily: fontStack(v.fontFamily), fontSize: `${v.fontSize}px`, fontWeight: v.fontWeight, lineHeight: `${v.lineHeight}px`, textAlign: align, ...(s.italic ? { fontStyle: 'italic' } : {}), ...(s.letterSpacing ? { letterSpacing: `${s.letterSpacing}px` } : {}) }, text: words,
        }] });
      } else {
        const lines = linesOf(layer, words, w - px * 2, v.fontSize, face), block = lines.length * v.lineHeight, top = middle || layer.kind === 'input' ? (h - block) / 2 : py;
        lines.forEach((line, i) => bodyKids.push({ tag: 'text', text: keepSpaces(line), attrs: { x: align === 'center' ? w / 2 : align === 'right' ? w - px : px, y: Math.round((top + i * v.lineHeight + (v.lineHeight + v.fontSize * 0.7) / 2) * 10) / 10,
          'text-anchor': align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start', fill: v.color, 'font-family': fontStack(v.fontFamily), 'font-size': v.fontSize, 'font-weight': v.fontWeight,
          ...(s.italic ? { 'font-style': 'italic' } : {}), ...(s.letterSpacing !== undefined && s.letterSpacing !== 0 ? { 'letter-spacing': s.letterSpacing } : {}) } }));
      }
    }
  }
  if (hasFilter) kids.push({ tag: 'g', attrs: { filter: `url(#${fid})` }, kids: bodyKids });
  else kids.push(...bodyKids);
  for (const child of layer.children ?? []) { const drawn = drawLayer(board, child, prefix, opts); if (drawn) kids.push(drawn); }
  return { tag: 'g', layerId: layer.id, attrs: { transform: `translate(${x} ${y})${rotate ? ` rotate(${rotate} ${w / 2} ${h / 2})` : ''}`, ...(s.opacity !== undefined && s.opacity < 1 ? { opacity: s.opacity } : {}) }, ...(laidOf(layer)?.printed ? { style: { mixBlendMode: 'multiply' } } : {}), kids };
}

export function drawFrame(board: DesignBoard, frame: DesignFrame, prefix = frame.id, opts?: DrawFrameOptions): DrawNode {
  const kids: DrawNode[] = [];
  if (frame.gradient) kids.push(gradientNode(`${prefix}-ground`, frame.gradient));
  kids.push({ tag: 'rect', attrs: { width: frame.width, height: frame.height, fill: frame.gradient ? `url(#${prefix}-ground)` : frame.fill ?? board.themeTokens['--bg'] ?? '#ffffff' } });
  for (const layer of frame.layers) { const drawn = drawLayer(board, layer, prefix, opts); if (drawn) kids.push(drawn); }
  return { tag: 'svg', attrs: { xmlns: 'http://www.w3.org/2000/svg', width: frame.width, height: frame.height, viewBox: `0 0 ${frame.width} ${frame.height}` }, kids };
}

const esc = (t: string): string => t.replace(/[&<>"']/gu, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export function drawText(node: DrawNode): string {
  const css = node.style ? ` style="${esc(Object.entries(node.style).map(([k, v]) => `${k.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)}:${v}`).join(';'))}"` : '';
  const attrs = Object.entries(node.attrs).map(([k, v]) => ` ${k}="${esc(String(v))}"`).join('') + css + (node.layerId ? ` data-layer-id="${esc(node.layerId)}"` : '');
  return `<${node.tag}${attrs}>${node.text !== undefined ? esc(node.text) : (node.kids ?? []).map(drawText).join('')}</${node.tag}>`;
}
export const frameSvg = (board: DesignBoard, frame: DesignFrame, opts?: DrawFrameOptions): string => drawText(drawFrame(board, frame, frame.id, opts));
