/**
 * LOOP-AGENT-VOICE-API (0.4.2 P1 · OP · 대표 11-27 22:0x):
 * One Nexus API door for every loop agent's voice across all surfaces (els · webchat · telegram · mobile):
 *   - `POST /v1/agents/<id>/voice` `{ text, from, refs?, surface?, thread? }`
 *       → `{ agentId, address, thread, surface, text, evidence, actions, proposals }`
 *   - `GET  /v1/agents/<id>/voice/thread` (shared cross-surface conversation thread)
 *   - `GET  /v1/agents/<id>/proposals` (durable proposal cards in the ledger)
 *   - `POST /v1/agents/<id>/proposals/<proposalId>/decide` `{ decision: 'approved' | 'rejected', by, surface?, reason? }`
 *
 * Address `loop:<id>` is resolved from the world ledger actor registry (`foldWorld(readResourceLedger())`).
 * Proposal cards (`policy` · `memory` · `pack`) persist in an append-only JSONL ledger so a card raised on one
 * surface (e.g. `els`) can be reviewed and approved on any other surface (e.g. `telegram` or `webchat`).
 * Conversation threads default to `loop:<id>:shared` so context continues seamlessly across surfaces.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { journalBrief } from '../../loop-agent/journal.js';
import { agentHome, fileAgentMemory, type ThreadTurn } from '../../loop-agent/memory.js';
import { readResourceLedger, resourceLedgerPath, type ResourceLedgerEvent } from '../../resource-ledger/resource-ledger.js';
import type { WorldLedgerEvent } from '../../resource-ledger/world-ledger-events.js';
import { foldWorld } from '../../resource-ledger/world-registry.js';
import type { WorldActor } from '../../resource-ledger/world-types.js';
import { jsonResponse } from './json-response.js';

export const AGENT_VOICE_PATH_PREFIX = '/v1/agents/';
export const AGENT_VOICE_MAX_TEXT_LEN = 4_000; // not-policy: HTTP body guard bound · 출처: src/loop-agent/v3/loop-tab-talk.ts TAB_LINE_MAX
export const AGENT_VOICE_THREAD_LIMIT = 20; // not-policy: display/prompt tail bound · 출처: src/loop-agent/memory.ts thread()

const AGENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/u;

export type AgentVoiceProposalKind = 'policy' | 'memory' | 'pack';
export type AgentVoiceProposalStatus = 'open' | 'approved' | 'rejected';

export interface AgentVoiceProposalDraft {
  readonly kind: AgentVoiceProposalKind;
  readonly title: string;
  readonly summary: string;
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly evidence?: readonly string[];
}

export interface AgentVoiceProposalCard {
  readonly id: string;
  readonly agentId: string;
  readonly address: string;
  readonly kind: AgentVoiceProposalKind;
  readonly title: string;
  readonly summary: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly evidence: readonly string[];
  readonly originSurface: string;
  readonly thread: string;
  readonly raisedBy: string;
  readonly createdAt: string;
  readonly status: AgentVoiceProposalStatus;
  readonly decidedAt?: string;
  readonly decidedBy?: string;
  readonly decidedSurface?: string;
  readonly decisionReason?: string;
}

type ProposalLedgerRow =
  | { readonly event: 'proposal-created'; readonly card: AgentVoiceProposalCard }
  | {
    readonly event: 'proposal-decided';
    readonly id: string;
    readonly agentId: string;
    readonly decision: 'approved' | 'rejected';
    readonly decidedBy: string;
    readonly decidedSurface: string;
    readonly decidedAt: string;
    readonly reason?: string;
  };

/** Append-only durable JSONL ledger for cross-surface loop-agent proposal cards. */
export class AgentVoiceProposalLedger {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  private readRows(): ProposalLedgerRow[] {
    if (!existsSync(this.path)) return [];
    const raw = readFileSync(this.path, 'utf8');
    const out: ProposalLedgerRow[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        out.push(JSON.parse(trimmed) as ProposalLedgerRow);
      } catch {
        // Ignore truncated trailing line on crash recovery; earlier committed rows remain intact.
      }
    }
    return out;
  }

  private appendRow(row: ProposalLedgerRow): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(row)}\n`, 'utf8');
  }

  private fold(): Map<string, AgentVoiceProposalCard> {
    const map = new Map<string, AgentVoiceProposalCard>();
    for (const row of this.readRows()) {
      if (row.event === 'proposal-created') {
        map.set(row.card.id, row.card);
      } else if (row.event === 'proposal-decided') {
        const prev = map.get(row.id);
        if (!prev) continue;
        map.set(row.id, {
          ...prev,
          status: row.decision,
          decidedAt: row.decidedAt,
          decidedBy: row.decidedBy,
          decidedSurface: row.decidedSurface,
          ...(row.reason !== undefined ? { decisionReason: row.reason } : {}),
        });
      }
    }
    return map;
  }

  create(input: {
    readonly agentId: string;
    readonly address: string;
    readonly draft: AgentVoiceProposalDraft;
    readonly originSurface: string;
    readonly thread: string;
    readonly now: Date;
  }): AgentVoiceProposalCard {
    const card: AgentVoiceProposalCard = {
      id: `prop-${randomUUID().slice(0, 12)}`,
      agentId: input.agentId,
      address: input.address,
      kind: input.draft.kind,
      title: input.draft.title,
      summary: input.draft.summary,
      payload: input.draft.payload ?? {},
      evidence: [...(input.draft.evidence ?? [])],
      originSurface: input.originSurface,
      thread: input.thread,
      raisedBy: input.address,
      createdAt: input.now.toISOString(),
      status: 'open',
    };
    this.appendRow({ event: 'proposal-created', card });
    return card;
  }

  list(filter: { readonly agentId?: string; readonly status?: AgentVoiceProposalStatus } = {}): AgentVoiceProposalCard[] {
    return [...this.fold().values()].filter(card =>
      (filter.agentId === undefined || card.agentId === filter.agentId)
      && (filter.status === undefined || card.status === filter.status),
    );
  }

  get(id: string): AgentVoiceProposalCard | null {
    return this.fold().get(id) ?? null;
  }

  decide(input: {
    readonly id: string;
    readonly agentId?: string;
    readonly decision: 'approved' | 'rejected';
    readonly by: string;
    readonly surface: string;
    readonly reason?: string;
    readonly now: Date;
  }): { readonly ok: true; readonly card: AgentVoiceProposalCard } | { readonly ok: false; readonly status: 404 | 409; readonly error: string } {
    const existing = this.fold().get(input.id);
    if (!existing || (input.agentId !== undefined && existing.agentId !== input.agentId)) {
      return { ok: false, status: 404, error: 'proposal-not-found' };
    }
    if (existing.status !== 'open') {
      return { ok: false, status: 409, error: `proposal-already-${existing.status}` };
    }
    const decidedAt = input.now.toISOString();
    this.appendRow({
      event: 'proposal-decided',
      id: existing.id,
      agentId: existing.agentId,
      decision: input.decision,
      decidedBy: input.by,
      decidedSurface: input.surface,
      decidedAt,
      ...(input.reason ? { reason: input.reason } : {}),
    });
    return {
      ok: true,
      card: {
        ...existing,
        status: input.decision,
        decidedAt,
        decidedBy: input.by,
        decidedSurface: input.surface,
        ...(input.reason ? { decisionReason: input.reason } : {}),
      },
    };
  }
}

export interface AgentVoiceRequestPayload {
  readonly text: string;
  readonly from: string;
  readonly refs: readonly string[];
  readonly surface: string;
  readonly thread: string;
}

export interface AgentVoiceInvokeContext {
  readonly agentId: string;
  readonly address: string;
  readonly actor: WorldActor;
  readonly request: AgentVoiceRequestPayload;
  readonly history: readonly ThreadTurn[];
  readonly journalText: string;
  readonly journalRefs: readonly string[];
  readonly now: Date;
}

export interface AgentVoiceInvokeOutput {
  readonly text: string;
  readonly evidence?: readonly string[];
  readonly actions?: readonly string[];
  readonly proposals?: readonly AgentVoiceProposalDraft[];
}

export interface AgentVoiceResponseBody {
  readonly agentId: string;
  readonly address: string;
  readonly thread: string;
  readonly surface: string;
  readonly text: string;
  readonly evidence: readonly string[];
  readonly actions: readonly string[];
  readonly proposals: readonly AgentVoiceProposalCard[];
}

export interface AgentVoiceRouteDeps {
  readonly authorize?: (request: Request) => boolean;
  /** Isolated state root for loop-agent memory, journals, and proposal ledger. */
  readonly stateRoot?: string;
  /** Path to world/resource ledger JSONL (defaults to `resourceLedgerPath(stateRoot)`). */
  readonly worldLedgerPath?: string;
  /** Optional in-memory world ledger events override for tests/simulations. */
  readonly worldEvents?: () => readonly (ResourceLedgerEvent | WorldLedgerEvent)[];
  /** Optional durable proposal ledger override (defaults to `<stateRoot>/agent-voice-proposals.jsonl`). */
  readonly proposalLedger?: AgentVoiceProposalLedger;
  /** Voice turn responder; defaults to journal-backed deterministic responder so answers always cite journal evidence. */
  readonly invokeVoice?: (ctx: AgentVoiceInvokeContext) => AgentVoiceInvokeOutput | Promise<AgentVoiceInvokeOutput>;
  readonly now?: () => Date;
}

/** Normalize `:id` path segment (`guardian` or `loop:guardian`) into canonical `{ id, address }`. */
export function normalizeLoopAgentId(rawId: string): { readonly id: string; readonly address: string } | null {
  const decoded = decodeURIComponent(rawId).trim().toLowerCase();
  const id = decoded.startsWith('loop:') ? decoded.slice('loop:'.length) : decoded;
  if (!AGENT_ID_RE.test(id)) return null;
  return { id, address: `loop:${id}` };
}

/** Resolve `loop:<id>` strictly from the world ledger actor registry (`foldWorld`). */
export function resolveLoopAgentActor(
  rawId: string,
  deps: Pick<AgentVoiceRouteDeps, 'stateRoot' | 'worldLedgerPath' | 'worldEvents' | 'now'> = {},
): { readonly ok: true; readonly id: string; readonly address: string; readonly actor: WorldActor }
  | { readonly ok: false; readonly status: 400 | 404; readonly error: string; readonly address?: string } {
  const norm = normalizeLoopAgentId(rawId);
  if (!norm) return { ok: false, status: 400, error: 'invalid-agent-id' };
  const now = deps.now ? deps.now() : new Date();
  const events = deps.worldEvents
    ? deps.worldEvents()
    : readResourceLedger(deps.worldLedgerPath ?? resourceLedgerPath(deps.stateRoot));
  const view = foldWorld(events, now);
  const actor = view.actors.find(a => a.id === norm.address && a.kind === 'loop' && a.registered);
  if (!actor) {
    return { ok: false, status: 404, error: 'agent-not-registered', address: norm.address };
  }
  return { ok: true, id: norm.id, address: norm.address, actor };
}

export function defaultJournalVoiceResponder(ctx: AgentVoiceInvokeContext): AgentVoiceInvokeOutput {
  const header = `[${ctx.address} · ${ctx.actor.state}]`;
  const text = `${header} ${ctx.journalText}`;
  const evidence = [...new Set([`actor:${ctx.address}`, ...ctx.journalRefs, ...ctx.request.refs])];
  return { text, evidence, actions: [], proposals: [] };
}

export function agentVoiceProposalLedgerPath(stateRoot = elanousStateRoot()): string {
  return join(stateRoot, 'agent-voice-proposals.jsonl');
}

function parseRoute(pathname: string):
  | { readonly kind: 'voice'; readonly rawId: string }
  | { readonly kind: 'thread'; readonly rawId: string }
  | { readonly kind: 'proposals'; readonly rawId: string }
  | { readonly kind: 'proposal-decide'; readonly rawId: string; readonly proposalId: string }
  | null {
  const voiceMatch = /^\/v1\/agents\/([^/]+)\/voice$/u.exec(pathname);
  if (voiceMatch) return { kind: 'voice', rawId: voiceMatch[1]! };
  const threadMatch = /^\/v1\/agents\/([^/]+)\/voice\/thread$/u.exec(pathname);
  if (threadMatch) return { kind: 'thread', rawId: threadMatch[1]! };
  const proposalsMatch = /^\/v1\/agents\/([^/]+)\/proposals$/u.exec(pathname);
  if (proposalsMatch) return { kind: 'proposals', rawId: proposalsMatch[1]! };
  const decideMatch = /^\/v1\/agents\/([^/]+)\/proposals\/([^/]+)\/decide$/u.exec(pathname);
  if (decideMatch) return { kind: 'proposal-decide', rawId: decideMatch[1]!, proposalId: decodeURIComponent(decideMatch[2]!) };
  return null;
}

export function isAgentVoicePath(pathname: string): boolean {
  return parseRoute(pathname) !== null;
}

export async function handleAgentVoice(req: Request, deps: AgentVoiceRouteDeps = {}): Promise<Response> {
  const url = new URL(req.url, 'http://local');
  const route = parseRoute(url.pathname);
  if (!route) return jsonResponse({ error: 'not-found' }, 404);

  if (!deps.authorize?.(req)) {
    debug.log('agent-voice.api', 'rejected', { reason: 'unauthorized', path: url.pathname });
    return jsonResponse({ error: 'unauthorized' }, 401);
  }

  const stateRoot = deps.stateRoot ?? elanousStateRoot();
  const now = deps.now ? deps.now() : new Date();
  const proposalLedger = deps.proposalLedger ?? new AgentVoiceProposalLedger(agentVoiceProposalLedgerPath(stateRoot));

  const resolved = resolveLoopAgentActor(route.rawId, deps);
  if (!resolved.ok) {
    return jsonResponse({ error: resolved.error, ...(resolved.address ? { address: resolved.address } : {}) }, resolved.status);
  }
  const { id, address, actor } = resolved;
  const defaultThread = `${address}:shared`;

  if (route.kind === 'thread') {
    if (req.method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
    const threadKey = url.searchParams.get('thread')?.trim() || defaultThread;
    const mem = fileAgentMemory(stateRoot, id, actor.owner ?? 'OP');
    const turns = mem.thread(threadKey, AGENT_VOICE_THREAD_LIMIT);
    return jsonResponse({ agentId: id, address, thread: threadKey, turns });
  }

  if (route.kind === 'proposals') {
    if (req.method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
    const rawStatus = url.searchParams.get('status')?.trim();
    const status = rawStatus === 'open' || rawStatus === 'approved' || rawStatus === 'rejected' ? rawStatus : undefined;
    const proposals = proposalLedger.list({ agentId: id, ...(status ? { status } : {}) });
    return jsonResponse({ agentId: id, address, proposals });
  }

  if (route.kind === 'proposal-decide') {
    if (req.method !== 'POST') return jsonResponse({ error: 'method-not-allowed' }, 405);
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'invalid-json' }, 400);
    }
    const decision = body.decision === 'approved' || body.decision === 'rejected' ? body.decision : null;
    const by = typeof body.by === 'string' && body.by.trim() ? body.by.trim() : null;
    const surface = typeof body.surface === 'string' && body.surface.trim() ? body.surface.trim() : 'unknown';
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : undefined;
    if (!decision || !by) return jsonResponse({ error: 'bad-request', detail: 'decision (approved|rejected) and by required' }, 400);
    const decided = proposalLedger.decide({ id: route.proposalId, agentId: id, decision, by, surface, reason, now });
    if (!decided.ok) return jsonResponse({ error: decided.error }, decided.status);
    debug.log('agent-voice.api', 'proposal-decided', { id: decided.card.id, agentId: id, decision, by, surface });
    return jsonResponse({ proposal: decided.card });
  }

  // POST /v1/agents/<id>/voice
  if (req.method !== 'POST') return jsonResponse({ error: 'method-not-allowed' }, 405);
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'invalid-json' }, 400);
  }
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const from = typeof body.from === 'string' ? body.from.trim() : '';
  if (!text || !from) return jsonResponse({ error: 'bad-request', detail: 'text and from are required' }, 400);
  if (text.length > AGENT_VOICE_MAX_TEXT_LEN) {
    return jsonResponse({ error: 'payload-too-large', maxChars: AGENT_VOICE_MAX_TEXT_LEN }, 413);
  }
  const refs = Array.isArray(body.refs)
    ? body.refs.filter((r): r is string => typeof r === 'string' && r.trim().length > 0).map(r => r.trim())
    : [];
  const surface = typeof body.surface === 'string' && body.surface.trim()
    ? body.surface.trim()
    : (refs.find(r => r.startsWith('surface:'))?.slice('surface:'.length) ?? 'api');
  const thread = typeof body.thread === 'string' && body.thread.trim() ? body.thread.trim() : defaultThread;

  const home = agentHome(stateRoot, id);
  const mem = fileAgentMemory(stateRoot, id, actor.owner ?? 'OP');
  const history = mem.thread(thread, AGENT_VOICE_THREAD_LIMIT);
  const brief = journalBrief(home, id, now);
  const journalRefs = brief.rows.slice(-5).map(r => `journal:${id}@${r.at}:${r.action}:${r.target}`);

  const requestPayload: AgentVoiceRequestPayload = { text, from, refs, surface, thread };
  const responder = deps.invokeVoice ?? defaultJournalVoiceResponder;
  const output = await responder({
    agentId: id,
    address,
    actor,
    request: requestPayload,
    history,
    journalText: brief.text,
    journalRefs,
    now,
  });

  const proposals: AgentVoiceProposalCard[] = (output.proposals ?? []).map(draft =>
    proposalLedger.create({
      agentId: id,
      address,
      draft,
      originSurface: surface,
      thread,
      now,
    }),
  );

  const evidence = [...new Set([
    ...(output.evidence ?? []),
    ...journalRefs,
    ...refs,
    ...proposals.map(p => `proposal:${p.id}`),
  ])];
  const actions = [...(output.actions ?? [])];

  // Persist turn onto the shared cross-surface thread and audit cases ledger.
  mem.appendThread(thread, {
    at: now.toISOString(),
    from: `${from}@${surface}`,
    text: text.slice(0, 1_000),
    reply: output.text.slice(0, 1_000),
  });
  mem.appendCase({
    at: now.toISOString(),
    kind: 'voice',
    subject: `${surface}:${thread}`,
    why: output.text.slice(0, 400),
    refs: evidence,
    decidedBy: address,
    supervisedBy: actor.owner ?? 'OP',
    extra: { from, surface, thread, actions, proposalIds: proposals.map(p => p.id) },
  });

  const responseBody: AgentVoiceResponseBody = {
    agentId: id,
    address,
    thread,
    surface,
    text: output.text,
    evidence,
    actions,
    proposals,
  };
  debug.log('agent-voice.api', 'voiced', { agentId: id, surface, thread, proposals: proposals.length });
  return jsonResponse(responseBody);
}
