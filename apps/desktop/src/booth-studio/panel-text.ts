import pack from '../../../../graphs/policies/booth-studio-text.yaml';
import type { PanelWords } from './booth-model.js';

export type Alignment = 'left' | 'center' | 'right';
export interface TextPolicy {
  canvasLongPx: number; marginRatio: number; fontMinPx: number; fontMaxPx: number; maxCharacters: number; lineHeight: number;
  letterSpacingEm: number; titleWeight: number; bodyWeight: number; fontLoadTimeoutMs: number; wallAspectThreshold: number;
  colors: string[]; backgrounds: string[]; alignments: Alignment[]; weights: string[];
  defaultColor: string; defaultBackground: string; defaultAlignment: Alignment; defaultWeight: string; fontFamilies: string[];
  /** Words on a floor-standing wall stay above this height (0 = keep them in the middle). */
  clearHeightM: number;
  /** Where the words of a panel stand; a panel that is not named starts at the left. */
  panelAlignment: Readonly<Record<string, Alignment>>;
}
export function parsePanelTextPolicy(raw: unknown): TextPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('booth-studio-text.yaml: expected mapping');
  const r = raw as Record<string, unknown>;
  if (r.version !== 1) throw new Error('booth-studio-text.yaml: invalid version');
  const num = (key: string) => { const v = r[key]; if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`booth-studio-text.yaml: invalid ${key}`); return v; };
  const list = (key: string) => { const v = r[key]; if (!Array.isArray(v) || !v.length || v.some(x => typeof x !== 'string' || !x.trim())) throw new Error(`booth-studio-text.yaml: invalid ${key}`); return v as string[]; };
  const def = (key: string, values: string[]) => { const v = r[key]; if (typeof v !== 'string' || !values.includes(v)) throw new Error(`booth-studio-text.yaml: invalid ${key}`); return v; };
  const colors = list('colors'), backgrounds = list('backgrounds'), alignments = list('alignments'), weights = list('weights');
  if ([...colors, ...backgrounds].some(x => !/^#[0-9a-f]{6}$/i.test(x)) || alignments.some(x => !['left', 'center', 'right'].includes(x)) || weights.some(x => !['normal', 'bold'].includes(x))) throw new Error('booth-studio-text.yaml: invalid allowed values');
  const p: TextPolicy = { canvasLongPx: num('canvas_long_px'), marginRatio: num('margin_ratio'), fontMinPx: num('font_min_px'), fontMaxPx: num('font_max_px'), maxCharacters: num('max_characters'), lineHeight: num('line_height'), letterSpacingEm: Number(r.letter_spacing_em), titleWeight: num('title_weight'), bodyWeight: num('body_weight'), fontLoadTimeoutMs: num('font_load_timeout_ms'), wallAspectThreshold: num('wall_aspect_threshold'), colors, backgrounds, alignments: alignments as Alignment[], weights, defaultColor: def('default_color', colors), defaultBackground: def('default_background', backgrounds), defaultAlignment: def('default_alignment', alignments) as Alignment, defaultWeight: def('default_weight', weights), fontFamilies: list('font_families'), clearHeightM: num('clear_height_m'), panelAlignment: r.panel_alignment as Record<string, Alignment> };
  if (!p.panelAlignment || Object.values(p.panelAlignment).some(x => !alignments.includes(x))) throw new Error('booth-studio-text.yaml: invalid panel_alignment');
  if (!Number.isInteger(p.canvasLongPx) || !Number.isInteger(p.fontMinPx) || !Number.isInteger(p.fontMaxPx) || !Number.isInteger(p.maxCharacters) || p.marginRatio >= 0.5 || p.fontMinPx > p.fontMaxPx || p.lineHeight < 1 || !Number.isFinite(p.letterSpacingEm) || p.letterSpacingEm > 0) throw new Error('booth-studio-text.yaml: invalid ranges');
  return p;
}
const policy = parsePanelTextPolicy(pack);
/** Boards and the counter carry one centred line; walls start at the left margin. */
export const panelAlignment = (kind: string): Alignment => policy.panelAlignment[kind] ?? 'left';

export function panelTextPolicy(): TextPolicy { return policy; }
export interface PanelTextInput { text: string; panelSizeM: readonly [number, number]; color?: string; background?: string; alignment?: string; weight?: string }
export type MeasureText = (text: string, font: string, letterSpacing?: string) => number;
/** Words kept with a picture, laid out for a panel of this size. */
export function layoutPanelWords(words: Pick<PanelWords, 'text'> & Partial<Pick<PanelWords, 'color' | 'background' | 'alignment' | 'weight' | 'fontMaxPx'>>, size: readonly [number, number], measure: MeasureText): PanelTextResult {
  const { fontMaxPx, color, background, ...input } = words;
  const layout = layoutPanelText({ ...input, panelSizeM: size }, measure, fontMaxPx ? { ...policy, fontMaxPx } : policy);
  // The colours of a concept or a brand are not among the ones offered for typing.
  return layout.ok ? { ...layout, color: color ?? layout.color, background: background ?? layout.background } : layout;
}
export interface TextLine { text: string; x: number; y: number; width: number }
export interface TextLayout { ok: true; reason: null; status: string; notes: string[]; width: number; height: number; marginX: number; marginY: number; fontSize: number; font: string; color: string; background: string; alignment: Alignment; weight: string; letterSpacing: string; lines: TextLine[] }
export interface TextRefusal { ok: false; reason: string; status: string; notes: string[] }
export type PanelTextResult = TextLayout | TextRefusal;
export interface TextContext { fillStyle: string; font: string; textAlign: string; textBaseline: string; letterSpacing?: string; fillRect(x: number, y: number, width: number, height: number): void; fillText(text: string, x: number, y: number): void }

/** How much of a panel, from its top, may hold words: all of it, or the part a standing product does not hide. */
export function wordsShare(heightM: number, p: TextPolicy = policy): number {
  const above = heightM - p.clearHeightM;
  return p.clearHeightM > 0 && above >= p.clearHeightM / 4 ? above / heightM : 1;
}

export function layoutPanelText(input: PanelTextInput, measure: MeasureText, p: TextPolicy = policy): PanelTextResult {
  const notes: string[] = [];
  const refuse = (reason: string, status: string): TextRefusal => ({ ok: false, reason, status, notes });
  if (typeof input.text !== 'string' || !input.text.trim()) return refuse('empty', 'Enter text for the panel.');
  if (Array.from(input.text).length > p.maxCharacters) return refuse('too-long', 'Text exceeds the character limit.');
  const [w, h] = input.panelSizeM;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return refuse('invalid-size', 'Enter a valid panel size.');
  const width = Math.round(p.canvasLongPx * (w / Math.max(w, h))), height = Math.round(p.canvasLongPx * (h / Math.max(w, h)));
  const marginX = width * p.marginRatio, marginY = height * p.marginRatio, availableWidth = width - 2 * marginX, availableHeight = height - 2 * marginY;
  const choose = (v: string | undefined, allowed: string[], fallback: string, name: string): string => { if (v === undefined) return fallback; if (allowed.includes(v)) return v; notes.push(`${name}-defaulted`); return fallback; };
  const color = choose(input.color, p.colors, p.defaultColor, 'color'), background = choose(input.background, p.backgrounds, p.defaultBackground, 'background');
  const alignment = choose(input.alignment, p.alignments, p.defaultAlignment, 'alignment') as Alignment, weight = choose(input.weight, p.weights, p.defaultWeight, 'weight');
  const fontFor = (size: number) => `${weight === 'bold' ? p.titleWeight : p.bodyWeight} ${size}px ${p.fontFamilies.map(x => x === 'sans-serif' ? x : `'${x.replace(/['\\]/g, '\\$&')}'`).join(', ')}`;
  let fontSize = Math.min(p.fontMaxPx, Math.floor(availableHeight / p.lineHeight));
  if (fontSize < p.fontMinPx || availableWidth <= 0) return refuse('panel-too-small', 'Panel is too small for text.');
  const text = input.text.trim().replace(/\s+/gu, ' ');
  const measured = (s: string, size: number) => measure(s, fontFor(size), `${p.letterSpacingEm}em`);
  const validWidth = (n: number) => Number.isFinite(n) && n >= 0 && n <= availableWidth;
  while (fontSize > p.fontMinPx && !validWidth(measured(text, fontSize))) fontSize--;
  const font = fontFor(fontSize), maxLines = Math.floor(availableHeight / (fontSize * p.lineHeight));
  const fits = (s: string) => validWidth(measured(s, fontSize));
  const lines: string[] = [];
  if (fits(text)) lines.push(text);
  else {
    let current = '';
    for (const word of text.split(' ')) {
      const candidate = current ? `${current} ${word}` : word;
      if (fits(candidate)) { current = candidate; continue; }
      if (current) { lines.push(current); current = ''; }
      for (const char of Array.from(word)) {
        if (fits(current + char)) current += char;
        else { if (current) lines.push(current); current = char; }
      }
    }
    if (current) lines.push(current);
    if (lines.some(s => !fits(s))) return refuse('panel-too-small', 'Panel is too small for text.');
    if (lines.length > maxLines) {
      if (!fits('…')) return refuse('panel-too-small', 'Panel is too small for text.');
      lines.length = maxLines;
      let last = lines[maxLines - 1] ?? '';
      while (last && !fits(last + '…')) last = Array.from(last).slice(0, -1).join('');
      lines[maxLines - 1] = last + '…';
      notes.push('shortened');
    }
  }
  const lineHeight = fontSize * p.lineHeight;
  const x = alignment === 'left' ? marginX : alignment === 'right' ? width - marginX : width / 2;
  const block = lines.length * lineHeight, share = height * wordsShare(h, p);
  // The middle of the free part. A long text grows down from the top margin and never leaves the panel.
  const top = share < height ? Math.max(marginY, (marginY + share - block) / 2) : (height - block) / 2;
  const startY = top + lineHeight / 2;
  return { ok: true, reason: null, status: 'Panel text ready.', notes, width, height, marginX, marginY, fontSize, font, color, background, alignment, weight, letterSpacing: `${p.letterSpacingEm}em`, lines: lines.map((s, i) => ({ text: s, x, y: startY + i * lineHeight, width: measured(s, fontSize) })) };
}
export function drawPanelText(ctx: TextContext, layout: TextLayout): void {
  ctx.fillStyle = layout.background; ctx.fillRect(0, 0, layout.width, layout.height);
  ctx.fillStyle = layout.color; ctx.font = layout.font; ctx.textAlign = layout.alignment; ctx.textBaseline = 'middle'; ctx.letterSpacing = layout.letterSpacing;
  for (const line of layout.lines) ctx.fillText(line.text, line.x, line.y);
}
export function handlePanelTextEvent(event: { type: 'booth.panel-text.requested'; panelId: string; input: PanelTextInput }, deps: { measure: MeasureText; ctx: TextContext; policy?: TextPolicy }): PanelTextResult & { fileName?: string } {
  const result = layoutPanelText(event.input, deps.measure, deps.policy);
  if (!result.ok) return result;
  drawPanelText(deps.ctx, result);
  return { ...result, fileName: `${event.panelId}-text.png` };
}
