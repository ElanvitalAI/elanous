import { validateDesignLayerStyle, type DesignBoard, type DesignLayer } from './design-model';
import { applyLayerStyleEdit, findDesignLayer, type LayerStyleEdit } from './layer-style-edit';
import { contrastRatio, type Rgb255 } from './web-contrast';

export interface ProposedEdit { layerId: string; property: string; before: string | number | null; after: string | number }
type Proposal = { ok: true; edits: ProposedEdit[] } | { ok: false; why: string };
type Contrast = { ratio: number | null; passes: boolean; line: string };

/** Validate the complete response before exposing any edits. */
export function parseProposal(raw: string, board: DesignBoard, frameId: string): Proposal {
  const frame = board.frames.find((f) => f.id === frameId);
  if (!frame) return { ok: false, why: 'Frame not found' };
  let answer: unknown;
  try { answer = JSON.parse(raw); } catch { return { ok: false, why: 'Invalid proposal JSON' }; }
  const entries = (answer && typeof answer === 'object' && !Array.isArray(answer)) ? (answer as Record<string, unknown>).edits : null;
  if (!Array.isArray(entries) || entries.length === 0) return { ok: false, why: 'No edits proposed' };
  const edits: ProposedEdit[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { ok: false, why: 'Invalid edit' };
    const { layerId, property, value } = entry as Record<string, unknown>;
    if (typeof layerId !== 'string' || typeof property !== 'string') return { ok: false, why: 'Invalid edit' };
    const layer = findDesignLayer(frame.layers, layerId);
    if (!layer) return { ok: false, why: 'Layer is not in this frame' };
    // Padding is a tuple and cannot be represented by ProposedEdit's scalar contract.
    if (!['fill', 'radius', 'font', 'variant'].includes(property) || (typeof value !== 'string' && typeof value !== 'number')) return { ok: false, why: 'Unsupported style value' };
    const errors: string[] = [];
    const style = validateDesignLayerStyle({ [property]: value }, 'style', errors);
    if (errors.length || !style) return { ok: false, why: errors.join('; ') || 'Invalid style' };
    const key = `${layerId}\u0000${property}`;
    if (seen.has(key)) return { ok: false, why: 'Duplicate edit' };
    seen.add(key);
    const prop = property as 'fill' | 'radius' | 'font' | 'variant';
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
    const change = edit.property === 'fill' ? { prop: 'fill', hex: edit.after as string } : { prop: edit.property, value: edit.after };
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
    const changedFill = edits.find((e) => e.layerId === id && e.property === 'fill')?.after;
    const fill = typeof changedFill === 'string' ? changedFill : layer.style?.fill ?? board.themeTokens[layer.tokenRefs.fill];
    const foreground = board.themeTokens[layer.tokenRefs.foreground];
    const bg = rgb(fill), fg = rgb(foreground);
    if (!bg || !fg) return { ratio: null, passes: false, line: 'Contrast unavailable: colors could not be resolved' };
    const ratio = contrastRatio(bg, fg);
    worst = worst === null ? ratio : Math.min(worst, ratio);
  }
  if (worst === null) return { ratio: null, passes: false, line: 'Contrast unavailable' };
  const passes = worst >= 4.5;
  return { ratio: worst, passes, line: `${passes ? 'Contrast' : 'Warning: contrast'} ${worst.toFixed(2)}:1${passes ? ' passes' : ' is below 4.5:1'}` };
}

export async function proposeEdit(input: { board: DesignBoard; frameId: string; say: string }, ask: (system: string, user: string) => Promise<string>): Promise<Proposal & ({ ok: false } | { ok: true; contrast: Contrast })> {
  const frame = input.board.frames.find((f) => f.id === input.frameId);
  if (!frame) return { ok: false, why: 'Frame not found' };
  if (!input.say.trim()) return { ok: false, why: 'Describe a change' };
  let raw: string;
  try {
    raw = await ask('Return JSON only: {"edits":[{"layerId":"...","property":"radius|fill|font|variant","value":...}]}. Use only the supplied frame and valid style values.', JSON.stringify({ request: input.say, frame }));
  } catch { return { ok: false, why: 'Could not get a proposal' }; }
  const parsed = parseProposal(raw, input.board, input.frameId);
  return parsed.ok ? { ...parsed, contrast: contrast(input.board, input.frameId, parsed.edits) } : parsed;
}
