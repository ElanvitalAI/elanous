import { finalYes } from '../../graph-runner/approval-grade.js';
import { ACTION_GRAPH, withFingerAuthorization } from '../../graph-runner/finger-authorization.js';
import { EVENT_RULE_GRAPH, eventQuestionDeadline, eventRulePolicy } from '../../event-rules/policy.js';
import { loadApprovalGradePolicy } from '../../graph-runner/approval-grade-policy.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import { fingerGap, gapAnswer, phoneKeyOf } from './finger-of-request.js';
import { decideGraphApproval, type GraphRunState } from '../../graph-runner/runner.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { getElanousConfigDir } from '../../elanous-config-dir.js';
import { inFederation } from '../../kit/elan-organ/blocked-route.js';
import { policiesDir } from '../../kit/ops-values/reader.js';
import { orgFilePath } from '../../org/org-map.js';
import { jsonResponse } from './json-response.js';
import { createApprovalScanner, waitingRun, type WaitingRun } from './graph-approvals-scan.js';
import { answerProgram, PROGRAM_ASKS, programQuestions } from './program-asks.js';
import { knownApprovals, type KnownApprovals } from './graph-approvals-store.js';
import { applyFeedEdit, feedFolderFor, isFeedPreviewMessage, mediaContentType, readFeedDraft, resolveFeedMedia, writeFeedDraft, type FeedDraft } from './graph-approvals-feed.js';

export const GRAPH_APPROVALS_PATH = '/v1/graph-approvals';
const NAMES_MAX = 40; // not-policy: a bound on one request
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

interface GraphApprovalItem {
  graphId: string;
  runId: string;
  nodeId: string;
  message: string;
  since: string;
  /** Rule questions end at the existing ask-time limit; other graphs have no known expiry. */
  dueAt?: string;
  /** Only explicitly declared provider price information is carried; absence is not free. */
  priceBeforeOrder?: 'unknown';
  path: string[];
  recent: Array<{ nodeId: string; ok: boolean; outcome?: string; summary?: string }>;
  /** Same name as `/v1/decisions`. `false` only when the graph's recipe declares it; anything unknown is `true`. */
  irreversible: boolean;
  /** N-way HITL (3+ declared options) — allowlisted key/exit/default only; answer with `{ decision, choice }`. */
  choices?: Array<{ key: string; exit: string; default?: true }>;
  /** EV10d — present only for a `{"kind":"feed-preview"}` approval whose run folder holds a valid draft. */
  feed?: Omit<FeedDraft, 'folder'>;
  /** How many runs ask this very question, when more than one does: this is the oldest, the next one follows its answer. */
  same?: number;
  /** Only under `?for=operations`: a question of headquarters' own graphs, which the owner's list leaves out and no badge counts. */
  operations?: true;
}

/** One decision this daemon applied through `POST /v1/graph-approvals/:graphId/:runId`. */
interface GraphApprovalDecided {
  graphId: string;
  runId: string;
  nodeId: string;
  decision: 'approved' | 'rejected';
  decidedAt: string;
}

export const GRAPH_DECISION_RING_CAPACITY = 100;
export const GRAPH_DECISION_RING_MAX_AGE_MS = 30 * 60 * 1000;

/**
 * Recent decisions, in memory. The undecided list drops a run the moment it is decided, so
 * another device (Fold ↔ iPhone) could only see «gone» — this ring lets it say «승인됨/거절됨».
 * ⚠️ In-memory: a daemon restart forgets it, and a decision made outside this process
 * (`elanous graph approve` CLI) is not recorded — clients keep a «decided elsewhere» fallback.
 */
export function createGraphDecisionRing(opts: { capacity?: number; maxAgeMs?: number; now?: () => number } = {}) {
  const capacity = opts.capacity ?? GRAPH_DECISION_RING_CAPACITY;
  const maxAgeMs = opts.maxAgeMs ?? GRAPH_DECISION_RING_MAX_AGE_MS;
  const now = opts.now ?? Date.now;
  let entries: Array<{ atMs: number; record: GraphApprovalDecided }> = [];
  const prune = () => {
    const cutoff = now() - maxAgeMs;
    entries = entries.filter((entry) => entry.atMs > cutoff).slice(-capacity);
  };
  return {
    record(decision: Omit<GraphApprovalDecided, 'decidedAt'>): void {
      const atMs = now();
      entries.push({ atMs, record: { ...decision, decidedAt: new Date(atMs).toISOString() } });
      prune();
    },
    /** Newest first, pruned by age and capacity. */
    list(): GraphApprovalDecided[] {
      prune();
      return entries.map((entry) => entry.record).reverse();
    },
  };
}

export type GraphDecisionRing = ReturnType<typeof createGraphDecisionRing>;

const defaultDecisionRing = createGraphDecisionRing();

interface GraphApprovalsDeps {
  /** Injected in tests; production shares one per-process ring. */
  decisions?: GraphDecisionRing;
  authorize?: (request: Request) => boolean;
  /** Credential the request carries, checked independently of same-origin (`bearerCredential`).
   * A decision needs a bearer token: same-origin alone is not trusted because behind
   * `tailscale serve` every tailnet peer (Pod included) arrives from loopback. */
  authReason?: (request: Request) => string | undefined;
  /** A root named by the caller is walked for each question; the daemon's own is answered from what is known (graph-approvals-store.ts). */
  root?: string;
  /** Config dir whose `field/<slug>` folders may hold feed drafts (EV10d). */
  configDir?: string;
  /** Is this a PC of the headquarters (default: does it belong to a federation)? */
  federation?: boolean;
  /** Tests move the run between the comparison and the claim. */
  decide?: typeof decideGraphApproval;
  ruleChoiceCurrent?: (eventId: string, choice: unknown) => boolean;
}

// «device-key» never comes from a request: only the door for small devices says it, in this process, for a device whose own key and right to decide it checked.
const DECISION_AUTH_REASONS = new Set(['bearer-match', 'temp-token', 'noauth', 'device-key']);

function validSegment(value: string): boolean {
  return SEGMENT.test(value) && value !== '.' && value !== '..';
}

function readRun(root: string, graphId: string, runId: string): GraphRunState | null {
  if (!validSegment(graphId) || !validSegment(runId)) return null;
  try {
    const state = JSON.parse(readFileSync(join(root, 'graph-runs', graphId, `${runId}.json`), 'utf8')) as GraphRunState;
    return state.graphId === graphId && state.runId === runId ? state : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function undecided(state: GraphRunState, root: string): boolean {
  return state.status === 'awaiting-approval' && !!state.pending && !state.pending.decision
    && Array.isArray(state.path) && !answered(state, root);
}

/** The claim an answer leaves beside the run: it is there before the runner writes the run again. */
function answered(state: Pick<GraphRunState, 'graphId' | 'runId' | 'path'>, root: string): boolean {
  return existsSync(join(root, 'graph-runs', state.graphId, `${state.runId}.json.${state.path.length}.decision.json`));
}

function feedFor(state: Pick<GraphRunState, 'input' | 'pending'>, configDir: string): Omit<FeedDraft, 'folder'> | undefined {
  if (!isFeedPreviewMessage(state.pending?.message ?? '')) return undefined;
  const folder = feedFolderFor(state, configDir);
  const draft = folder ? readFeedDraft(folder) : null;
  if (!draft) return undefined;
  const { folder: _folder, ...rest } = draft;
  return rest;
}

function list(runs: readonly WaitingRun[], root: string, configDir: string): GraphApprovalItem[] {
  const open = runs.filter((run) => !answered(run, root)), policy = open.length ? loadApprovalGradePolicy() : null;
  return open.map((run): GraphApprovalItem => {
    const { pending } = run, feed = feedFor(run, configDir);
    const deadline = run.graphId === EVENT_RULE_GRAPH ? eventQuestionDeadline(pending.since, eventRulePolicy().ask_minutes) : undefined;
    return {
      graphId: run.graphId, runId: run.runId, nodeId: pending.nodeId, message: pending.message,
      since: pending.since, ...(deadline === undefined ? {} : { dueAt: new Date(deadline).toISOString() }),
      ...(pending.priceBeforeOrder === 'unknown' ? { priceBeforeOrder: 'unknown' as const } : {}), path: run.path, irreversible: finalYes(policy, run.graphId, pending),
      recent: run.recent,
      ...(pending.choices?.length ? { choices: pending.choices.map(option => ({ key: option.key, exit: option.exit,
        ...(option.default === true ? { default: true as const } : {}) })) } : {}),
      ...(feed ? { feed } : {}),
    };
  }).sort((a, b) => b.since.localeCompare(a.since));
}

/** The graphs whose questions are for operations. An unreadable list hides nothing. */
function forOperations(): ReadonlySet<string> {
  try {
    const named = (parse(readFileSync(join(policiesDir(), 'approval-readers.yaml'), 'utf8')) as { operations?: unknown } | null)?.operations;
    return new Set(Array.isArray(named) ? named.filter((id): id is string => typeof id === 'string') : []);
  } catch (error) {
    debug.log('approvals.graph', 'readers-unreadable', { message: String((error as Error)?.message ?? error).slice(0, 300) }, { level: 'warn' });
    return new Set();
  }
}

/** PHONE-ASKS-ONLY-ITS-PERSON (12-29: a phone rang for 104 old runs of one graph): runs a person cannot tell apart are one question.
 *  The oldest stands for them, so a new run does not ring again; answered, it makes room for the next. */
function once(items: readonly GraphApprovalItem[]): GraphApprovalItem[] {
  const seen = new Map<string, GraphApprovalItem[]>();
  for (const item of items) { // newest first
    const key = JSON.stringify([item.graphId, item.nodeId, item.message, item.irreversible, item.priceBeforeOrder, item.choices, item.recent.flatMap(step => step.summary ?? [])]) + (item.feed ? item.runId : '');
    seen.set(key, [...seen.get(key) ?? [], item]);
  }
  return [...seen.values()].map(all => ({ ...all.at(-1)!, ...(all.length > 1 ? { same: all.length } : {}) })).sort((a, b) => b.since.localeCompare(a.since));
}

/** What programs of this computer ask right now (program-asks.ts), as rows of the same list. */
const ofPrograms = (): GraphApprovalItem[] => programQuestions().map((one) => ({ graphId: PROGRAM_ASKS, path: [one.nodeId], recent: [], ...one, ...(one.choices ? { choices: [...one.choices] } : {}) } as GraphApprovalItem));

/** The same rows for a few runs the caller already knows by name, read now: the list of all runs is walked only every few seconds. */
export function approvalsOf(runs: ReadonlyArray<{ readonly graphId: string; readonly runId: string }>, root: string, configDir = getElanousConfigDir()): GraphApprovalItem[] {
  const asked = runs.some((run) => run.graphId === PROGRAM_ASKS) ? ofPrograms().filter((item) => runs.some((run) => run.graphId === PROGRAM_ASKS && run.runId === item.runId)) : [];
  return [...asked, ...list(runs.flatMap(({ graphId, runId }) => {
    if (!validSegment(graphId) || !validSegment(runId)) return [];
    try { return waitingRun(readFileSync(join(root, 'graph-runs', graphId, `${runId}.json`), 'utf8'), graphId, runId) ?? []; } catch { return []; } // the walk will see it, or it is gone
  }), root, configDir)];
}
export async function handleGraphApprovals(req: Request, deps: GraphApprovalsDeps = {}): Promise<Response> {
  const url = new URL(req.url);
  const pathname = url.pathname;
  const sub = /^\/v1\/graph-approvals\/([^/]+)\/([^/]+)\/(feed-draft|media)$/.exec(pathname);
  const match = /^\/v1\/graph-approvals\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (pathname !== GRAPH_APPROVALS_PATH && !match && !sub) return jsonResponse({ error: 'not-found' }, 404);
  if (!deps.authorize?.(req)) return jsonResponse({ error: 'unauthorized' }, 401);
  // One question by name, read now. The list below is some seconds old and shows one of several alike, so a notice asks here what it was about.
  if (match && req.method === 'GET') {
    let run: { graphId: string; runId: string };
    try { run = { graphId: decodeURIComponent(match[1]!), runId: decodeURIComponent(match[2]!) }; } catch { return jsonResponse({ error: 'not-found' }, 404); }
    return jsonResponse({ items: approvalsOf([run], deps.root ?? effectiveInstanceRoot(), deps.configDir) });
  }
  if (sub) return handleFeed(req, url, sub[1]!, sub[2]!, sub[3] as 'feed-draft' | 'media', deps);
  if (pathname === GRAPH_APPROVALS_PATH) {
    if (req.method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
    // ⭐ `items` is unchanged; `decided` is additive (newest first) for other devices' cards.
    // `counting` (no walk has ended yet, so an empty list says nothing) and `unreadable` are additive too.
    const root = deps.root ?? effectiveInstanceRoot();
    const known: KnownApprovals = deps.root === undefined ? knownApprovals(root) : { ...await createApprovalScanner(root, { keep: false }).scan(), counting: false };
    const everything = url.searchParams.get('for') === 'operations', theirs = known.runs.length && (deps.federation ?? inFederation(orgFilePath())) ? forOperations() : new Set<string>();
    // `names=graph/run,…`: questions the caller knows by name already. They are read now and stand here each on its own, instead of as the last walk saw them.
    const named = (url.searchParams.get('names') ?? '').split(',').slice(0, NAMES_MAX).flatMap(one => { const [graphId, runId, more] = one.split('/'); return graphId && runId && more === undefined && !theirs.has(graphId) ? [{ graphId, runId }] : []; });
    const asked = new Set(named.map(one => `${one.graphId}/${one.runId}`)), other = (one: { graphId: string; runId: string }): boolean => !asked.has(`${one.graphId}/${one.runId}`);
    const runs = known.runs.filter(run => (everything || !theirs.has(run.graphId)) && other(run));
    const items = [...(named.length ? approvalsOf(named, root, deps.configDir) : []), ...once([...ofPrograms().filter(other), ...list(runs, root, deps.configDir ?? getElanousConfigDir())])].map(item => theirs.has(item.graphId) ? { ...item, operations: true as const } : item);
    return jsonResponse({ items, decided: (deps.decisions ?? defaultDecisionRing).list(),
      ...(known.counting ? { counting: true } : {}), ...(known.unreadable ? { unreadable: known.unreadable } : {}) });
  }
  if (req.method !== 'POST') return jsonResponse({ error: 'method-not-allowed' }, 405);
  const authReason = deps.authReason?.(req);
  if (!authReason || !DECISION_AUTH_REASONS.has(authReason)) {
    debug.log('approvals.graph', 'refused', { reason: 'pairing-required', auth: authReason ?? null });
    return jsonResponse({ error: 'pairing-required' }, 403);
  }
  let graphId: string;
  let runId: string;
  try { graphId = decodeURIComponent(match![1]!); runId = decodeURIComponent(match![2]!); }
  catch { return jsonResponse({ error: 'not-found' }, 404); }
  if (!validSegment(graphId) || !validSegment(runId)) return jsonResponse({ error: 'not-found' }, 404);
  let body: unknown;
  try { body = await req.json(); }
  catch { return jsonResponse({ error: 'bad_request' }, 400); }
  const decision = body && typeof body === 'object' && !Array.isArray(body) && 'decision' in body ? body.decision : undefined;
  if (decision !== 'approved' && decision !== 'rejected') return jsonResponse({ error: 'bad_request' }, 400);
  const rawChoice: unknown = body && typeof body === 'object' && 'choice' in body ? (body as { choice: unknown }).choice : undefined;
  if (rawChoice !== undefined && (typeof rawChoice !== 'string' || !rawChoice)) {
    debug.log('approvals.graph', 'refused', { reason: 'bad-choice', graphId, runId, choiceType: typeof rawChoice });
    return jsonResponse({ error: 'bad_request' }, 400);
  }
  const choice = typeof rawChoice === 'string' ? rawChoice : undefined;
  if (graphId === PROGRAM_ASKS) {
    const question = programQuestions().find((one) => one.runId === runId), { nodeId, since } = body as { nodeId?: unknown; since?: unknown };
    if (!question) return jsonResponse({ error: 'already-decided' }, 409);
    if ((nodeId !== undefined && nodeId !== question.nodeId) || (since !== undefined && since !== question.since)) return jsonResponse({ error: 'changed', message: 'this is another question' }, 409);
    // Any answer to a question with choices sets something going; only a plain no is free.
    const { gap } = question.irreversible && (decision === 'approved' || choice !== undefined)
      ? fingerGap(req, body, { kind: 'graph', id: [graphId, runId, question.nodeId, question.since].join('/'), answer: choice ?? decision, text: choice === undefined ? question.message : `${question.message}\n${choice}` }) : { gap: null };
    if (gap) { debug.log('approvals.graph', 'refused', { reason: 'finger-needed', graphId, runId }); return gapAnswer(req, gap); }
    if (!answerProgram(runId, decision === 'approved', choice, phoneKeyOf(req))) return jsonResponse({ error: 'invalid-choice' }, 409);
    (deps.decisions ?? defaultDecisionRing).record({ graphId, runId, nodeId: question.nodeId, decision });
    debug.log('approvals.graph', 'decided', { graphId, runId, decision, by: `pwa:${authReason}` });
    return jsonResponse({ graphId, runId, decision });
  }
  const root = deps.root ?? effectiveInstanceRoot();
  const state = readRun(root, graphId, runId);
  if (!state) return jsonResponse({ error: 'not-found' }, 404);
  if (!undecided(state, root)) return jsonResponse({ error: 'already-decided' }, 409);
  const nodeId = state.pending!.nodeId;
  // Optional: the step the person was looking at. A run that moved on to its next approval is never answered by the old card.
  const seen = body as { nodeId?: unknown; since?: unknown };
  const named = seen.nodeId !== undefined || seen.since !== undefined;
  if (named && ((seen.nodeId !== undefined && seen.nodeId !== nodeId) || (seen.since !== undefined && seen.since !== state.pending!.since))) {
    debug.log('approvals.graph', 'refused', { reason: 'changed', graphId, runId, nodeId });
    return jsonResponse({ error: 'changed', message: 'this run is waiting on a different approval now' }, 409);
  }
  if (graphId === EVENT_RULE_GRAPH && choice !== undefined) {
    const input = state.input as { event?: unknown; ruleChoices?: unknown } | undefined;
    if (Array.isArray(input?.ruleChoices)) {
      const asked = input.ruleChoices.find((item: unknown) => item && typeof item === 'object' && 'label' in item && item.label === choice);
      const current = deps.ruleChoiceCurrent ?? (await import('./event-rules.js')).eventRulesForChat()?.choiceCurrent;
      if (!current) return jsonResponse({ error: 'unavailable' }, 503);
      if (!asked || typeof input.event !== 'string' || !current(input.event, asked)) return jsonResponse({ error: 'choice-gone', message: '이 답은 이제 없어요' }, 409);
    }
  }
  // What is signed is the question, the input it was asked about, and where the chosen answer leads: the same key with another result is another question.
  const leads = choice === undefined ? undefined : state.pending!.choices?.find(option => option.key === choice)?.exit;
  const input = state.input as { ownCall?: unknown; needsFinger?: unknown; ruleChoiceOwnCalls?: unknown } | undefined;
  const choiceOwnCall = Array.isArray(input?.ruleChoiceOwnCalls) && input.ruleChoiceOwnCalls.includes(choice);
  const ownCall = (graphId === ACTION_GRAPH && input?.ownCall === true) || (graphId === EVENT_RULE_GRAPH && (input?.needsFinger === true || choiceOwnCall));
  const finger = decision === 'approved' && (ownCall || finalYes(loadApprovalGradePolicy(), graphId, state.pending!))
    ? fingerGap(req, body, { kind: 'graph', id: [graphId, runId, nodeId, state.pending!.since, state.pending!.inputSha256 ?? ''].join('/'), answer: choice ?? decision,
      text: choice === undefined ? state.pending!.message : `${state.pending!.message}\n${choice} → ${leads ?? '?'}` }) : { gap: null, signed: false };
  const gap = finger.gap ?? (ownCall && decision === 'approved' && !('signed' in finger && finger.signed) ? {} : null);
  if (gap) {
    debug.log('approvals.graph', 'refused', { reason: 'finger-needed', graphId, runId, nodeId });
    return gapAnswer(req, gap);
  }
  // The runner reads the run again and claims one visit from that single read: naming the visit compared above is what
  // keeps this answer off a step the run reached in between.
  const expected = named ? { nodeId, visit: state.path.filter(step => step === nodeId).length } : undefined;
  try {
    const decide = () => (deps.decide ?? decideGraphApproval)(graphId, runId, decision, `pwa:${authReason}`, root, expected, choice);
    if (ownCall && 'signed' in finger && finger.signed) withFingerAuthorization({ graph: graphId, run: runId, node: nodeId, input: state.pending!.inputSha256 ?? '' }, decide);
    else decide();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return jsonResponse({ error: 'not-found' }, 404);
    // The runner already logged graph.approval/choice-refused; the run stays undecided.
    if (error instanceof Error && /^(HITL |unknown HITL choice|a HITL choice)/.test(error.message)) {
      debug.log('approvals.graph', 'refused', { reason: 'invalid-choice', graphId, runId, nodeId, decision,
        ...(choice === undefined ? {} : { choice }), by: `pwa:${authReason}` });
      return jsonResponse({ error: 'invalid-choice', message: error.message }, 409);
    }
    if (error instanceof Error && error.message.startsWith('run is not awaiting an undecided approval:')) return jsonResponse({ error: 'already-decided' }, 409);
    throw error;
  }
  (deps.decisions ?? defaultDecisionRing).record({ graphId, runId, nodeId, decision });
  debug.log('approvals.graph', 'decided', { graphId, runId, nodeId, decision, by: `pwa:${authReason}` });
  return jsonResponse({ graphId, runId, decision });
}

/** EV10d — `PUT …/:graphId/:runId/feed-draft` (사람 수정 저장) · `GET …/:graphId/:runId/media?path=` (초안 미디어). */
async function handleFeed(req: Request, url: URL, rawGraphId: string, rawRunId: string, kind: 'feed-draft' | 'media', deps: GraphApprovalsDeps): Promise<Response> {
  let graphId: string;
  let runId: string;
  try { graphId = decodeURIComponent(rawGraphId); runId = decodeURIComponent(rawRunId); }
  catch { return jsonResponse({ error: 'not-found' }, 404); }
  if (!validSegment(graphId) || !validSegment(runId)) return jsonResponse({ error: 'not-found' }, 404);
  const root = deps.root ?? effectiveInstanceRoot();
  const state = readRun(root, graphId, runId);
  const folder = state && isFeedPreviewMessage(state.pending?.message ?? '') ? feedFolderFor(state, deps.configDir ?? getElanousConfigDir()) : null;
  if (!state || !folder) {
    debug.log('approvals.feed', 'refused', { graphId, reason: 'not-feed' });
    return jsonResponse({ error: 'not-found' }, 404);
  }
  if (kind === 'media') {
    if (req.method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
    const file = resolveFeedMedia(folder, url.searchParams.get('path') ?? '');
    if (!file) {
      debug.log('approvals.feed', 'refused', { graphId, reason: 'media-path' });
      return jsonResponse({ error: 'not-found' }, 404);
    }
    debug.log('approvals.feed', 'media-served', { graphId });
    return new Response(Bun.file(file), { headers: { 'content-type': mediaContentType(file), 'cache-control': 'private, max-age=60' } });
  }
  if (req.method !== 'PUT') return jsonResponse({ error: 'method-not-allowed' }, 405);
  const authReason = deps.authReason?.(req);
  if (!authReason || !DECISION_AUTH_REASONS.has(authReason)) {
    debug.log('approvals.feed', 'refused', { graphId, reason: 'pairing-required' });
    return jsonResponse({ error: 'pairing-required' }, 403);
  }
  if (!undecided(state, root)) return jsonResponse({ error: 'already-decided' }, 409);
  const current = readFeedDraft(folder);
  if (!current) return jsonResponse({ error: 'not-found' }, 404);
  let body: unknown;
  try { body = await req.json(); }
  catch { return jsonResponse({ error: 'bad_request' }, 400); }
  const result = applyFeedEdit(current, body);
  if (!result.ok) {
    debug.log('approvals.feed', 'refused', { graphId, reason: result.error });
    return jsonResponse({ error: result.error }, 400);
  }
  writeFeedDraft(folder, result.draft);
  debug.log('approvals.feed', 'draft-saved', { graphId, revision: result.draft.revision });
  const { folder: _folder, ...feed } = result.draft;
  return jsonResponse({ graphId, runId, feed });
}
