/**
 * HQ move — handback path as graph nodes (DR-MOVE-AS-GRAPH · 대표 12-13 22:4x «복귀도 그래프 러너로»).
 *
 * graphs/hq/move-handback.yaml is the handback half of `hq-move` (내부 문서 `HQ-MOVE` §R). The 12-13 cloud DR
 * drill returned by hand (R0~R5) and its 18:18 rollback stopped at `hq handback` ⑤b; every hand step and failure of that
 * night is one node here. Judgement (direction pin, home-item diff, autopsy routing, mail loss) lives in this file; every
 * side effect is one port, so the SimKit scenes drive the same handlers with fake hosts and the live run drives them with
 * the command ports in move-handback-live.ts. Each node appends one receipt line to `<runsRoot>/<runId>.handback.jsonl`.
 * ⛔ No shadow mode: dry-run reads facts and records «would do»; apply moves the lease.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { InProcessHandler, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';
import { runGraph } from '../graph-runner/runner.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');
export const HQ_HANDBACK_GRAPH_PATH = join(REPO_ROOT, 'graphs/hq/move-handback.yaml');

export interface HandbackInput {
  /** Host that holds the lease now (cloud/standby HQ). */
  readonly from: string;
  /** Primary HQ host the lease returns to. */
  readonly to: string;
  /** Start of the split (lease left `to`) — mail/ledger rows after this instant are reconciled. ISO-8601. */
  readonly gapStartIso: string;
  readonly tailMaxAgeMin?: number;
  readonly mirrorMaxAgeMin?: number;
  /** State-home entries that are allowed to exist only on `from` (12-13: 15 items were missing on the new home). */
  readonly homeItemsIgnore?: readonly string[];
  readonly crownDeadlineMin?: number;
  readonly workFlow?: { readonly windowMin?: number; readonly pollSec?: number; readonly review?: number; readonly pregate?: number; readonly land?: number };
  /** What to do with the standby/cloud host after return — default keep (warm standby state, VMs stopped). */
  readonly standbyAfter?: 'keep' | 'restore';
}

export interface MailPrint { readonly id: number; readonly print: string }
/** A gate-desk job row (`eln job status --json`) — only the fields the reconcile reads. */
export interface DeskJob {
  readonly key: string;
  readonly kind: string;
  readonly by: string;
  readonly status: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly submittedAt?: string;
}
export interface Observed {
  readonly holder: string | null;
  readonly generation: number | null;
  readonly fromReachable: boolean;
  readonly toReachable: boolean;
  readonly tailAgeMin: number | null;
  readonly mirrorAgeMin: number | null;
  /** Mail written on `from` (the acting HQ) since gapStart. */
  readonly fromMail: readonly MailPrint[];
  /** Mail written on `to` by unfenced writers since gapStart (12-13: 9+ rows). */
  readonly toGapMail: readonly MailPrint[];
  readonly measurement?: string;
}
/** `hq handback` dry-run: resolved direction ⊕ whether every pre-transfer check passed (failedStep = first failed). */
export interface HandbackPlan { readonly from: string; readonly to: string; readonly ok?: boolean; readonly failedStep?: string; readonly measurement: string }
export interface Step { readonly ok: boolean; readonly measurement: string; readonly code?: string }
export interface HandbackApply extends Step { readonly failedStep?: string; readonly mailMerged?: number }

export interface HandbackPorts {
  observe(input: HandbackInput): Promise<Observed> | Observed;
  /** Top-level entries of the state home on each host. */
  homeItems(input: HandbackInput): Promise<{ from: readonly string[]; to: readonly string[] }> | { from: readonly string[]; to: readonly string[] };
  /**
   * Universe the primary's HQ services will run in (their launchd/systemd env resolved like the CLI does) and the LLM
   * provider that universe gets. 12-13 23:01: services came back as instance=test → test-fake-llm → review 0.
   */
  universe(input: HandbackInput): Promise<{ instance: string; llm: string; measurement: string }> | { instance: string; llm: string; measurement: string };
  /** Start the core four on `to` WITHOUT the lease on spare ports and stop them again (12-13 T4). */
  trialStart(input: HandbackInput): Promise<{ up: number; total: number; failed: readonly string[] }> | { up: number; total: number; failed: readonly string[] };
  crownRaise(summary: string): Promise<{ decisionId: string }> | { decisionId: string };
  crownWait(decisionId: string, deadlineMs: number): Promise<'yes' | 'no' | 'timeout'> | 'yes' | 'no' | 'timeout';
  /** Merge review · waiver · receipt · overcap ledgers from → to (append, id de-dup). */
  finalSync(input: HandbackInput): Promise<Step & { conflicts?: number }> | (Step & { conflicts?: number });
  /** `hq handback` dry-run: the direction the CLI would take with the configured declaration. */
  handbackPlan(input: HandbackInput): Promise<HandbackPlan> | HandbackPlan;
  handbackApply(input: HandbackInput): Promise<HandbackApply> | HandbackApply;
  /** 12-13 18:18 proven order: stop `from` units → lease release (CAS) → return sync → acquire on `to`. */
  manualHandback(input: HandbackInput, generation: number): Promise<Step> | Step;
  lease(): Promise<{ holder: string | null; generation: number | null }> | { holder: string | null; generation: number | null };
  startServices(input: HandbackInput): Promise<Step & { up: number; total: number }> | (Step & { up: number; total: number });
  /** Running telegram main-bot pollers per host. */
  pollers(input: HandbackInput): Promise<Record<string, number>> | Record<string, number>;
  stopPoller(host: string): Promise<Step> | Step;
  entryRetarget(input: HandbackInput): Promise<Step & { upstream?: string }> | (Step & { upstream?: string });
  workFlow(input: HandbackInput, sinceIso: string): Promise<{ review: number; pregate: number; land: number }> | { review: number; pregate: number; land: number };
  /** Hosts where land-train-serve runs (two trains = refused). */
  /** Hosts whose land-train-serve may DEPART — a process ⊕ a departure right (lease holder, or the current-generation
   *  drill designation · #46210). A process fenced by the lease (`train.serve-fenced run:false`) is not a train: counting
   *  it would refuse every return as dual-train (12-14 contract ③). */
  trainHosts(input: HandbackInput): Promise<readonly string[]> | readonly string[];
  /** Tonight's temporary devices — each named and measured. */
  cleanup(input: HandbackInput): Promise<{ items: readonly (Step & { name: string })[] }> | { items: readonly (Step & { name: string })[] };
  /** One backup tail ⊕ incr on the returned HQ right after the return (the preflight let the tail age by the service window). */
  backupOnce?(input: HandbackInput): Promise<Step> | Step;
  /** Gate-desk jobs on a host (`from` = acting HQ desk · `to` = primary desk). */
  listJobs(input: HandbackInput, side: 'from' | 'to'): Promise<readonly DeskJob[]> | readonly DeskJob[];
  cancelJobs(input: HandbackInput, keys: readonly string[]): Promise<Step> | Step;
  /** Re-submit on the primary desk (same kind · params · by). */
  /** `ownerSkipped` = refused because another owner re-submits that job itself (e.g. version-scoped sim-scene → judge-butler). */
  submitJobs(input: HandbackInput, jobs: readonly DeskJob[]): Promise<Step & { submitted: number; ownerSkipped?: number }> | (Step & { submitted: number; ownerSkipped?: number });
  /** Mail fingerprints on `to` since gapStart after the return. */
  mailAfter(input: HandbackInput): Promise<readonly MailPrint[]> | readonly MailPrint[];
  /** Re-post rows that are missing on `to` (eln msg post with [DR-replay] tail). */
  mailReplay(input: HandbackInput, rows: readonly MailPrint[]): Promise<Step> | Step;
  standbyApply(input: HandbackInput, choice: 'keep' | 'restore'): Promise<Step> | Step;
  stopVms(input: HandbackInput): Promise<Step> | Step;
  /** Re-promote to `from` (C4 path) when the primary cannot carry work. */
  backToCloud(input: HandbackInput): Promise<Step> | Step;
  sleep?(ms: number): Promise<void>;
  nowMs?(): number;
}

export interface HandbackReceipt {
  readonly nodeId: string;
  readonly status: 'done' | 'dry-run' | 'failed' | 'skipped' | 'chosen';
  readonly measurement: string;
  readonly code?: string;
  readonly at: string;
}

const observeNode = 'r0-observe';
const preflightNode = 'r0-preflight';
const finalSyncNode = 'r1-final-sync';
const trainNode = 'r4-train';
const interrupted = 'interrupted';

export interface HandbackFailure { readonly nodeId: string; readonly code: string; readonly measurement: string; readonly visit: number }

export type AutopsyExit = 'stay' | 'retry-sync' | 'retry-handback' | 'manual-handback' | 'retry-services' | 'retry-entry'
  | 'retry-mail' | 'retry-jobs' | 'back-to-cloud' | 'hold' | 'failed';

/** Deterministic autopsy: the failed node and its code pick the next move (no LLM — causes are measured). */
export function classifyHandbackFailure(f: HandbackFailure, leaseHolder: string | null, input: Pick<HandbackInput, 'from' | 'to'>): AutopsyExit {
  switch (f.nodeId) {
    case observeNode: case preflightNode: case 'r0-crown-card': return 'stay';
    case finalSyncNode:
      return (f.code === 'conflict' || f.code === 'transient') && f.visit < 2 ? 'retry-sync' : 'stay';
    case 'r2-handback':
      if (f.code === 'direction' || f.code === 'plan') return 'stay';
      if (f.code === 'services-lookup') return 'manual-handback'; // ⑤b tg-op-bot not-found (12-13 18:18)
      if (leaseHolder === null) return 'back-to-cloud'; // released but not acquired — re-acquire where the data is
      if (f.code === 'lease-changed' && f.visit < 2) return 'retry-handback';
      if (leaseHolder === input.from) return 'stay';
      return 'hold';
    case 'r2-manual-handback': return leaseHolder === null ? 'back-to-cloud' : 'hold';
    case 'r3-services':
      if ((f.code === 'port-conflict' || f.code === 'dual-poller' || f.code === 'transient') && f.visit < 2) return 'retry-services';
      return 'back-to-cloud';
    case 'r3-entry': return f.visit < 2 ? 'retry-entry' : 'hold';
    case trainNode: return 'hold';
    case 'r4-cleanup': return 'hold';
    case 'r4-jobs': return f.code === 'requeue' && f.visit < 2 ? 'retry-jobs' : 'hold';
    case 'r4-mail-check': return f.code === 'replayed' && f.visit < 2 ? 'retry-mail' : 'hold';
    case 'r5-stop-vms': return 'hold';
    case interrupted: return 'hold';
    default: return 'failed';
  }
}

/** Mail rows from either side that are not on `to` after the return. Fingerprint = sender·receiver·body hash. */
export function missingMail(before: { fromMail: readonly MailPrint[]; toGapMail: readonly MailPrint[] }, after: readonly MailPrint[]): MailPrint[] {
  const have = new Set(after.map((m) => m.print));
  const seen = new Set<string>();
  const missing: MailPrint[] = [];
  for (const m of [...before.fromMail, ...before.toGapMail]) {
    if (have.has(m.print) || seen.has(m.print)) continue;
    seen.add(m.print);
    missing.push(m);
  }
  return missing;
}

/** Home entries on `from` that the new home lacks (12-13 20:51: backup-key · signing · acp-token … 15 items). */
/** Home items that are host-specific by definition — never «missing» on the return host (`host-local.list` names the
 *  entries one host keeps across its own promote swap · MOVE-HANDBACK-PREFLIGHT 12-14). */
export const HOST_SPECIFIC_HOME_ITEMS: readonly string[] = ['host-local.list'];

/** Tail age the return accepts: the base bound plus the minutes the cloud HQ served since the gap started — the cloud
 *  tail does not run on the return host's schedule, and the return sync carries that window (MOVE-HANDBACK-PREFLIGHT). */
export function handbackTailAllowanceMin(input: Pick<HandbackInput, 'tailMaxAgeMin' | 'gapStartIso'>, nowMs: number): { base: number; window: number; max: number } {
  const base = input.tailMaxAgeMin ?? 45;
  const start = Date.parse(input.gapStartIso);
  const window = Number.isFinite(start) ? Math.max(0, Math.ceil((nowMs - start) / 60_000)) : 0;
  return { base, window, max: base + window };
}

export function missingHomeItems(items: { from: readonly string[]; to: readonly string[] }, ignore: readonly string[] = []): string[] {
  const to = new Set(items.to);
  ignore = [...HOST_SPECIFIC_HOME_ITEMS, ...ignore];
  // `*` in an ignore entry matches any run of characters (e.g. `*.bak-*` for tonight's backup copies).
  const skip = ignore.map((p) => new RegExp(`^${p.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`));
  return items.from.filter((name) => !to.has(name) && !skip.some((re) => re.test(name))).sort();
}

const jobSig = (j: DeskJob) => `${j.kind}|${j.params?.pr ?? ''}|${j.params?.head ?? j.key}`;
const jobPr = (j: DeskJob) => `${j.kind}|${j.params?.pr ?? j.key}`;
const LIVE = new Set(['queued', 'running', 'done']);

/**
 * Gate-desk reconcile after the return (12-13 09:32 defect, both directions). No kind literal — jobs match by kind·pr·head.
 *  cancel  = primary jobs queued during the gap whose same job already ran (or runs) on the cloud desk (no double run).
 *  requeue = cloud jobs still queued, newest head per kind·pr, that the primary desk does not hold live (no loss).
 */
export function planJobReconcile(fromJobs: readonly DeskJob[], toJobs: readonly DeskJob[], gapStartIso: string): { cancel: DeskJob[]; requeue: DeskJob[] } {
  const cloudRan = new Set(fromJobs.filter((j) => j.status !== 'queued' && j.status !== 'cancelled').map(jobSig));
  const cancel = toJobs.filter((j) => j.status === 'queued' && (j.submittedAt ?? '') >= gapStartIso && cloudRan.has(jobSig(j)));
  const cancelled = new Set(cancel.map((j) => j.key));
  const toLive = new Set(toJobs.filter((j) => LIVE.has(j.status) && !cancelled.has(j.key)).map(jobSig));
  const newest = new Map<string, DeskJob>();
  for (const j of fromJobs) {
    if (j.status !== 'queued') continue;
    const prior = newest.get(jobPr(j));
    if (!prior || (j.submittedAt ?? '') > (prior.submittedAt ?? '')) newest.set(jobPr(j), j);
  }
  // A cloud job whose same kind·pr·head already ran on the cloud is not re-run on the primary (no churn with `cancel`).
  const requeue = [...newest.values()].filter((j) => !toLive.has(jobSig(j)) && !cloudRan.has(jobSig(j)));
  return { cancel, requeue };
}

export interface HandbackResult {
  readonly ok: boolean;
  readonly terminal: string;
  readonly dryRun: boolean;
  readonly runId: string;
  readonly graphRunId: string;
  readonly path: readonly string[];
  readonly receipts: readonly HandbackReceipt[];
  readonly ledgerPath: string;
  readonly finalHolder: string | null;
}

export async function runHqHandbackGraph(options: {
  readonly input: HandbackInput;
  readonly ports: HandbackPorts;
  readonly runsRoot: string;
  readonly dryRun?: boolean;
  readonly resumeRunId?: string;
  /** With resumeRunId: re-enter at this node (after a crash the interrupted node is re-run; finished effects are not). */
  readonly fromNodeId?: string;
  readonly graphPath?: string;
  readonly now?: () => Date;
}): Promise<HandbackResult> {
  const { input, ports } = options;
  for (const host of [input.from, input.to]) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host)) throw new Error(`hq move-handback: invalid host ${host}`);
  }
  if (input.from === input.to) throw new Error('hq move-handback: from and to are the same host');
  const dryRun = options.dryRun !== false;
  const now = options.now ?? (() => new Date());
  const nowMs = ports.nowMs ?? (() => now().getTime());
  const sleep = ports.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))); // wait-reason: the real clock of the polling below; a scene gives its own
  const runId = options.resumeRunId ?? `hq-handback-${now().getTime()}`;
  const ledgerPath = join(options.runsRoot, `${runId}.handback.jsonl`);
  const receipts: HandbackReceipt[] = [];
  const visits = new Map<string, number>();
  let failure: HandbackFailure | null = null;
  let observed: Observed | null = null;
  let generation: number | null = null;
  let cloudJobs: readonly DeskJob[] | null = null;

  const record = (nodeId: string, status: HandbackReceipt['status'], measurement: string, code?: string, extra?: Record<string, unknown>) => {
    const r: HandbackReceipt = { nodeId, status, measurement, ...(code ? { code } : {}), at: now().toISOString() };
    receipts.push(r);
    mkdirSync(dirname(ledgerPath), { recursive: true, mode: 0o700 });
    appendFileSync(ledgerPath, `${JSON.stringify({ runId, from: input.from, to: input.to, dryRun, ...r, ...(extra ?? {}) })}\n`, { mode: 0o600 });
  };
  // Resume: facts observed before the lease moved (gap mail on both sides) cannot be re-read afterwards — reload them.
  if (options.resumeRunId && existsSync(ledgerPath)) {
    for (const line of readFileSync(ledgerPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as { nodeId?: string; observed?: Observed; generation?: number; cloudJobs?: DeskJob[] };
      if (row.observed) { observed = row.observed; generation = row.observed.generation; }
      if (row.cloudJobs) cloudJobs = row.cloudJobs;
    }
  }
  const visit = (nodeId: string) => { const n = (visits.get(nodeId) ?? 0) + 1; visits.set(nodeId, n); return n; };
  const pass = (nodeId: string, measurement: string, outcome = 'ok'): InProcessHandlerResult => {
    record(nodeId, dryRun ? 'dry-run' : 'done', measurement);
    return { ok: true, outcome, result: { nodeId, measurement } };
  };
  const fail = (nodeId: string, code: string, measurement: string): InProcessHandlerResult => {
    failure = { nodeId, code, measurement, visit: visits.get(nodeId) ?? 1 };
    record(nodeId, 'failed', measurement, code);
    return { ok: true, outcome: 'fail', result: { nodeId, code, measurement } };
  };
  const guard = (nodeId: string, fn: () => Promise<InProcessHandlerResult>): InProcessHandler => async () => {
    visit(nodeId);
    try { return await fn(); }
    catch (error) {
      // A process interrupt (crash · Ctrl-C) must stop the run so `--resume` continues from this node.
      if ((error as { interrupt?: boolean } | null)?.interrupt === true) throw error;
      return fail(nodeId, 'exception', error instanceof Error ? error.message : String(error));
    }
  };

  const handlers: Record<string, InProcessHandler> = {
    'hq-handback-observe': guard(observeNode, async () => {
      const o = await ports.observe(input);
      observed = o;
      generation = o.generation;
      const m = `holder=${o.holder ?? 'none'} gen=${o.generation ?? '?'} reach from=${o.fromReachable} to=${o.toReachable} tail=${o.tailAgeMin ?? '?'}m mirror=${o.mirrorAgeMin ?? '?'}m mail from=${o.fromMail.length} toGap=${o.toGapMail.length}`;
      if (o.holder !== input.from) return fail(observeNode, 'holder', `${m} — lease is not on ${input.from}`);
      if (!o.toReachable || !o.fromReachable) return fail(observeNode, 'unreachable', m);
      record(observeNode, dryRun ? 'dry-run' : 'done', m, undefined, { observed: o });
      return { ok: true, outcome: 'ok', result: { nodeId: observeNode, measurement: m } };
    }),
    'hq-handback-preflight': guard(preflightNode, async () => {
      const o = observed!;
      const problems: string[] = [];
      const tail = handbackTailAllowanceMin(input, nowMs());
      if (o.tailAgeMin === null || o.tailAgeMin > tail.max) problems.push(`tail ${o.tailAgeMin ?? '?'}m > ${tail.base}m + ${tail.window}m cloud service window`);
      if (o.mirrorAgeMin !== null && o.mirrorAgeMin > (input.mirrorMaxAgeMin ?? 30)) problems.push(`mirror ${o.mirrorAgeMin}m > ${input.mirrorMaxAgeMin ?? 30}m`);
      const items = missingHomeItems(await ports.homeItems(input), input.homeItemsIgnore);
      if (items.length > 0) problems.push(`home items missing on ${input.to}: ${items.join(',')}`);
      const plan = await ports.handbackPlan(input);
      if (plan.from !== input.from || plan.to !== input.to) problems.push(`handback direction ${plan.from}→${plan.to} ≠ ${input.from}→${input.to} (${plan.measurement})`);
      // The source's own unfenced DR cron (discovery update) is removed by r1 before the transfer — allowed here only.
      else if (plan.ok === false && !plan.failedStep?.startsWith(`③ cron fence ${input.from}`)) problems.push(`handback dry-run ${plan.failedStep ?? '?'}: ${plan.measurement}`);
      const uni = await ports.universe(input);
      if (uni.instance !== 'prod' || /fake|test/i.test(uni.llm)) problems.push(`${input.to} services universe=${uni.instance} llm=${uni.llm} — fake brain after return (${uni.measurement})`);
      const trial = await ports.trialStart(input);
      if (trial.up !== trial.total) problems.push(`trial start ${trial.up}/${trial.total} failed=${trial.failed.join(',')}`);
      const m = `home items ok=${items.length === 0} direction ${plan.from}→${plan.to} universe=${uni.instance}/${uni.llm} trial ${trial.up}/${trial.total}`;
      if (problems.length > 0) return fail(preflightNode, 'preflight', problems.join(' · '));
      return pass(preflightNode, m);
    }),
    'hq-handback-crown-card': guard('r0-crown-card', async () => {
      if (dryRun) { record('r0-crown-card', 'dry-run', 'would raise 👑 card «본부 복귀 시작» and wait'); return { ok: true, outcome: 'yes' }; }
      const deadlineMs = nowMs() + (input.crownDeadlineMin ?? 20) * 60_000;
      const card = await ports.crownRaise(`본부 복귀 ${input.from} → ${input.to} · 임대 세대 ${generation ?? '?'} · 공백 우편 ${observed!.fromMail.length}+${observed!.toGapMail.length}`);
      const answer = await ports.crownWait(card.decisionId, deadlineMs);
      record('r0-crown-card', 'chosen', `decision=${card.decisionId} answer=${answer}`);
      return { ok: true, outcome: answer, result: { decisionId: card.decisionId, answer } };
    }),
    'hq-handback-final-sync': guard(finalSyncNode, async () => {
      if (dryRun) return pass(finalSyncNode, `would merge ledgers ${input.from}→${input.to}`);
      const r = await ports.finalSync(input);
      if (!r.ok) return fail(finalSyncNode, r.code ?? ((r.conflicts ?? 0) > 0 ? 'conflict' : 'transient'), r.measurement);
      // Re-read the gap mail right before the transfer: unfenced writers keep posting on the primary until the lease moves.
      const o = await ports.observe(input);
      if (o.holder !== input.from) return fail(finalSyncNode, 'holder', `lease moved to ${o.holder ?? 'none'} during sync`);
      observed = o;
      generation = o.generation;
      // Snapshot the cloud desk too: after r5 stops the VMs a resumed r4-jobs can no longer read it.
      try { cloudJobs = await ports.listJobs(input, 'from'); } catch { cloudJobs = null; }
      record(finalSyncNode, 'done', `${r.measurement} · mail re-read from=${o.fromMail.length} toGap=${o.toGapMail.length} · cloud desk ${cloudJobs?.length ?? '?'} jobs`, undefined, { observed: o, ...(cloudJobs ? { cloudJobs } : {}) });
      return { ok: true, outcome: 'ok', result: { nodeId: finalSyncNode } };
    }),
    'hq-handback-transfer': guard('r2-handback', async () => {
      // Resume after the transfer already happened (crash · unreadable CLI output): the lease is on `to` with a newer
      // generation than the one observed before the transfer → done, never a second transfer.
      if (!dryRun && generation !== null) {
        const now0 = await ports.lease();
        if (now0.holder === input.to && (now0.generation ?? 0) > generation) return pass('r2-handback', `already handed back · holder=${now0.holder} gen=${now0.generation} (observed gen ${generation})`);
      }
      const plan = await ports.handbackPlan(input);
      if (plan.from !== input.from || plan.to !== input.to) return fail('r2-handback', 'direction', `refused: CLI direction ${plan.from}→${plan.to} (${plan.measurement})`);
      if (!dryRun && plan.ok === false) return fail('r2-handback', 'plan', `handback dry-run ${plan.failedStep ?? '?'}: ${plan.measurement}`);
      if (dryRun) return pass('r2-handback', `would run hq handback --apply ${plan.from}→${plan.to}`);
      const r = await ports.handbackApply(input);
      const lease = await ports.lease();
      if (r.ok && lease.holder === input.to) return pass('r2-handback', `${r.measurement} · holder=${lease.holder} gen=${lease.generation} mail-merged=${r.mailMerged ?? '?'}`);
      const code = r.failedStep?.startsWith('⑤b') ? 'services-lookup'
        : r.failedStep?.startsWith('⑥ release') || r.failedStep?.startsWith('① current lease') ? 'lease-changed'
        : r.failedStep?.startsWith('⑥ return sync') ? 'return-sync' : 'handback';
      generation = lease.generation ?? generation;
      return fail('r2-handback', code, `${r.failedStep ?? 'handback'}: ${r.measurement} · holder=${lease.holder ?? 'none'}`);
    }),
    'hq-handback-manual': guard('r2-manual-handback', async () => {
      const lease = await ports.lease();
      if (lease.holder !== input.from || lease.generation === null) return fail('r2-manual-handback', 'lease', `holder=${lease.holder ?? 'none'} — manual order needs ${input.from} as holder`);
      const r = await ports.manualHandback(input, lease.generation);
      const after = await ports.lease();
      if (!r.ok || after.holder !== input.to) return fail('r2-manual-handback', r.code ?? 'manual', `${r.measurement} · holder=${after.holder ?? 'none'}`);
      return pass('r2-manual-handback', `${r.measurement} · holder=${after.holder} gen=${after.generation}`);
    }),
    'hq-handback-services': guard('r3-services', async () => {
      if (dryRun) return pass('r3-services', `would start core services on ${input.to} and check one telegram poller`);
      let polls = await ports.pollers(input);
      if ((polls[input.from] ?? 0) > 0) {
        const stopped = await ports.stopPoller(input.from);
        polls = await ports.pollers(input);
        if ((polls[input.from] ?? 0) > 0) return fail('r3-services', 'dual-poller', `poller still on ${input.from}: ${stopped.measurement}`);
      }
      const s = await ports.startServices(input);
      if (!s.ok || s.up !== s.total) return fail('r3-services', s.code ?? 'services', `${s.up}/${s.total} · ${s.measurement}`);
      polls = await ports.pollers(input);
      const total = Object.values(polls).reduce((a, b) => a + b, 0);
      if ((polls[input.to] ?? 0) !== 1 || total !== 1) return fail('r3-services', 'dual-poller', `telegram pollers ${JSON.stringify(polls)}`);
      return pass('r3-services', `${s.up}/${s.total} · telegram single poller on ${input.to}`);
    }),
    'hq-handback-entry': guard('r3-entry', async () => {
      if (dryRun) return pass('r3-entry', `would retarget op/pub upstream · discovery · return-pointers to ${input.to}`);
      const r = await ports.entryRetarget(input);
      if (!r.ok) return fail('r3-entry', r.code ?? 'entry', r.measurement);
      return pass('r3-entry', r.measurement);
    }),
    'hq-handback-work-flow': guard('v-work-flow', async () => {
      const need = { review: input.workFlow?.review ?? 1, pregate: input.workFlow?.pregate ?? 1, land: input.workFlow?.land ?? 1 };
      if (dryRun) return pass('v-work-flow', `would wait ≤${input.workFlow?.windowMin ?? 15}m for review ${need.review} · pregate ${need.pregate} · land ${need.land}`);
      const since = now().toISOString();
      const deadline = nowMs() + (input.workFlow?.windowMin ?? 15) * 60_000;
      let seen = { review: 0, pregate: 0, land: 0 };
      for (;;) {
        seen = await ports.workFlow(input, since);
        if (seen.review >= need.review && seen.pregate >= need.pregate && seen.land >= need.land) break;
        if (nowMs() >= deadline) return fail('v-work-flow', 'no-flow', `review ${seen.review}/${need.review} pregate ${seen.pregate}/${need.pregate} land ${seen.land}/${need.land} in ${input.workFlow?.windowMin ?? 15}m`);
        await sleep((input.workFlow?.pollSec ?? 60) * 1000); // wait-reason: running work is counted again after the pause the graph input names
      }
      return pass('v-work-flow', `review ${seen.review} · pregate ${seen.pregate} · land ${seen.land}`);
    }),
    'hq-handback-v-decide': guard('v-decide', async () => {
      // Rule: first miss → retry once (a 15-minute window can fall between train departures); second miss → if the
      // primary's services are down go back to the cloud, else hold for a person (work exists but nothing moved).
      const tries = visits.get('v-work-flow') ?? 0;
      const polls = await ports.pollers(input);
      const choice = tries < 2 ? 'retry' : (polls[input.to] ?? 0) === 0 ? 'back-to-cloud' : 'hold';
      record('v-decide', 'chosen', `v-work-flow visits=${tries} pollers=${JSON.stringify(polls)} → ${choice}`);
      return { ok: true, outcome: choice };
    }),
    'hq-handback-back-to-cloud': guard('back-to-cloud', async () => {
      const r = await ports.backToCloud(input);
      const lease = await ports.lease();
      if (!r.ok || lease.holder !== input.from) return fail('back-to-cloud', r.code ?? 'back', `${r.measurement} · holder=${lease.holder ?? 'none'}`);
      record('back-to-cloud', 'done', `${r.measurement} · holder=${lease.holder} — return aborted, HQ stays on ${input.from}`);
      return { ok: true, outcome: 'ok' };
    }),
    'hq-handback-train': guard(trainNode, async () => {
      const hosts = await ports.trainHosts(input);
      const single = hosts.length === 1 && hosts[0] === input.to;
      if (!single) {
        failure = { nodeId: trainNode, code: 'dual-train', measurement: `land-train-serve on ${hosts.join(',') || 'none'}`, visit: 1 };
        record(trainNode, 'failed', failure.measurement, 'dual-train');
        return { ok: true, outcome: 'dual' };
      }
      record(trainNode, 'chosen', `single train on ${input.to}`);
      return { ok: true, outcome: 'single' };
    }),
    'hq-handback-cleanup': guard('r4-cleanup', async () => {
      if (dryRun) return pass('r4-cleanup', 'would remove tonight devices (ledger-sync launchd · night-v-check · w1 caps)');
      const r0 = await ports.cleanup(input);
      // MOVE-HANDBACK-PREFLIGHT: the preflight allowed the tail to age by the cloud service window → one backup now (non-blocking)
      const backup = ports.backupOnce ? await ports.backupOnce(input) : { ok: false, measurement: 'backupOnce port not wired' };
      const r = { items: [...r0.items, { name: 'backup-once', ...backup }] };
      const bad = r.items.filter((i) => !i.ok);
      const m = r.items.map((i) => `${i.name}=${i.ok ? 'ok' : 'FAIL'}`).join(' ');
      return pass('r4-cleanup', bad.length ? `${m} (non-blocking: ${bad.map((i) => `${i.name}: ${i.measurement}`).join('; ')})` : m);
    }),
    'hq-handback-jobs': guard('r4-jobs', async () => {
      let fromJobs: readonly DeskJob[];
      let source = 'live';
      try { fromJobs = await ports.listJobs(input, 'from'); }
      catch { fromJobs = cloudJobs ?? []; source = cloudJobs ? 'r1 snapshot' : 'unreachable — nothing to reconcile'; }
      const plan = planJobReconcile(fromJobs, await ports.listJobs(input, 'to'), input.gapStartIso);
      const m = `cloud desk ${source} · cancel ${plan.cancel.length} duplicated · requeue ${plan.requeue.length} cloud-queued (kinds ${[...new Set([...plan.cancel, ...plan.requeue].map((j) => j.kind))].join(',') || '-'})`;
      if (dryRun) return pass('r4-jobs', `would ${m}`);
      const c = plan.cancel.length ? await ports.cancelJobs(input, plan.cancel.map((j) => j.key)) : { ok: true, measurement: 'none' };
      if (!c.ok) return fail('r4-jobs', 'duplicate-jobs', `${m} · cancel ${c.measurement}`);
      const r: Step & { submitted: number; ownerSkipped?: number } = plan.requeue.length ? await ports.submitJobs(input, plan.requeue) : { ok: true, submitted: 0, measurement: 'none' };
      const owned = r.ownerSkipped ?? 0;
      if (r.submitted + owned !== plan.requeue.length) return fail('r4-jobs', 'requeue', `${m} · requeued ${r.submitted}/${plan.requeue.length} owner-resubmits ${owned} ${r.measurement}`);
      return pass('r4-jobs', `${m} · cancel ${c.measurement} · requeued ${r.submitted} · owner-resubmits ${owned}`);
    }),
    'hq-handback-mail-check': guard('r4-mail-check', async () => {
      const o = observed!;
      if (dryRun) return pass('r4-mail-check', `would compare ${o.fromMail.length} ${input.from} + ${o.toGapMail.length} ${input.to}-gap rows after return`);
      const missing = missingMail(o, await ports.mailAfter(input));
      if (missing.length === 0) return pass('r4-mail-check', `mail loss 0 (${o.fromMail.length} from ${input.from} · ${o.toGapMail.length} ${input.to} gap rows)`);
      const replay = await ports.mailReplay(input, missing);
      return fail('r4-mail-check', replay.ok ? 'replayed' : 'replay-failed', `missing ${missing.length} (${missing.slice(0, 8).map((m) => m.id).join(',')}) · replay ${replay.measurement}`);
    }),
    'hq-handback-standby-keep': guard('r5-standby-keep', async () => {
      const choice = input.standbyAfter ?? 'keep';
      if (!dryRun) {
        const r = await ports.standbyApply(input, choice);
        record('r5-standby-keep', r.ok ? 'chosen' : 'failed', `${choice}: ${r.measurement}`);
      } else record('r5-standby-keep', 'dry-run', `would ${choice} ${input.from} standby state`);
      return { ok: true, outcome: choice };
    }),
    'hq-handback-stop-vms': guard('r5-stop-vms', async () => {
      if (dryRun) return pass('r5-stop-vms', 'would stop cloud VMs (stop, not delete) and mark world ledger down');
      const r = await ports.stopVms(input);
      if (!r.ok) return fail('r5-stop-vms', r.code ?? 'vm', r.measurement);
      return pass('r5-stop-vms', r.measurement);
    }),
    'hq-handback-autopsy': guard('autopsy', async () => {
      // No recorded failure = the node was interrupted (crash · signal) → hold; resume with --resume <run> --from <node>.
      const f = failure ?? { nodeId: interrupted, code: interrupted, measurement: 'node interrupted before its receipt — resume from it', visit: 1 };
      const lease = await ports.lease();
      const exit = dryRun && f.nodeId !== observeNode && f.nodeId !== preflightNode ? 'failed' : classifyHandbackFailure(f, lease.holder, input);
      record('autopsy', 'chosen', `${f.nodeId}#${f.visit} code=${f.code} holder=${lease.holder ?? 'none'} → ${exit} · ${f.measurement}`, f.code);
      failure = null;
      return { ok: true, outcome: exit, result: { failed: f, exit } };
    }),
  };

  if (options.fromNodeId && !options.resumeRunId) throw new Error('hq move-handback: --from needs --resume');
  if (options.resumeRunId && !observed) throw new Error(`hq move-handback: no r0-observe receipt in ${ledgerPath} — cannot resume`);
  const graphRun = await runGraph(options.graphPath ?? HQ_HANDBACK_GRAPH_PATH, {
    ...(options.resumeRunId ? { resumeRunId: options.resumeRunId } : { runId }),
    ...(options.fromNodeId ? { fromNodeId: options.fromNodeId } : {}),
    deps: { root: options.runsRoot, inProcessHandlers: handlers },
    quiet: true,
  });
  const terminal = graphRun.path.at(-1) ?? 'unknown';
  const finalHolder = (await ports.lease()).holder;
  return {
    ok: graphRun.status === 'done' && terminal === 'done',
    terminal,
    dryRun,
    runId,
    graphRunId: graphRun.runId,
    path: graphRun.path,
    receipts,
    ledgerPath,
    finalHolder,
  };
}

export function formatHandbackResult(r: HandbackResult): string {
  return [
    `hq move-handback (${r.dryRun ? 'dry-run' : 'apply'}) → ${r.terminal}${r.ok ? ' ✓' : ''} · holder=${r.finalHolder ?? 'none'} · run=${r.graphRunId}`,
    ...r.receipts.map((x) => `  [${x.nodeId}] ${x.status}${x.code ? `(${x.code})` : ''} · ${x.measurement}`),
    `ledger=${r.ledgerPath}`,
  ].join('\n');
}
