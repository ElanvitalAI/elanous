// CANVAS-CHAT-TO-CANVAS — the main chat's Weave door (대표 12-12 «채팅 창에서 말하면 캔버스가 그려지는»).
// A chat line → the one authoring engine (`authorGraph` · CANVAS-CHAT-AUTHOR · no new LLM path · no new node kind) →
// a graph.yaml v2 draft ⊕ the five checks → the draft is kept under an id (never applied) → the chat card draws it and
// opens it in the Weave canvas (/editor?mode=workflow&weaveDraft=<id>). Applying stays the canvas's own door
// (applyCanvasEdit via POST /v1/graphs/<id>/v2/apply) and a person's click — this file never writes a graph version.
// Same shape as propose_schedule (src/domains/chat-schedule.ts): the tool returns a structured card payload; the PWA
// chat runtime picks it out of the tool output (apps/pwa/src/lib/rich-widgets.ts `weaveDraftFromOutput`).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { LLMToolSpec } from '../../llm/tool-spec.js';
import type { GraphWizardDeps } from '../../graph-wizard/generate.js';
import { authorGraph, type AuthorResult } from './author.js';

export const AUTHOR_WEAVE_TOOL = 'author_weave';
const DRAFT_ID = /^[a-f0-9]{20}$/;
const CHECK_NAMES = ['schema', 'lint', 'cap', 'scope', 'dryRun'] as const;
export type WeaveCheckName = typeof CHECK_NAMES[number];

export const AUTHOR_WEAVE_SPEC: LLMToolSpec = {
  name: AUTHOR_WEAVE_TOOL,
  description: 'Draw a Weave (workflow canvas) from one chat line. Returns a draft card with the graph, its node count and five checks; it never applies or runs anything. Use when the person asks to build, automate or wire a workflow (e.g. "summarize Telegram links and post to Slack").',
  parameters: { type: 'object', properties: {
    request: { type: 'string', description: 'The person\'s request in their own words (one or a few lines).' },
  }, required: ['request'] },
};

export interface WeaveDraftNode { id: string; type: string; label?: string }
export interface WeaveDraftEdge { from: string; to: string; on?: string }
/** The chat card payload — everything the card needs without a second request. */
export interface WeaveDraftCard {
  draftId: string;
  graphId: string | null;
  request: string;
  nodeCount: number;
  nodes: WeaveDraftNode[];
  edges: WeaveDraftEdge[];
  checks: Record<WeaveCheckName, { pass: boolean; reason?: string }>;
  applicable: boolean;
  reasons: string[];
  draftYaml: string;
}
interface StoredDraft { draftId: string; request: string; draftYaml: string; applicable: boolean; at: string }

export interface ChatWeaveOptions { root?: string; deps?: GraphWizardDeps; now?: () => Date }

const draftsDir = (root?: string) => join(root ?? effectiveInstanceRoot(), 'graph-author', 'chat-drafts');

/** The draft's id = its content (request ⊕ draft text): the same answer twice is one stored draft. */
export function weaveDraftId(request: string, draftYaml: string): string {
  return createHash('sha256').update(JSON.stringify([request, draftYaml])).digest('hex').slice(0, 20);
}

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

/** Keep the draft (atomic write · same id = same content; a re-check of the same text replaces the stored verdict so the
 *  canvas never reads an older `applicable` than the card shows). */
function storeDraft(draft: StoredDraft, root?: string): void {
  const dir = draftsDir(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${draft.draftId}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(draft), { mode: 0o600 });
  renameSync(tmp, file);
}

/** A kept chat draft by id (null = unknown or malformed id). Read-only — opening it in the canvas applies nothing. */
export function readWeaveDraft(draftId: string, root?: string): { draftId: string; request: string; draftYaml: string; applicable: boolean } | null {
  if (!DRAFT_ID.test(draftId)) return null;
  const file = join(draftsDir(root), `${draftId}.json`);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoredDraft>;
    if (raw.draftId !== draftId || typeof raw.draftYaml !== 'string' || typeof raw.request !== 'string') return null;
    return { draftId, request: raw.request, draftYaml: raw.draftYaml, applicable: raw.applicable === true };
  } catch { return null; }
}

export function weaveCardOf(request: string, result: AuthorResult): WeaveDraftCard {
  const { graphId, nodes, edges } = shape(result.draftYaml);
  const checks = Object.fromEntries(CHECK_NAMES.map(name => [name, result.checks[name]])) as WeaveDraftCard['checks'];
  return { draftId: weaveDraftId(request, result.draftYaml), graphId, request, nodeCount: nodes.length, nodes, edges, checks,
    applicable: result.applicable, reasons: result.reasons, draftYaml: result.draftYaml };
}

/** The chat tool: one line → one authored draft card. Errors come back as `{ error }` (the card's red line). */
export async function authorWeaveFromChat(args: Record<string, unknown>, opts: ChatWeaveOptions = {}): Promise<{ weave: WeaveDraftCard } | { error: string }> {
  const request = typeof args.request === 'string' ? args.request.trim() : '';
  // 출처: src/nexus/api/graph-author-handler.ts — the canvas author door's request bound (POST /v1/graphs/author)
  if (!request || request.length > 4000) return { error: 'Request must be 1–4000 characters.' };
  // «고쳐 줘» (§7a · one retry from the card): the failed draft's reasons ride along; the card keeps the person's own line.
  const fix = Array.isArray(args.fix) ? args.fix.filter((r): r is string => typeof r === 'string' && r.trim().length > 0).slice(0, 10).map(r => r.slice(0, 500)) : [];
  const prompt = fix.length ? [request, 'Fix these validation failures:', ...fix].join('\n') : request;
  let result: AuthorResult;
  try { result = await authorGraph({ request: prompt }, opts.deps); }
  catch (error) { return { error: `Weave authoring failed: ${error instanceof Error ? error.message : String(error)}` }; }
  const card = weaveCardOf(request, result);
  if (result.draftYaml.trim()) storeDraft({ draftId: card.draftId, request, draftYaml: result.draftYaml, applicable: result.applicable, at: (opts.now?.() ?? new Date()).toISOString() }, opts.root);
  debug.log('canvas.chat-weave', 'draft', { draftId: card.draftId, graphId: card.graphId, nodes: card.nodeCount, applicable: card.applicable, failed: CHECK_NAMES.filter(n => !card.checks[n].pass) });
  return { weave: card };
}
