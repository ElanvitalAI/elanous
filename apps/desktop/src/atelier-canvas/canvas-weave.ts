import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import policy from '../../../../graphs/policies/atelier-canvas.yaml';
import studio from '../../../../graphs/policies/studio-mcp.yaml';
import { GRAPH_LAYOUT_API_VERSION, parseGraphLayoutYaml, stringifyGraphLayoutYaml } from '../../../../src/graph-v2/layout-file.js';
import { studioContractId } from '../../../../src/kit/studio-mcp/weave-contract.js';
import { canvasPanelKinds, createCanvas, plan, restore, type Canvas, type Card } from './canvas-model.js';

const apiVersion = 'elanous.dev/graph/v2';
const { weave } = policy;
const [done, failed] = weave.terminal;
const template = createCanvas();
const prompt = template.cards.find(c => c.kind === 'prompt')!;
type Header = { id: string; purpose: string };
type Node = { id: string; type: string; requires: string; with?: Record<string, unknown> };
type WeaveCard = Card & { external?: string };
// Keep foreign arguments in main, outside the enumerable renderer snapshot.
const foreignArgs = Symbol('foreignArgs');
type Opened = Canvas & { warning?: 'weaveLayout'; [foreignArgs]?: Map<string, Node['with']> };
const bad = { refused: 'weaveBad' } as const;
const cut = { refused: 'weaveCut' } as const;

function bindingSource(parent: string, fromInput = false) {
  return parent === prompt.id ? '$input' : fromInput ? '$input.' + parent : '$' + parent + '.result';
}

function rewriteBindingSource(value: unknown, from: string, to: string): unknown {
  if (typeof value === 'string') {
    if (value === from) return to;
    if (value.startsWith(from + '.')) return to + value.slice(from.length);
    return value;
  }
  if (Array.isArray(value)) return value.map(item => rewriteBindingSource(item, from, to));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewriteBindingSource(v, from, to)]));
  }
  return value;
}

function nodeFor(card: Card, parent: string, fromInput = false): Node {
  const { bind } = card as Card & { bind: Record<string, string> };
  const source = bindingSource(parent, fromInput);
  return {
    id: card.id, type: weave.node_type, requires: studioContractId(card.command!),
    with: Object.fromEntries(Object.entries(bind).map(([arg, field]) => [
      arg,
      field.startsWith('input.') ? '$' + field : source + '.' + field,
    ])),
  };
}

// Default graphs retain the run-time binding. Persist an explicit selection only.
function savedNode(card: Card, parent: string, kind: string) {
  const node = nodeFor(card, parent);
  if (card.kind === 'panel' && kind !== template.panelKind) node.with!.panel = kind;
  return node;
}

function edge(from: string, ok: string) {
  return { from, on: 'outcome', map: { ok, fail: failed } };
}

// Follow wires, never array order. A disconnected card, branch or cycle cannot be saved.
function chain(model: Canvas) {
  const order: Card[] = [];
  const remaining = new Map(model.cards.map(c => [c.id, c]));
  let current = remaining.get(prompt.id);
  while (current) {
    order.push(current);
    const id = current.id;
    remaining.delete(id);
    const next = model.edges.find(([from]) => from === id);
    current = next && remaining.get(next[1]);
  }
  if (order.length !== model.cards.length || order.length !== model.edges.length + 1) return;
  return order;
}

function graphYaml(id: string, purpose: string, nodes: Node[]) {
  return stringify({
    apiVersion, graph: { id, version: weave.version, layer: 'flow', purpose },
    entry: nodes[0].id, nodes, edges: nodes.map((node, i) => edge(node.id, nodes[i + 1]?.id ?? done)),
    terminal: weave.terminal,
  });
}

// Run-only input carries prior artifacts. It never enters the saved graph or layout.
export function canvasRunDocument(model: Canvas, { selectedOnly = false } = {}) {
  const input: Record<string, unknown> = { prompt: model.prompt, ...(model.styleKitUse ? { style_kit_use: model.styleKitUse, style_kit_tokens: model.styleTokens } : {}) };
  const image = model.cards.find(card => card.kind === 'image');
  if (model.photo?.path && image) {
    input.photo = model.photo;
    input[image.id] = { png_path: model.photo.path };
  }
  const cards = plan(model, selectedOnly).filter(card =>
    card.command && !(card === image && model.photo?.path));
  if (cards.some(card => card.kind === 'panel')) {
    input.panel_text = model.panelText;
    input.panel_kind = model.panelKind;
  }
  const included = new Set(cards.map(card => card.id));
  const nodes = cards.map(card => {
    const parentId = model.edges.find(([, to]) => to === card.id)?.[0]
      ?? policy.edges.find(([, to]: string[]) => to === card.id)?.[0] ?? prompt.id;
    const external = !included.has(parentId);
    if (external && parentId !== prompt.id && !Object.hasOwn(input, parentId)) {
      const output = model.cards.find(c => c.id === parentId)?.output;
      const field = policy.cards.find((c: Card) => c.id === parentId)?.output;
      input[parentId] = field && output?.path ? { ...output, [field]: output.path } : output;
    }
    const node = nodeFor(card, parentId, external);
    if (card.kind === 'panel' && model.styleKitUse) node.with!.style_kit_use = '$input.style_kit_use';
    return node;
  });
  return { yaml: nodes.length ? graphYaml(weave.default_id, weave.default_id, nodes) : '', input };
}

export function canvasRunWeave(model: Opened, header: Header) {
  const order = chain(model);
  if (!order || order.length < template.cards.length) return cut;
  const id = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(header.id) ? header.id : header.id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || weave.default_id;
  const imageCard = order[1] as WeaveCard | undefined;
  const skipImage = Boolean(model.photo?.path && imageCard?.kind === 'image' && !imageCard.external);
  const startIndex = skipImage ? 2 : 1;
  const skippedFrom = skipImage && imageCard ? bindingSource(imageCard.id, false) : undefined;
  const skippedTo = skipImage && imageCard ? bindingSource(imageCard.id, true) : undefined;
  const nodes = order.slice(startIndex).map((card: WeaveCard, idx) => {
    const parent = order[startIndex + idx - 1]!;
    if (!card.external) {
      const node = nodeFor(card, parent.id, Boolean(skipImage && imageCard && parent.id === imageCard.id));
      if (card.kind === 'panel' && model.panelKind !== template.panelKind) node.with!.panel = model.panelKind;
      if (card.kind === 'panel' && model.styleKitUse) node.with!.style_kit_use = '$input.style_kit_use';
      return node;
    }
    const rawWith = model[foreignArgs]?.get(card.id);
    const rewrittenWith = skippedFrom && skippedTo && rawWith !== undefined
      ? rewriteBindingSource(rawWith, skippedFrom, skippedTo) as Node['with']
      : rawWith;
    return { id: card.id, type: weave.node_type, requires: card.external, with: rewrittenWith };
  });
  const input: Record<string, unknown> = { prompt: model.prompt, ...(model.styleKitUse ? { style_kit_use: model.styleKitUse, style_kit_tokens: model.styleTokens } : {}) };
  if (skipImage && imageCard && model.photo?.path) {
    input[imageCard.id] = { png_path: model.photo.path };
  }
  if (order.some(c => c.kind === 'panel')) {
    input.panel_text = model.panelText;
    input.panel_kind = model.panelKind;
  }
  return { yaml: graphYaml(id, header.purpose, nodes), input, skipImage };
}

export function canvasToWeave(model: Opened, header: Header) {
  const order = chain(model);
  if (!order || order.length < template.cards.length) return cut;
  const id = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(header.id) ? header.id : header.id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || weave.default_id;
  const nodes = order.slice(1).map((card: WeaveCard, i) =>
    card.external ? { id: card.id, type: weave.node_type, requires: card.external, with: model[foreignArgs]?.get(card.id) }
      : savedNode(card, order[i].id, model.panelKind));
  const yaml = graphYaml(id, header.purpose, nodes);
  const layoutYaml = stringifyGraphLayoutYaml({
    apiVersion: GRAPH_LAYOUT_API_VERSION, graph: id,
    nodes: Object.fromEntries(order.map(({ id, x, y }) => [id, { x, y }])),
  }, order.map(c => c.id));
  return { yaml, layoutYaml };
}

function parseWeave(yaml: string, layoutYaml: string | undefined, allowPhotoStart: boolean): Opened | typeof bad {
  try {
    const doc = parse(yaml, { maxAliasCount: 0 });
    const head = doc?.graph;
    if (doc?.apiVersion !== apiVersion || head?.version !== weave.version || head.layer !== 'flow'
      || typeof head.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(head.id)
      || typeof head.purpose !== 'string' || !head.purpose.trim() || !isDeepStrictEqual(doc.terminal, weave.terminal)
      || !Array.isArray(doc.nodes) || !Array.isArray(doc.edges) || doc.edges.length !== doc.nodes.length) return bad;
    const model: Opened = createCanvas();
    if (Object.keys(doc).some(k => !['apiVersion', 'graph', 'entry', 'nodes', 'edges', 'terminal'].includes(k))
      || Object.keys(head).some(k => !['id', 'version', 'layer', 'purpose'].includes(k))) return bad;
    const args = new Map<string, Node['with']>();
    const nodes = new Map<string, Node>(doc.nodes.map((n: Node) => [n.id, n]));
    const cards: WeaveCard[] = [model.cards[0]];
    const edges: Canvas['edges'] = [];
    let next = doc.entry;
    const imageCard = model.cards[1];
    const gen3dCard = model.cards[2];
    const photoStart = allowPhotoStart && Boolean(imageCard && gen3dCard)
      && next === gen3dCard.id && !nodes.has(imageCard.id);
    let expected = photoStart ? 2 : 1;
    while (next !== done) {
      const node = nodes.get(next);
      if (!node || node.type !== weave.node_type || typeof node.requires !== 'string'
        || typeof next !== 'string' || !/^[a-zA-Z0-9][\w.-]*$/.test(next) || next === prompt.id || next === failed) return bad;
      nodes.delete(next);
      const parent = cards.at(-1)!;
      const known = model.cards.find(c => c.id === next);
      if (known) {
        if (known !== model.cards[expected]) return bad;
        expected++;
      }
      if (node.requires.startsWith(studio.weave.namespace + '.')) {
        if (!known) return bad;
        const fromPhotoInput = photoStart && parent.id === prompt.id && known === gen3dCard;
        const expectedNode = nodeFor(known, fromPhotoInput ? imageCard.id : parent.id, fromPhotoInput);
        const kind = node.with?.panel;
        if (known.kind === 'panel' && typeof kind === 'string' && canvasPanelKinds.includes(kind)) {
          expectedNode.with!.panel = kind;
          model.panelKind = kind;
        }
        if (!isDeepStrictEqual(node, expectedNode)) return bad;
        cards.push(known);
      } else {
        // Foreign capabilities remain visible, but never reach a seat runner.
        if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*@[1-9]\d*$/.test(node.requires)
          || (node.with !== undefined && (!node.with || typeof node.with !== 'object' || Array.isArray(node.with)))
          || Object.keys(node).some(k => !['id', 'type', 'requires', 'with'].includes(k))) return bad;
        const base = known ?? { ...model.cards.at(-1)!, id: next,
          x: Math.max(...model.cards.map(c => c.x)) + policy.card_width + prompt.x,
          y: prompt.y + args.size * policy.card_height };
        args.set(next, node.with);
        cards.push({ ...base, command: undefined, state: 'pending', external: node.requires });
      }
      edges.push([parent.id, next]);
      const wire = doc.edges.find((e: { from: string }) => e.from === next);
      if (!wire || !isDeepStrictEqual(wire, edge(next, wire.map?.ok))) return bad;
      next = wire.map.ok;
    }
    if (expected !== model.cards.length || cards.length !== doc.nodes.length + 1) return bad;
    if (args.size) Object.defineProperty(model, foreignArgs, { value: args });
    let positions: ReturnType<typeof parseGraphLayoutYaml>['nodes'] | undefined;
    if (layoutYaml !== undefined) {
      try {
        const layout = parseGraphLayoutYaml(layoutYaml);
        if (layout.graph && layout.graph.split('@')[0] !== head.id) throw new Error('layout graph mismatch');
        positions = layout.nodes;
      } catch { model.warning = 'weaveLayout'; }
    }
    model.cards = cards;
    restore(model, JSON.stringify({
      positions: cards.map(({ id, x, y }) => ({ id, ...(positions?.[id] ?? { x, y }) })),
      edges: model.edges,
    }));
    model.edges = edges;
    return model;
  } catch { return bad; }
}

export function weaveToCanvas(yaml: string, layoutYaml?: string): Opened | typeof bad {
  return parseWeave(yaml, layoutYaml, false);
}

export function weaveToRunCanvas(yaml: string): Opened | typeof bad {
  return parseWeave(yaml, undefined, true);
}
