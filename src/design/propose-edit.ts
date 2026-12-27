import { validateDesignLayerStyle, type DesignBoard, type DesignLayer } from './design-model';
import { applyLayerStyleEdit, DESIGN_PREVIEW_TEXT_COLOR, findDesignLayer, type LayerStyleEdit } from './layer-style-edit';
import { contrastRatio, type Rgb255 } from './web-contrast';

export interface ProposedEdit { layerId: string; property: string; before: string | number | null; after: string | number }
type Proposal = { ok: true; edits: ProposedEdit[] } | { ok: false; why: string };
type Contrast = { ratio: number | null; passes: boolean; line: string };

/** A colour a model may answer by name instead of HEX. */
const COLOUR_NAMES: Readonly<Record<string, string>> = {
  black: '#000000', white: '#FFFFFF', gray: '#6B7280', grey: '#6B7280', red: '#DC2626', orange: '#EA580C', yellow: '#CA8A04', green: '#16A34A',
  blue: '#2563EB', navy: '#1E3A8A', purple: '#7C3AED', pink: '#DB2777', brown: '#92400E', beige: '#F5F5DC', teal: '#0D9488',
  검정: '#000000', 하양: '#FFFFFF', 흰색: '#FFFFFF', 회색: '#6B7280', 빨강: '#DC2626', 주황: '#EA580C', 노랑: '#CA8A04', 초록: '#16A34A',
  파랑: '#2563EB', 남색: '#1E3A8A', 보라: '#7C3AED', 분홍: '#DB2777', 갈색: '#92400E',
};
const EDITABLE = ['fill', 'color', 'radius', 'font', 'variant'] as const;

/** Models wrap JSON in a code fence now and then. */
export function answerJson(raw: string): unknown {
  return JSON.parse(raw.trim().replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/u, ''));
}

/** Validate the complete response before exposing any edits. */
export function parseProposal(raw: string, board: DesignBoard, frameId: string): Proposal {
  const frame = board.frames.find((f) => f.id === frameId);
  if (!frame) return { ok: false, why: 'Frame not found' };
  let answer: unknown;
  try { answer = answerJson(raw); } catch { return { ok: false, why: 'Invalid proposal JSON' }; }
  const entries = (answer && typeof answer === 'object' && !Array.isArray(answer)) ? (answer as Record<string, unknown>).edits : null;
  if (!Array.isArray(entries) || entries.length === 0) return { ok: false, why: 'No edits proposed' };
  const edits: ProposedEdit[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { ok: false, why: 'Invalid edit' };
    const { layerId, property, value: said } = entry as Record<string, unknown>;
    const value = (property === 'fill' || property === 'color') && typeof said === 'string' ? COLOUR_NAMES[said.trim().toLowerCase()] ?? said.trim() : said;
    if (typeof layerId !== 'string' || typeof property !== 'string') return { ok: false, why: 'Invalid edit' };
    const layer = findDesignLayer(frame.layers, layerId);
    if (!layer) return { ok: false, why: 'Layer is not in this frame' };
    // Padding is a tuple and cannot be represented by ProposedEdit's scalar contract.
    if (!(EDITABLE as readonly string[]).includes(property) || (typeof value !== 'string' && typeof value !== 'number')) return { ok: false, why: 'Unsupported style value' };
    const errors: string[] = [];
    const style = validateDesignLayerStyle({ [property]: value }, 'style', errors);
    if (errors.length || !style) return { ok: false, why: errors.join('; ') || 'Invalid style' };
    const key = `${layerId}\u0000${property}`;
    if (seen.has(key)) return { ok: false, why: 'Duplicate edit' };
    seen.add(key);
    const prop = property as typeof EDITABLE[number];
    edits.push({ layerId, property, before: layer.style?.[prop] ?? null, after: style[prop]! });
  }
  return { ok: true, edits };
}

/** Revalidate the whole preview against the current frame and values before changing anything. */
export function applyProposedEdits(board: DesignBoard, frameId: string, edits: ProposedEdit[], updatedAt: string): { ok: true; board: DesignBoard } | { ok: false; why: string } {
  const parsed = parseProposal(JSON.stringify({ edits: edits.map(({ layerId, property, after }) => ({ layerId, property, value: after })) }), board, frameId);
  if (!parsed.ok) return parsed;
  if (parsed.edits.some((edit, i) => edit.before !== edits[i]?.before || edit.after !== edits[i]?.after)) return { ok: false, why: 'The board changed; request a new preview' };
  let next = board;
  for (const edit of parsed.edits) {
    const change = edit.property === 'fill' || edit.property === 'color' ? { prop: edit.property, hex: edit.after as string } : { prop: edit.property, value: edit.after };
    const result = applyLayerStyleEdit(next, frameId, edit.layerId, change as LayerStyleEdit, updatedAt);
    if (!result.ok) return { ok: false, why: result.reason };
    next = result.value;
  }
  return { ok: true, board: next };
}

function rgb(hex: string | undefined): Rgb255 | null {
  if (!hex || !/^#(?:[\da-f]{3}|[\da-f]{6})$/iu.test(hex)) return null;
  let s = hex.slice(1);
  if (s.length === 3) s = [...s].map((x) => x + x).join('');
  return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
}

function contrast(board: DesignBoard, frameId: string, edits: ProposedEdit[]): Contrast {
  const frame = board.frames.find((f) => f.id === frameId)!;
  let worst: number | null = null;
  for (const id of new Set(edits.map((e) => e.layerId))) {
    const layer: DesignLayer = findDesignLayer(frame.layers, id)!;
    const changed = (property: string): string | undefined => { const after = edits.find((e) => e.layerId === id && e.property === property)?.after; return typeof after === 'string' ? after : undefined; };
    const onPage = frame.layers.some((l) => l.id === id); // a layer straight on the frame sits on its white page
    const fill = changed('fill') ?? layer.style?.fill ?? (layer.tokenRefs.fill ? board.themeTokens[layer.tokenRefs.fill] : onPage ? '#FFFFFF' : undefined);
    const foreground = changed('color') ?? layer.style?.color ?? (layer.tokenRefs.foreground ? board.themeTokens[layer.tokenRefs.foreground] : DESIGN_PREVIEW_TEXT_COLOR);
    const bg = rgb(fill), fg = rgb(foreground);
    if (!bg || !fg) return { ratio: null, passes: false, line: 'Contrast unavailable: colors could not be resolved' };
    const ratio = contrastRatio(bg, fg);
    worst = worst === null ? ratio : Math.min(worst, ratio);
  }
  if (worst === null) return { ratio: null, passes: false, line: 'Contrast unavailable' };
  const passes = worst >= 4.5;
  return { ratio: worst, passes, line: `${passes ? 'Contrast' : 'Warning: contrast'} ${worst.toFixed(2)}:1${passes ? ' passes' : ' is below 4.5:1'}` };
}

export async function proposeEdit(input: { board: DesignBoard; frameId: string; say: string; layerId?: string }, ask: (system: string, user: string) => Promise<string>): Promise<Proposal & ({ ok: false } | { ok: true; contrast: Contrast })> {
  const frame = input.board.frames.find((f) => f.id === input.frameId);
  if (!frame) return { ok: false, why: 'Frame not found' };
  if (input.layerId !== undefined && !findDesignLayer(frame.layers, input.layerId)) return { ok: false, why: 'Layer not found' };
  if (!input.say.trim()) return { ok: false, why: 'Describe a change' };
  let raw: string;
  try {
    raw = await ask('Return JSON only: {"edits":[{"layerId":"...","property":"color|fill|radius|font|variant","value":...}]}. color is the colour of the text and fill is the background behind it; both are HEX like "#2563EB". radius is a number of pixels. font is text like "Pretendard SemiBold 24". variant is primary, secondary or ghost. Change only what the request asks, in the supplied frame.', JSON.stringify({ request: input.say, frame, ...(input.layerId === undefined ? {} : { targetLayerId: input.layerId }) }));
  } catch { return { ok: false, why: 'Could not get a proposal' }; }
  const parsed = parseProposal(raw, input.board, input.frameId);
  if (parsed.ok && input.layerId !== undefined && parsed.edits.some((edit) => edit.layerId !== input.layerId)) return { ok: false, why: 'Proposal changes another layer' };
  return parsed.ok ? { ...parsed, contrast: contrast(input.board, input.frameId, parsed.edits) } : parsed;
}
