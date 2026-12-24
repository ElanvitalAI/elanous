// CANVAS-CHAT-TO-CANVAS — the main chat's Weave door (대표 12-12 «채팅 창에서 말하면 캔버스가 그려지는»).
// A chat line → the one authoring engine (`authorGraph` · CANVAS-CHAT-AUTHOR · no new LLM path · no new node kind) →
// a graph.yaml v2 draft ⊕ the five checks → the draft is kept under an id (never applied) → the chat card draws it and
// opens it in the Weave canvas (/editor?mode=workflow&weaveDraft=<id>). Applying stays the canvas's own door
// (applyCanvasEdit via POST /v1/graphs/<id>/v2/apply) and a person's click — this file never writes a graph version.
// Same shape as propose_schedule (src/domains/chat-schedule.ts): the tool returns a structured card payload; the PWA
// chat runtime picks it out of the tool output (apps/pwa/src/lib/rich-widgets.ts `weaveDraftFromOutput`).
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import { readWeaveDraft, storeDraft, weaveDraftId } from './weave-draft-store.js';
export { keepWeaveDraft, readWeaveDraft, weaveDraftId } from './weave-draft-store.js';
import type { LLMToolSpec } from '../../llm/tool-spec.js';
import type { GraphWizardDeps } from '../../graph-wizard/generate.js';
import { authorGraph, type AuthorResult } from './author.js';
import { previewWeaveLive } from './live-preview.js';
import { checkScope } from './scope-lock.js';

export const AUTHOR_WEAVE_TOOL = 'author_weave';
import { WEAVE_CHECK_NAMES as CHECK_NAMES, type WeaveDraftCard, type WeaveDraftEdge, type WeaveDraftNode } from './chat-weave-types.js';
export type { WeaveCheckName, WeaveDraftCard, WeaveDraftEdge, WeaveDraftNode } from './chat-weave-types.js';

export const AUTHOR_WEAVE_SPEC: LLMToolSpec = {
  name: AUTHOR_WEAVE_TOOL,
  description: 'Draw or edit a Weave draft. Returns a card with the graph and five checks; it never applies or runs anything. For an edit supply the existing draftId and cardName; if the name is ambiguous, ask which card and supply its nodeId.',
  parameters: { type: 'object', properties: {
    request: { type: 'string', description: 'The person\'s request in their own words (one or a few lines).' },
    draftId: { type: 'string', description: 'The existing Weave draft to edit.' },
    cardName: { type: 'string', description: 'The name of the card the person asked to change.' },
    nodeId: { type: 'string', description: 'The chosen card id when the person resolves an ambiguous name.' },
  }, required: ['request'] },
};

export interface ChatWeaveOptions { root?: string; deps?: GraphWizardDeps; now?: () => Date }

function shape(draftYaml: string): { graphId: string | null; nodes: WeaveDraftNode[]; edges: WeaveDraftEdge[] } {
  try {
    const doc = parseYaml(draftYaml) as { graph?: { id?: unknown }; nodes?: unknown; edges?: unknown } | null;
    const nodes = Array.isArray(doc?.nodes) ? doc!.nodes.filter((n): n is Record<string, unknown> => !!n && typeof n === 'object' && typeof (n as { id?: unknown }).id === 'string')
      .map(n => ({ id: String(n.id), type: typeof n.type === 'string' ? n.type : n.call ? 'call' : n.run ? 'run' : 'node', ...(typeof n.label === 'string' ? { label: n.label } : {}) })) : [];
    const edges: WeaveDraftEdge[] = [];
    for (const e of Array.isArray(doc?.edges) ? doc!.edges as Array<Record<string, unknown>> : []) {
      if (!e || typeof e.from !== 'string') continue;
      if (typeof e.to === 'string') edges.push({ from: e.from, to: e.to });
      if (e.map && typeof e.map === 'object') for (const [on, to] of Object.entries(e.map as Record<string, unknown>)) if (typeof to === 'string') edges.push({ from: e.from, to, on });
    }
    return { graphId: typeof doc?.graph?.id === 'string' ? doc.graph.id : null, nodes, edges };
  } catch { return { graphId: null, nodes: [], edges: [] }; }
}

export function weaveCardOf(request: string, result: AuthorResult): WeaveDraftCard {
  const { graphId, nodes, edges } = shape(result.draftYaml);
  const checks = Object.fromEntries(CHECK_NAMES.map(name => [name, result.checks[name]])) as WeaveDraftCard['checks'];
  // C2 — the card carries the declared live plan (cost + accounts) before the first live run.
  const preview = previewWeaveLive(result.draftYaml);
  return { draftId: weaveDraftId(request, result.draftYaml), graphId, request, nodeCount: nodes.length, nodes, edges, checks,
    applicable: result.applicable, reasons: result.reasons, draftYaml: result.draftYaml,
    live: { elans: preview.elans, costUsd: preview.costUsd, accounts: preview.accounts, missing: preview.missing.map(m => m.node) } };
}

/** The chat tool: one line → one authored draft card. Errors come back as `{ error }` (the card's red line). */
export async function authorWeaveFromChat(args: Record<string, unknown>, opts: ChatWeaveOptions = {}): Promise<{ weave: WeaveDraftCard } | { error: string; choice?: import('./chat-weave-types.js').WeaveCardChoice }> {
  const request = typeof args.request === 'string' ? args.request.trim() : '';
  // 출처: src/nexus/api/graph-author-handler.ts — the canvas author door's request bound (POST /v1/graphs/author)
  if (!request || request.length > 4000) return { error: 'Request must be 1–4000 characters.' };
  // «고쳐 줘» (§7a · one retry from the card): the failed draft's reasons ride along; the card keeps the person's own line.
  const fix = Array.isArray(args.fix) ? args.fix.filter((r): r is string => typeof r === 'string' && r.trim().length > 0).slice(0, 10).map(r => r.slice(0, 500)) : [];
  const prompt = fix.length ? [request, 'Fix these validation failures:', ...fix].join('\n') : request;
  const draftId = typeof args.draftId === 'string' ? args.draftId : '';
  const cardName = typeof args.cardName === 'string' ? args.cardName.trim() : '';
  let nodeId = typeof args.nodeId === 'string' ? args.nodeId : '';
  if (Boolean(draftId) !== Boolean(nodeId || cardName)) return { error: 'An edit needs both the draft and the chosen card.' };
  const prior = draftId ? readWeaveDraft(draftId, opts.root) : null;
  if (draftId && !prior) return { error: 'That draft could not be found.' };
  if (prior) {
    const nodes = shape(prior.draftYaml).nodes;
    const matches = cardName ? nodes.filter(node => [node.label, node.id].some(name => name?.toLocaleLowerCase() === cardName.toLocaleLowerCase())) : nodes;
    if (nodeId && !matches.some(node => node.id === nodeId)) return { error: 'That card is not in the draft or does not match that name.' };
    if (!nodeId && matches.length !== 1) {
      if (!matches.length) return { error: 'No card has that name.' };
      return { error: `Which card? ${matches.map(node => `${node.label ?? node.id} (${node.id})`).join(', ')}`,
        choice: { draftId, request, cardName, nodes: matches } };
    }
    nodeId ||= matches[0]!.id;
  }
  let result: AuthorResult;
  try { result = await authorGraph({ request: prompt, ...(prior ? { currentYaml: prior.draftYaml, scope: { nodeIds: [nodeId] } } : {}) }, opts.deps); }
  catch (error) { return { error: `Weave authoring failed: ${error instanceof Error ? error.message : String(error)}` }; }
  // A scoped edit is atomic: never expose or store a candidate that touched another card.
  if (prior && !result.checks.scope.pass) {
    const scope = checkScope(prior.draftYaml, result.draftYaml, [nodeId]);
    const items = scope.reasons.filter(reason => /^(node|edge|policy|allow|top|terminal)(:|$)/.test(reason));
    return { error: `The change also affects ${items.length ? items.join(', ') : 'items outside the selected card'}. What should change?` };
  }
  const card = weaveCardOf(request, result);
  if (result.draftYaml.trim()) storeDraft({ draftId: card.draftId, request, draftYaml: result.draftYaml, applicable: result.applicable, at: (opts.now?.() ?? new Date()).toISOString() }, opts.root);
  debug.log('canvas.chat-weave', 'draft', { draftId: card.draftId, graphId: card.graphId, nodes: card.nodeCount, applicable: card.applicable, failed: CHECK_NAMES.filter(n => !card.checks[n].pass) });
  return { weave: card };
}
