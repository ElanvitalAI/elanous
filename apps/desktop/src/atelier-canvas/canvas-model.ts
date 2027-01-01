import policy from '../../../../graphs/policies/atelier-canvas.yaml';
import studio from '../../../../graphs/policies/studio-mcp.yaml';
import { approveAtelierReference, revokeAtelierReference, type AtelierReference } from '../../../../src/design/approved-references.js';
import { isStyleKitUse, type StyleKitUse } from '../../../../src/design/style-kit-by-use.js';
import { resolveUseKit } from '../booth-studio/brand-kit.js';

export const canvasPanelKinds: readonly string[] = studio.app_bridge.panels;

export type Kind = 'prompt' | 'image' | 'gen3d' | 'placement' | 'panel' | 'render' | 'video' | 'reference';
type Edge = [string, string];
type Template = { id: string; kind: Kind; command?: string; x: number; y: number };
export interface ReferenceStyleRow {
  readonly property: string;
  readonly value: string;
  readonly token: string | null;
  readonly deltaE?: number;
}
export interface ReferenceCapture {
  readonly selector: string;
  readonly url: string;
  readonly title?: string;
  readonly styleRows: readonly ReferenceStyleRow[];
  readonly screenshotPath?: string;
  readonly preview?: string;
}
export type Output = {
  requestId?: string;
  path?: string;
  preview?: string;
  prompt?: string;
  left?: string;
  panelText?: string;
  panelKind?: string;
  recovered?: boolean;
  selector?: string;
  url?: string;
  title?: string;
  styleRows?: readonly ReferenceStyleRow[];
  references?: readonly AtelierReference[];
};
export interface Card extends Template {
  state: 'empty' | 'queued' | 'running' | 'done' | 'failed' | 'recoverable' | 'recovering' | 'expired' | 'exhausted' | 'unsupported' | 'stopped' | 'pending';
  progress: number;
  output?: Output;
  reason?: string;
  engine: 'seat' | 'own-key' | 'subscription';
}
export interface Canvas {
  cards: Card[];
  edges: Edge[];
  selected: string;
  history: string[];
  prompt: string;
  panelText: string;
  panelKind: string;
  styleKitUse?: StyleKitUse;
  styleTokens?: Readonly<Record<string, string>>;
  spaceId?: string;
  projectRoot?: string;
  photo?: Output;
  busy: boolean;
}
export function createCanvas(): Canvas {
  if (policy.concurrency !== 1) throw new Error('Unsupported canvas concurrency');
  const defaultPanelKind = canvasPanelKinds[0];
  if (!defaultPanelKind) throw new Error('Unsupported canvas panel kinds');
  const cards = (policy.cards as Template[]).map((item): Card => ({
    ...item, state: policy.pending.includes(item.kind) ? 'pending' : 'empty',
    progress: 0, engine: 'seat',
  }));
  return {
    cards,
    edges: structuredClone(policy.edges),
    selected: cards[0].id,
    history: [],
    prompt: '',
    panelText: '',
    panelKind: defaultPanelKind,
    busy: false,
  };
}

export function hasRecovery(card: Card) {
  return (card.kind === 'video' || card.kind === 'gen3d') && !!card.output?.requestId;
}

export function plan(model: Canvas, selectedOnly = false, onRecovery?: (card: Card) => void): Card[] {
  const result: Card[] = [];
  const seen = new Set<string>();
  const visiting = new Set<string>();
  function visit(card: Card) {
    if (visiting.has(card.id)) throw new Error('Canvas cycle');
    // The full plan also invalidates descendants after an upstream selection runs.
    if (seen.has(card.id) || card.state === 'pending' || card.kind === 'reference') return;
    if (hasRecovery(card)) {
      seen.add(card.id);
      return onRecovery?.(card);
    }
    visiting.add(card.id);
    for (const [from, to] of model.edges) {
      if (to !== card.id) continue;
      const parent = model.cards.find(c => c.id === from)!;
      if (!selectedOnly || parent.state !== 'done') visit(parent);
    }
    visiting.delete(card.id);
    seen.add(card.id);
    result.push(card);
  }
  for (const card of model.cards) if (!selectedOnly || card.id === model.selected) visit(card);
  return result;
}

export function layout(model: Canvas) {
  return JSON.stringify({ positions: model.cards.map(({ id, x, y }) => ({ id, x, y })), edges: model.edges });
}
export function restore(model: Canvas, json: string) {
  const { positions, edges } = JSON.parse(json);
  const next = model.cards.map(card => {
    const point = positions.find((p: Template) => p.id === card.id);
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) throw new Error('Invalid position');
    return { ...card, x: point.x, y: point.y };
  });
  const valid = (policy.edges as Edge[]).filter(([a, b]) =>
    edges.some(([from, to]: Edge) => a === from && b === to));
  if (valid.length !== edges.length) throw new Error('Invalid edge');
  model.cards = next;
  model.edges = valid;
}
export function move(model: Canvas, id: string, x: number, y: number) {
  const card = model.cards.find(c => c.id === id);
  if (!card || !Number.isFinite(x) || !Number.isFinite(y) || (card.x === x && card.y === y)) return;
  model.history.push(layout(model));
  Object.assign(card, { x, y });
}
export function disconnect(model: Canvas, from: string, to: string) {
  const edges = model.edges.filter(([a, b]) => a !== from || b !== to);
  if (edges.length === model.edges.length) return;
  model.history.push(layout(model));
  model.edges = edges;
}
export function undo(model: Canvas) {
  const last = model.history.pop();
  if (last) restore(model, last);
}
export function input(model: Canvas, prompt: string, photo?: Output) {
  if (model.busy) return;
  model.prompt = prompt;
  model.photo = photo;
  for (const card of model.cards) {
    if (card.state !== 'pending' && card.kind !== 'reference' && !hasRecovery(card)) {
      Object.assign(card, { state: 'empty', progress: 0, output: undefined, reason: undefined });
    }
  }
}
export function styleKitInput(model: Canvas, use: string): boolean {
  if (model.busy || !isStyleKitUse(use)) return false;
  model.styleKitUse = use;
  model.styleTokens = resolveUseKit({ use }).tokens;
  return true;
}

export function workspaceScope(model: Canvas, spaceId: string, projectRoot: string): void {
  if (model.busy) return;
  model.spaceId = spaceId;
  model.projectRoot = projectRoot;
}

export function approveTakeReference(model: Canvas, cardId: string, at = new Date().toISOString()): boolean {
  if (!model.spaceId || !model.projectRoot || !model.styleKitUse) return false;
  const card = model.cards.find(c => c.id === cardId);
  if (!card || card.state !== 'done' || !card.output) return false;
  const preview = card.output.preview ?? card.output.prompt ?? card.id;
  approveAtelierReference(
    { spaceId: model.spaceId, projectRoot: model.projectRoot },
    card.id,
    model.styleKitUse,
    preview,
    at,
    card.output.path,
  );
  return true;
}

export function revokeTakeReference(model: Canvas, cardId: string): boolean {
  if (!model.spaceId || !model.projectRoot || !model.styleKitUse) return false;
  revokeAtelierReference({ spaceId: model.spaceId, projectRoot: model.projectRoot }, cardId, model.styleKitUse);
  return true;
}

export function panelInput(model: Canvas, next: { text?: string; kind?: string }): boolean {
  if (model.busy) return false;
  if (next.text !== undefined && next.text.length > studio.app_bridge.max_text_length) return false;
  if (next.kind !== undefined && !canvasPanelKinds.includes(next.kind)) return false;
  const changed = (next.text !== undefined && next.text !== model.panelText)
    || (next.kind !== undefined && next.kind !== model.panelKind);
  if (next.text !== undefined) model.panelText = next.text;
  if (next.kind !== undefined) model.panelKind = next.kind;
  if (changed) {
    const stale = new Set(model.cards.filter(c => c.kind === 'panel').map(c => c.id));
    for (const card of plan(model)) {
      if (stale.has(card.id) || model.edges.some(([a, b]) => stale.has(a) && b === card.id)) {
        stale.add(card.id);
        if (card.state !== 'pending' && card.kind !== 'reference' && !hasRecovery(card)) {
          Object.assign(card, { state: 'empty', progress: 0, output: undefined, reason: undefined });
        }
      }
    }
  }
  return true;
}
export function ready(model: Canvas) {
  return !model.busy && !!(model.prompt.trim() || model.photo);
}
export function captureReference(model: Canvas, capture: ReferenceCapture): Card | null {
  if (model.busy || !capture.selector.trim() || !capture.url.trim()) return null;
  const index = model.cards.filter(c => c.kind === 'reference').length;
  const origin = policy.cards[0] as Template;
  const tail = policy.cards[policy.cards.length - 1] as Template;
  const card: Card = {
    id: `reference-${index + 1}`,
    kind: 'reference',
    x: origin.x,
    y: tail.y + index * (policy.card_height + 24),
    state: 'done',
    progress: 1,
    engine: 'seat',
    output: {
      selector: capture.selector,
      url: capture.url,
      ...(capture.title ? { title: capture.title } : {}),
      styleRows: capture.styleRows.map(row => ({ ...row })),
      ...(capture.screenshotPath ? { path: capture.screenshotPath } : {}),
      ...(capture.preview ? { preview: capture.preview } : {}),
    },
  };
  model.cards.push(card);
  model.selected = card.id;
  return card;
}
