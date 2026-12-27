// ELANOUS-BROWSER-STEP-RECEIPTS — every browser action (desktop agent tab · companion tab) and every world verb leaves one
// graph-node-shaped receipt: kind · input · result · screenshot reference · verdict · brain. Receipts make three things possible:
//   «what it did so far» (any surface lists them) · «promote this step to a graph node» (verify · human · subgraph · autopsy →
//   a graph runner YAML) · step decision cards that any surface answers (desktop · side panel · CLI · Telegram's card shape).
// Storage = two append-only JSON-lines files under <config dir>/<receipts.dir>/ (steps · cards). No daemon needed; the desktop,
// the companion hub and the CLI share them. Card state = the last line for that card id (append-only, fold on read).

import type { CursorStatus } from '../browser-shared/browser-agent-cursor.js';
import { browserApprovalWords } from '../browser-shared/browser-approval-words.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { stringify as toYaml } from 'yaml';
import type { BrowserBrainReceipt } from '../nexus/worker-registry/browser-router-step.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { PageContext, PromoteKind, StepKind, WorldPolicy } from './policy.js';

export type StepSurface = 'desktop' | 'companion' | 'cli';
export type StepStatus = 'ok' | 'failed' | 'refused' | 'waiting' | 'declined';
export const BROWSER_RUN_COMPLETE = 'run-complete';

export interface BrainPick { id: string; model: string; why: string }
export interface StepReceipt {
  approvalLocale?: string;
  id: string;
  run: string;
  actorId?: string;
  at: string;
  surface: StepSurface;
  kind: StepKind;
  /** The verb id (world verbs) or the browser action (open · click · type · snapshot · screenshot · navigate · …). */
  action: string;
  /** The Elanous tool behind it (MCP tool · `elanous <argv>` · local) — absent for plain browser actions. */
  tool?: string;
  url: string;
  title: string;
  input: string;
  status: StepStatus;
  result: string;
  code?: string;
  ms: number;
  costUsd?: number;
  shot?: string;
  /** SHA-256 of the saved frame bytes; null means no frame was captured. */
  frameHash?: string | null;
  /** Per-step JSON artifact, ordered by receipt time within a run. */
  cursorTrace?: string;
  brain?: BrainPick | { refused: string };
  brainRouting?: BrowserBrainReceipt;
  card?: string;
  cursor?: CursorStatus;
  resultOnPage?: boolean;
}

/** Only finite coordinates cross the receipt boundary; labels and page values never do. */
export function receiptCursorPoint(result: Record<string, unknown>): { x: number; y: number } | undefined {
  const point = result.cursorPoint ?? result;
  if (!point || typeof point !== 'object') return undefined;
  const { x, y } = point as Record<string, unknown>;
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y) ? { x, y } : undefined;
}

export type CardStatus = 'pending' | 'approved' | 'declined' | 'expired';
export interface StepCard {
  id: string;
  createdAt: string;
  expiresAt: string;
  surface: StepSurface;
  verb: string;
  question: string;
  detail: string;
  url: string;
  title: string;
  /** The page context the step runs with once approved (any process that approves it runs it). */
  ctx: PageContext;
  status: CardStatus;
  manualBrowserAction?: true;
  /** The existing chat permission door alone may authorize its in-memory continuation. */
  chatBrowserAction?: true;
  approvalLocale?: string;
  browserTarget?: 'person-browser';
  answeredVia?: string;
  answeredAt?: string;
  /** The receipt of the run that followed the answer. */
  receipt?: string;
}

/** A card as text + buttons — the same shape the decision-card transports (Telegram · Discord · web push) render. */
export interface StepCardView { text: string; buttons: Array<Array<{ label: string; data: string }>> }
export const STEP_CARD_PREFIX = 'bstep:';

const newId = (prefix: string, now: Date) => `${prefix}-${now.getTime().toString(36)}-${randomBytes(3).toString('hex')}`;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Optional correlation carried through a browser actor's existing command inbox. */
export const validBrowserActorKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.:-]{0,127}$/.test(value);

export function browserRunContext(args: Record<string, unknown>): { run: string; actorId: string } | undefined {
  return validBrowserActorKey(args.runId) && validBrowserActorKey(args.actorId) ? { run: args.runId, actorId: args.actorId } : undefined;
}

function readLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const out: T[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as T); } catch { /* a torn line is skipped */ }
  }
  return out;
}

export interface SavedPageRecipe {
  schema: 'recipe@1'; kind: 'web'; source: 'person'; id: string; at: string; title: string;
  steps: [{ verb: 'open'; url: string }];
}

export class StepLedger {
  readonly dir: string;
  private readonly lastRun = new Map<StepSurface, { run: string; atMs: number }>();

  constructor(
    configDir: string,
    private readonly policy: Pick<WorldPolicy, 'receipts' | 'consent' | 'promote'>,
    private readonly now: () => Date = () => new Date(),
    private readonly watchStore?: { appendEvent(event: Parameters<WorkerRegistryStore['appendEvent']>[0]): unknown },
  ) {
    this.dir = join(configDir, policy.receipts.dir);
  }

  private path(name: string): string { return join(this.dir, name); }

  /** The actor reports completion after its final step has settled. */
  completeRun(run: string, actorId: string, url: string, opts?: { resultOnPage?: boolean }): StepReceipt {
    return this.record({
      run, actorId, url, surface: 'cli', kind: 'act', action: BROWSER_RUN_COMPLETE,
      title: '', input: '', status: 'ok', result: 'Browser run completed.', ms: 0,
      ...(opts?.resultOnPage !== undefined ? { resultOnPage: opts.resultOnPage } : {}),
    });
  }

  /** The run a new step on this surface belongs to: the surface's last run unless it went quiet for run_idle_ms. */
  private runFor(surface: StepSurface, nowMs: number): string {
    let last = this.lastRun.get(surface);
    if (!last) {
      const prev = this.list({ surface }).find(step => step.actorId === undefined);
      if (prev) last = { run: prev.run, atMs: Date.parse(prev.at) };
    }
    const run = last && nowMs - last.atMs <= this.policy.receipts.runIdleMs ? last.run : newId('r', new Date(nowMs));
    this.lastRun.set(surface, { run, atMs: nowMs });
    return run;
  }

  /** Append one receipt (inputs and results are cut to the policy sizes; a screenshot is saved next to the ledger). */
  record(step: Omit<StepReceipt, 'id' | 'run' | 'at' | 'shot' | 'frameHash' | 'cursorTrace'> & { run?: string; shotPng?: string; cursorPoint?: { x: number; y: number } }): StepReceipt {
    const now = this.now();
    const r = this.policy.receipts;
    mkdirSync(this.dir, { recursive: true });
    const id = newId('s', now);
    let shot: string | undefined;
    let frameHash: string | null = null;
    if (step.shotPng) {
      mkdirSync(this.path(r.shotsDir), { recursive: true });
      shot = join(this.path(r.shotsDir), `${id}.png`);
      const frame = Buffer.from(step.shotPng, 'base64');
      writeFileSync(shot, frame);
      frameHash = createHash('sha256').update(frame).digest('hex');
    }
    const { shotPng: _png, cursorPoint, run: givenRun, ...rest } = step;
    const point = receiptCursorPoint({ cursorPoint });
    const cursorTrace = this.path(`${id}.cursor.json`);
    const receipt: StepReceipt = {
      ...rest,
      id,
      run: givenRun ?? this.runFor(step.surface, now.getTime()),
      at: now.toISOString(),
      frameHash, cursorTrace,
      input: cut(step.input, r.inputChars),
      result: cut(step.result, r.resultChars),
      ...(shot ? { shot } : {}),
    };
    writeFileSync(cursorTrace, JSON.stringify({
      schema: 1, receipt: id, run: receipt.run, at: receipt.at,
      points: point ? [point] : [],
    }));
    appendFileSync(this.path(r.ledger), `${JSON.stringify(receipt)}\n`);
    this.watchStore?.appendEvent({
      workerId: receipt.actorId ?? `browser:${receipt.surface}:${receipt.run}`,
      type: receipt.action === BROWSER_RUN_COMPLETE ? 'result' : 'tool',
      toState: receipt.action === BROWSER_RUN_COMPLETE
        ? 'done'
        : receipt.status === 'ok'
          ? 'working'
          : receipt.status === 'waiting'
            ? 'needs-approval'
            : 'failed',
      eventId: receipt.id,
      detail: JSON.stringify({ surface: receipt.surface, kind: receipt.kind, action: receipt.action, status: receipt.status, url: receipt.url }),
    });
    return receipt;
  }

  /** Newest first. */
  list(filter: { run?: string; surface?: StepSurface; limit?: number } = {}): StepReceipt[] {
    const all = readLines<StepReceipt>(this.path(this.policy.receipts.ledger))
      .filter((s) => (!filter.run || s.run === filter.run) && (!filter.surface || s.surface === filter.surface))
      .reverse();
    return filter.limit ? all.slice(0, filter.limit) : all;
  }

  get(id: string): StepReceipt | null {
    return readLines<StepReceipt>(this.path(this.policy.receipts.ledger)).find((s) => s.id === id) ?? null;
  }

  /* ── step decision cards ── */

  raiseCard(c: Omit<StepCard, 'id' | 'createdAt' | 'expiresAt' | 'status'>, ttlMs = this.policy.consent.cardTtlMs): StepCard {
    const now = this.now();
    mkdirSync(this.dir, { recursive: true });
    const card: StepCard = { ...c, id: newId('c', now), createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + ttlMs).toISOString(), status: 'pending' };
    appendFileSync(this.path(this.policy.receipts.cards), `${JSON.stringify(card)}\n`);
    return card;
  }

  /** Every card in its latest state (an unanswered card past its time reads as expired). Newest first. */
  cards(filter: { status?: CardStatus } = {}): StepCard[] {
    const latest = new Map<string, StepCard>();
    for (const c of readLines<StepCard>(this.path(this.policy.receipts.cards))) latest.set(c.id, { ...latest.get(c.id), ...c });
    const nowMs = this.now().getTime();
    return [...latest.values()]
      .map((c) => (c.status === 'pending' && Date.parse(c.expiresAt) < nowMs ? { ...c, status: 'expired' as const } : c))
      .filter((c) => !filter.status || c.status === filter.status)
      .reverse();
  }

  card(id: string): StepCard | null { return this.cards().find((c) => c.id === id) ?? null; }

  /** Record the answer. Only a pending card can be answered — the first answer wins, whatever the surface. */
  answerCard(id: string, answer: 'approve' | 'decline', via: string): { ok: true; card: StepCard } | { ok: false; reason: string } {
    const card = this.card(id);
    if (!card) return { ok: false, reason: `no step card ${id}` };
    if (card.status !== 'pending') return { ok: false, reason: `card ${id} is already ${card.status}${card.answeredVia ? ` (via ${card.answeredVia})` : ''}` };
    const answered: StepCard = { ...card, status: answer === 'approve' ? 'approved' : 'declined', answeredVia: via, answeredAt: this.now().toISOString() };
    appendFileSync(this.path(this.policy.receipts.cards), `${JSON.stringify(answered)}\n`);
    return { ok: true, card: answered };
  }

  linkCardReceipt(id: string, receipt: string): void {
    const card = this.card(id);
    if (card) appendFileSync(this.path(this.policy.receipts.cards), `${JSON.stringify({ ...card, receipt })}\n`);
  }

  /** Explicitly saved navigation steps; no page contents, selection or field values. */
  savedPageSteps(): SavedPageRecipe[] {
    return readLines<SavedPageRecipe>(this.path('page-recipes.jsonl'));
  }

  savePageStep(page: { url: string; title: string }): SavedPageRecipe {
    const url = new URL(page.url);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Share a web page without embedded credentials before saving a step.');
    }
    const now = this.now();
    const row: SavedPageRecipe = {
      schema: 'recipe@1', kind: 'web', source: 'person', id: newId('recipe', now),
      at: now.toISOString(), title: page.title, steps: [{ verb: 'open', url: url.href }],
    };
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    appendFileSync(this.path('page-recipes.jsonl'), `${JSON.stringify(row)}\n`, { mode: 0o600 });
    return row;
  }

  /* ── promotion ── */

  /**
   * «Promote this step to a graph node»: the chosen receipts (in the order given) become graph runner nodes of `kind`, chained
   * one after another, in one graph YAML under <receipts.graphs_dir>/. `validate` (the graph runner's parser) refuses a bad graph.
   */
  promote(ids: readonly string[], kind: PromoteKind, validate?: (yaml: string) => string[]): { ok: true; path: string; yaml: string; graphId: string } | { ok: false; reason: string } {
    if (ids.length === 0) return { ok: false, reason: 'name at least one step' };
    const steps: StepReceipt[] = [];
    for (const id of ids) {
      const s = this.get(id);
      if (!s) return { ok: false, reason: `no step ${id}` };
      steps.push(s);
    }
    const yaml = promotedGraphYaml(steps, kind, this.policy);
    const graphId = /graph_id: (\S+)/.exec(yaml)![1]!;
    const errors = validate ? validate(yaml) : [];
    if (errors.length) return { ok: false, reason: `the graph runner refused the graph: ${errors.join(' · ')}` };
    const dir = this.path(this.policy.receipts.graphsDir);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${graphId}.yaml`);
    writeFileSync(path, yaml);
    return { ok: true, path, yaml, graphId };
  }
}

/** Graph runner YAML for promoted steps (graphs/catalog/node-kinds.yaml shapes · node_id is opaque, the step id is kept in input). */
export function promotedGraphYaml(steps: readonly StepReceipt[], kind: PromoteKind, policy: Pick<WorldPolicy, 'promote'>): string {
  const shape = policy.promote.kinds[kind];
  const graphId = `browser-steps-${steps[0]!.run.replace(/[^a-z0-9-]/gi, '').toLowerCase()}-${kind}`;
  const nodes = steps.map((s, i) => ({
    node_id: `b_${kind}${String(i + 1).padStart(2, '0')}`,
    ...structuredClone(shape),
    max_visits: policy.promote.maxVisits,
    input: { step: s.id, action: s.action, url: s.url, title: s.title, ask: s.input, observed: s.result, ...(s.shot ? { screenshot: s.shot } : {}) },
  }));
  const edges = nodes.slice(1).map((n, i) => ({ from: nodes[i]!.node_id, to: n.node_id }));
  const doc = {
    graph_id: graphId,
    version: 2,
    entry_node: nodes[0]!.node_id,
    terminal_nodes: [nodes[nodes.length - 1]!.node_id],
    nodes,
    edges,
  };
  return `# Promoted from browser steps (ELANOUS-BROWSER-STEP-RECEIPTS) · run ${steps[0]!.run} · kind ${kind}\n${toYaml(doc, { lineWidth: 0 })}`;
}

/** The card as text + buttons (product text — English). Telegram/Discord/web push render this shape; the data is `bstep:<id>:<answer>`. */
export function stepCardView(card: StepCard): StepCardView {
  if (card.chatBrowserAction) {
    const text = card.status === 'pending' ? 'The approval card is in this chat.' : card.status === 'approved' ? 'Approved in the chat'
      : card.status === 'declined' ? 'Declined in the chat' : 'Approval expired';
    return { text: `${browserApprovalWords(text, card.approvalLocale)}\n${card.detail}\n${card.url}`, buttons: [] };
  }
  const lines = [
    card.question,
    card.detail,
    '',
    `Page: ${card.title ? `${card.title} — ` : ''}${card.url}`,
    `Asked from: ${card.surface} · expires ${card.expiresAt.slice(0, 16).replace('T', ' ')} UTC`,
  ];
  if (card.status !== 'pending') lines.push(`Answered: ${card.status}${card.answeredVia ? ` (${card.answeredVia})` : ''}`);
  return {
    text: lines.join('\n'),
    buttons: card.status === 'pending'
      ? [[{ label: 'Approve', data: `${STEP_CARD_PREFIX}${card.id}:approve` }, { label: 'Decline', data: `${STEP_CARD_PREFIX}${card.id}:decline` }]]
      : [],
  };
}

/** A button press from any surface → card id + answer (null = not a step card button). */
export function parseStepCardTap(data: string): { id: string; answer: 'approve' | 'decline' } | null {
  const m = /^bstep:(c-[a-z0-9]+-[a-f0-9]+):(approve|decline)$/.exec(data);
  return m ? { id: m[1]!, answer: m[2] as 'approve' | 'decline' } : null;
}

/** One line per receipt (CLI · side panel · chat). */
export function receiptLine(s: StepReceipt): string {
  const brain = s.brain ? ('refused' in s.brain ? ' · brain: none' : ` · brain ${s.brain.id}`) : '';
  return `${s.at.slice(11, 19)} ${s.status.padEnd(8)} ${s.kind.padEnd(9)} ${s.action}${s.tool ? ` (${s.tool})` : ''} · ${s.ms} ms${brain}${s.card ? ` · card ${s.card}` : ''} — ${s.result.split('\n')[0]!.slice(0, 120)}`;
}
