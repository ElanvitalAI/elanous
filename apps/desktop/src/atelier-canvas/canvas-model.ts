import policy from '../../../../graphs/policies/atelier-canvas.yaml';
import studio from '../../../../graphs/policies/studio-mcp.yaml';

export const canvasPanelKinds: readonly string[] = studio.app_bridge.panels;

export type Kind = 'prompt' | 'image' | 'gen3d' | 'placement' | 'panel' | 'render' | 'video';
type Edge = [string, string];
type Template = { id: string; kind: Kind; command?: string; x: number; y: number };
export type Output = { requestId?: string; path?: string; preview?: string; prompt?: string; left?: string; panelText?: string; panelKind?: string; recovered?: boolean };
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
    if (seen.has(card.id) || card.state === 'pending') return;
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
    if (card.state !== 'pending' && !hasRecovery(card)) {
      Object.assign(card, { state: 'empty', progress: 0, output: undefined, reason: undefined });
    }
  }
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
        if (card.state !== 'pending' && !hasRecovery(card)) {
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
