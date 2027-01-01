/** HQ same-PR repair launch and result collection; the reviewed head is the sole source of truth. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { debug } from '../debug/log.js';
import { readBudgetInputsLive, type BudgetInputs } from '../self-implement/budget-gate.js';
import { mintRunId } from '../harness/harness-space.js';
import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { passJourneyNode } from '../self-dev/graph-journey-nodes.js';
import { recordJourneyEdge } from '../self-dev/graph-journey-route.js';
import { checklistHistory, listChecklist, parseOwner } from '../release-loop/checklist.js';
import { applyRepairBundle, type RepairCasOutcome, type RepairCasRequest } from './repair-branch-cas.js';
import { pairMoveId, repairNextMove } from './repair-next-move.js';
import type { SupervisorGoalDeficit } from '../self-implement/goal-supervisor-fill.js';
import { loadRunLedger, type RunLedgerEntry } from '../self-implement/run-ledger.js';
import { parseRepairWorkerResult, repairFailureSignature } from './repair-worker.js';
import { GLM_OPENROUTER_MODEL } from '../kit/resource-facts/glm-model.js';
import { TASK_SEATS, readTaskCard, taskAgentStatePath, updateTaskCard, type TaskCard, type TaskChildLlm, type TaskSeat } from './task-hand.js';

const WAIT_MS = 90 * 60_000;
const ESCALATE_MS = 6 * 60 * 60_000;
const ALERT_CLAIM_STALE_MS = 10 * 60_000;
const safe = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, '_');
const reviewSignature = (mustFix: readonly string[]) => createHash('sha256').update(JSON.stringify(mustFix)).digest('hex');

export interface RepairLaunchRequest {
  card: string; pr: number; head: string; repo: string; resultPath: string;
  goalFile: string; runId: string; model: TaskChildLlm; seat?: string;
  parentRoleLlm?: string[];
  /** HARNESS-FULL-GRAPH-NEXTMOVE — 이 발사를 고른 next-move 결정의 수 id(결정·graph-edge-taken 과 같은 값). */
  moveId: string;
}

export interface RepairCycleInput {
  card: TaskCard; statePath: string; repo: string; pr: number; head: string; branch: string;
  mustFix: readonly string[]; liveMoves: ReadonlySet<string>; now: Date;
  /** Existing task-card repair route can carry a bounded non-review repair goal (e.g. land typecheck drift). */
  goalOverride?: string;
  supervisorDeficit?: SupervisorGoalDeficit;
  supervisorResult?: import('../self-implement/goal-supervisor-fill.js').SupervisorGoalFillResult;
  readRunLedger?: (runId: string) => RunLedgerEntry[] | null;
  readFile?: (path: string) => string;
  request?: (input: RepairLaunchRequest) => Promise<void>;
  apply?: (input: RepairCasRequest) => RepairCasOutcome;
  notify?: (seat: string, body: string) => void;
  observeLaunch?: (move: string, runId: string, moveId: string) => void;
  /** 시험 seam — next-move 결정의 수 id 발급기(기본 `mintMoveId`). 결정 순간 한 번만 불린다. */
  mintMoveId?: () => string;
  resolveOwner?: (card: TaskCard) => RepairOwner;
  /** Shared only by one `tasks rejudge --all` invocation; a single-card rejudge has no cap. */
  repairBudget?: RepairTickBudget;
  /** Test seam; production reads the existing subscription quota signals. */
  modelAvailability?: RepairModelAvailability;
  /** Test seam for the same live quota reader used when availability is not injected. */
  readBudgetInputs?: () => Promise<Pick<BudgetInputs, 'codexCandidates' | 'grokUsedPercent' | 'maxUsedPercent'>>;
}

export interface RepairTickBudget { max: number; requested: number; capped: number }

export type RepairCycleOutcome = { decision: 'would-repair' | 'repair-requested' | 'repair-pending' | 'repair-applied' | 'repair-failed' | 'repair-stopped'; reason: string;
  /** Present only when this tick actually consumed a bound worker result. */
  repairRunId?: string; repairHead?: string };
export type RepairOwner = { seat?: TaskSeat; source: string; reason?: string };

/** A missing card seat may use only a uniquely identified checklist cell's valid seat. */
export function resolveRepairOwner(card: TaskCard, deps: {
  history?: (id: string) => readonly { version: string }[];
  checklist?: (version: string) => { items: readonly { id: string; owner?: string }[] };
} = {}): RepairOwner {
  if (card.seat) return { seat: card.seat, source: 'card' };
  if (!card.checklistId) return { source: 'none', reason: 'checklist id missing' };
  const history = deps.history ?? checklistHistory;
  const checklist = deps.checklist ?? listChecklist;
  let versions: string[];
  try {
    versions = card.checklistVersion ? [card.checklistVersion]
      : [...new Set(history(card.checklistId).map((entry) => entry.version))];
  } catch (error) { return { source: 'none', reason: `checklist history unavailable: ${String(error).slice(0, 160)}` }; }
  if (!versions.length) return { source: 'none', reason: 'checklist version unavailable' };
  let cells: Array<{ version: string; owner?: string }>;
  try {
    cells = versions.flatMap((version) => checklist(version).items
      .filter((row) => row.id === card.checklistId)
      .map((item) => ({ version, owner: item.owner })));
  } catch (error) { return { source: 'none', reason: `checklist lookup unavailable: ${String(error).slice(0, 160)}` }; }
  if (cells.length !== 1) return { source: 'none', reason: cells.length ? `checklist cell ambiguous: ${cells.length} matches` : 'checklist cell absent' };
  const cell = cells[0]!;
  if (!cell.owner) return { source: 'none', reason: `checklist owner missing: ${cell.version}/${card.checklistId}` };
  try {
    const seat = parseOwner(cell.owner).seat;
    if (!(TASK_SEATS as readonly string[]).includes(seat)) return { source: 'none', reason: `checklist owner seat unknown: ${cell.version}/${card.checklistId}` };
    return { seat: seat as TaskSeat, source: `checklist ${cell.version}/${card.checklistId}` };
  } catch { return { source: 'none', reason: `checklist owner invalid: ${cell.version}/${card.checklistId}` }; }
}

export interface RepairModelAvailability { codexSubscription: boolean; grokSubscription: boolean }

export type RepairTierModelSource = {
  taskId: string;
  tier?: TaskCard['tier'];
  repairs?: readonly Pick<NonNullable<TaskCard['repairs']>[number], 'pr' | 'at' | 'runId' | 'fromModel' | 'toModel' | 'status'>[];
};
type RepairTierModelRepair = NonNullable<RepairTierModelSource['repairs']>[number];

export interface RepairTierModelAggregate {
  status: 'measured' | 'unmeasured';
  reason?: 'invalid-timestamp' | 'no-post-merge-repair' | 'window-incomplete';
  window?: { from: string; until: string };
  n: number;
  byTierModel: Array<{ tier: NonNullable<TaskCard['tier']> | 'unknown'; model: string; n: number }>;
  /** repair ledger's requested target model, not proof that the provider actually ran. */
  solTargets: Array<{ taskId: string; pr: number; runId: string; at: string; tier: NonNullable<TaskCard['tier']> | 'unknown'; fromModel: string; toModel: string; status: string }>;
}

/** Pure, read-only first-post-merge 24h aggregation over an injected repair ledger snapshot. */
export function aggregateRepairTierModel(input: {
  cards: readonly RepairTierModelSource[];
  mergedAt: string;
  observedAt: string;
}): RepairTierModelAggregate {
  const mergedMs = Date.parse(input.mergedAt);
  const observedMs = Date.parse(input.observedAt);
  if (!Number.isFinite(mergedMs) || !Number.isFinite(observedMs) || observedMs < mergedMs) {
    return { status: 'unmeasured', reason: 'invalid-timestamp', n: 0, byTierModel: [], solTargets: [] };
  }

  const postMerge: Array<{ taskId: string; tier: NonNullable<TaskCard['tier']> | 'unknown'; repair: RepairTierModelRepair; atMs: number }> = [];
  for (const card of input.cards) {
    const tier = card.tier ?? 'unknown';
    for (const repair of card.repairs ?? []) {
      const atMs = Date.parse(repair.at);
      if (!Number.isFinite(atMs)) return { status: 'unmeasured', reason: 'invalid-timestamp', n: 0, byTierModel: [], solTargets: [] };
      if (atMs >= mergedMs && atMs < observedMs) postMerge.push({ taskId: card.taskId, tier, repair, atMs });
    }
  }
  postMerge.sort((a, b) => a.atMs - b.atMs || a.taskId.localeCompare(b.taskId) || a.repair.runId.localeCompare(b.repair.runId));
  const first = postMerge[0];
  if (!first) return { status: 'unmeasured', reason: 'no-post-merge-repair', n: 0, byTierModel: [], solTargets: [] };

  const untilMs = first.atMs + 24 * 60 * 60_000;
  const rows = postMerge.filter((row) => row.atMs < untilMs);
  const counts = new Map<string, { tier: NonNullable<TaskCard['tier']> | 'unknown'; model: string; n: number }>();
  const solTargets: RepairTierModelAggregate['solTargets'] = [];
  for (const { taskId, tier, repair } of rows) {
    const model = repair.toModel || 'unknown';
    const key = JSON.stringify([tier, model]);
    const bucket = counts.get(key) ?? { tier, model, n: 0 };
    bucket.n++;
    counts.set(key, bucket);
    if (/gpt-6-sol/i.test(repair.toModel)) solTargets.push({ taskId, pr: repair.pr, runId: repair.runId, at: repair.at,
      tier, fromModel: repair.fromModel, toModel: repair.toModel, status: repair.status });
  }
  return { status: observedMs >= untilMs ? 'measured' : 'unmeasured',
    ...(observedMs >= untilMs ? {} : { reason: 'window-incomplete' as const }),
    window: { from: new Date(first.atMs).toISOString(), until: new Date(untilMs).toISOString() },
    n: rows.length, byTierModel: [...counts.values()].sort((a, b) => a.tier.localeCompare(b.tier) || a.model.localeCompare(b.model)), solTargets };
}


export function consumeRepairTierModelWindow(cards: readonly TaskCard[], input: {
  mergedAt: string;
  observedAt: string;
}): RepairTierModelAggregate {
  const sources: RepairTierModelSource[] = cards.map((card) => ({
    taskId: card.id,
    ...(card.tier ? { tier: card.tier } : {}),
    repairs: card.repairs ?? [],
  }));
  return aggregateRepairTierModel({ cards: sources, mergedAt: input.mergedAt, observedAt: input.observedAt });
}

export async function repairModelAvailability(readInputs: () => Promise<Pick<BudgetInputs, 'codexCandidates' | 'grokUsedPercent' | 'maxUsedPercent'>> = readBudgetInputsLive): Promise<RepairModelAvailability> {
  try {
    const input = await readInputs();
    const codexCap = input.maxUsedPercent['openai-codex'] ?? 95;
    const grokCap = input.maxUsedPercent.grok ?? 100;
    return {
      codexSubscription: input.codexCandidates.some((candidate) => candidate.reached !== true
        && typeof candidate.usedPercent === 'number' && candidate.usedPercent < codexCap),
      grokSubscription: typeof input.grokUsedPercent === 'number' && input.grokUsedPercent < grokCap,
    };
  } catch { return { codexSubscription: false, grokSubscription: false }; }
}

/** Repair stays inside the dispatch tier. A missing legacy tier is mid ('중'); Sol is reserved for the 특 tier and measured-subscription 상 repairs. */
export function alternateRepairModel(card: TaskCard, availability: RepairModelAvailability = { codexSubscription: false, grokSubscription: false }): { from: string; to: TaskChildLlm } {
  const last = card.repairs?.at(-1);
  const from = last?.toModel ?? (card.childLlm ? `${card.childLlm.provider}/${card.childLlm.model}` : 'unknown');
  // Pin the full model route; a bare GLM id can be ambiguous in the Pod review path.
  // A failed full GLM repair must never be retried with the smaller flash model.
  const glm: TaskChildLlm = { provider: 'openrouter', model: GLM_OPENROUTER_MODEL };
  const sol: TaskChildLlm = { provider: 'openai-codex', model: 'gpt-6-sol' };
  const grok: TaskChildLlm = { provider: 'grok', model: 'grok-4.6' };
  const tier = card.tier ?? '중';
  const pr = typeof card.pr === 'number' ? card.pr : card.pr?.number;
  const mixEven = ((pr ?? [...card.id].reduce((sum, ch) => sum + ch.charCodeAt(0), 0)) % 2) === 0;
  let to: TaskChildLlm;
  if (tier === '특' || (last && from.includes('gpt-6-sol'))) to = sol;
  else if (last && from.includes('grok-4.6')) to = grok;
  else if (tier === '상' && availability.codexSubscription && mixEven && !from.includes('gpt-6-sol')) to = sol;
  else if (tier === '상') to = availability.grokSubscription && from.includes('glm') ? grok : glm;
  else if (last && from.includes('gpt-6-luna')) to = { provider: 'openai-codex', model: 'gpt-6-luna' };
  else to = glm;
  return { from, to };
}

export function repairResultPath(statePath: string, card: string, pr: number, head: string, number: number, runId: string): string {
  return join(dirname(statePath), 'repair-results', `${safe(card)}-${pr}-${safe(head.slice(0, 12))}-${number}-${safe(runId)}.json`);
}

/** Spawn the same installed CLI in the same config universe; its hidden worker writes an atomic result file. */
export async function defaultRequestRepair(input: RepairLaunchRequest): Promise<void> {
  const { spawnDetachedConfirmed, ELANOUS_CLI_ENTRY } = await import('../cli/tasks-cli.js');
  const { getElanousConfigDirOverride } = await import('../elanous-config-dir.js');
  const { effectiveInstanceRoot } = await import('../instance/resolve.js');
  const configDir = getElanousConfigDirOverride() ?? effectiveInstanceRoot();
  const args = [ELANOUS_CLI_ENTRY, '--config-dir', configDir, 'tasks', 'repair-run',
    '--card', input.card, '--pr', String(input.pr), '--head', input.head, '--repo', input.repo,
    '--out', input.resultPath, '--goal-file', input.goalFile, '--run-id', input.runId,
    '--model-provider', input.model.provider, '--model-id', input.model.model,
    ...(input.parentRoleLlm ?? []).flatMap((value) => ['--role-llm', value]),
    ...(input.seat ? ['--seat', input.seat] : []), '--move-id', input.moveId];
  await spawnDetachedConfirmed(spawn as never, process.execPath, args, undefined, input.repo);
}

function defaultNotify(seat: string, body: string): void {
  const result = spawnElanousSync(['msg', 'post', '--from', 'TA', '--to', seat, '--kind', 'incident', '--body', body],
    { encoding: 'utf8', timeout: 15_000 });
  if (result.status !== 0) throw new Error(`owner message failed: ${String(result.stderr || result.stdout).slice(-200)}`);
}

export async function runRepairCycle(input: RepairCycleInput): Promise<RepairCycleOutcome> {
  const { card, statePath, pr, head, branch, repo, now } = input;
  const read = input.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  const boundPr = card.repairs?.[0]?.pr ?? (typeof card.pr === 'number' ? card.pr : card.pr?.number);
  if (boundPr !== undefined && boundPr !== pr) {
    const reason = `repair source PR changed: card ${card.id} bound to #${boundPr}, received #${pr}; launch refused`;
    updateTaskCard(statePath, card.id, (current) => current && current.status === 'launched'
      ? { ...current, status: 'failed', history: [...(current.history ?? []), { at: now.toISOString(), event: 'repair-source-pr-changed', pr, head, detail: reason }] } : undefined);
    return { decision: 'repair-stopped', reason };
  }
  const attempts = card.repairs ?? [];
  const latest = attempts.at(-1);
  if (latest?.status === 'unconfirmed') {
    if (!latest.commit || !latest.bundleSha256 || !latest.bundlePath)
      return { decision: 'repair-pending', reason: `repair run ${latest.runId} confirmation evidence missing; no repush` };
    const applied = (input.apply ?? applyRepairBundle)({ repo, pr, expectedHead: latest.head,
      bundlePath: latest.bundlePath, result: { pr, baseHead: latest.head, runId: latest.runId,
        commit: latest.commit, bundleSha256: latest.bundleSha256 }, confirmationOnly: true, branch: latest.branch });
    if (!applied.ok && applied.unconfirmed) return { decision: 'repair-pending', reason: applied.reason };
    const status = applied.ok ? 'applied' : 'failed';
    try {
      updateTaskCard(statePath, card.id, (current) => current?.repairs?.some((entry) => entry.runId === latest.runId && entry.status === 'unconfirmed' && entry.commit === latest.commit)
        ? { ...current, repairs: current.repairs.map((entry) => entry.runId === latest.runId
          ? { ...entry, status, detail: applied.ok ? `same PR #${pr} fast-forward ${latest.head.slice(0, 12)} → ${applied.toHead.slice(0, 12)}` : applied.reason } : entry),
          history: [...(current.history ?? []), { at: now.toISOString(), event: 'repair-result', pr, head: latest.head,
            runId: latest.runId, effect: status, detail: applied.ok ? applied.toHead : applied.reason }] } : undefined);
    } catch (error) { return { decision: 'repair-pending', reason: `repair confirmation card write failed: ${String(error).slice(-200)}` }; }
    const recorded = readTaskCard(card.id, statePath)?.repairs?.find((entry) => entry.runId === latest.runId)?.status === status;
    // This confirms a result already claimed by another tick; it did not consume the worker result.
    return recorded ? { decision: applied.ok ? 'repair-applied' : 'repair-failed', reason: applied.ok ? `same PR #${pr} fast-forward ${latest.head.slice(0, 12)} → ${applied.toHead.slice(0, 12)}` : applied.reason }
      : { decision: 'repair-pending', reason: 'repair confirmation card changed concurrently' };
  }
  if (latest?.status === 'requested') {
    let text: string | null = null;
    try { text = read(latest.resultPath); } catch { /* worker still running */ }
    const result = text === null ? null : parseRepairWorkerResult(text, pr, latest.head, latest.runId);
    if (!result) {
      const ageMs = now.getTime() - Date.parse(latest.at);
      const overdue = ageMs >= WAIT_MS;
      // Pod admission plus the child deadline can exceed 90 minutes. A
      // missing receipt is uncertainty, never evidence that the worker failed.
      if (overdue) {
        const failureType = text === null ? 'receipt-missing' : 'receipt-invalid';
        const detail = JSON.stringify({ failureType, model: latest.toModel, resultPath: latest.resultPath });
        let overdueRecorded = false;
        try { updateTaskCard(statePath, card.id, (current) => current?.repairs?.some((entry) => entry.runId === latest.runId && entry.status === 'requested')
          && !current.history?.some((entry) => entry.event === 'repair-receipt-overdue' && entry.runId === latest.runId)
          ? (overdueRecorded = true, { ...current, history: [...(current.history ?? []), { at: now.toISOString(), event: 'repair-receipt-overdue',
            pr, head: latest.head, runId: latest.runId, resultPath: latest.resultPath, detail }] }) : undefined);
        } catch { /* an observation failure cannot consume a repair attempt */ }
        if (overdueRecorded) try { debug.log('task-agent', 'repair-receipt-overdue', { card: card.id, pr, head: latest.head,
          runId: latest.runId, failureType, model: latest.toModel, resultPath: latest.resultPath }); }
        catch { /* diagnostics cannot consume a repair attempt */ }
        if (ageMs >= ESCALATE_MS) {
          let claimed = false;
          try { updateTaskCard(statePath, card.id, (current) => {
            const lastAlert = current?.history?.filter((entry) => entry.runId === latest.runId
              && entry.event.startsWith('repair-receipt-alert-')).at(-1);
            const staleClaim = lastAlert?.event === 'repair-receipt-alert-claimed'
              && now.getTime() - Date.parse(lastAlert.at) >= ALERT_CLAIM_STALE_MS;
            if (!current?.repairs?.some((entry) => entry.runId === latest.runId && entry.status === 'requested')
              || lastAlert && lastAlert.event !== 'repair-receipt-alert-failed' && !staleClaim) return undefined;
            claimed = true;
            return { ...current, history: [...(current.history ?? []), { at: now.toISOString(),
              event: 'repair-receipt-alert-claimed', pr, head: latest.head, runId: latest.runId,
              resultPath: latest.resultPath, detail }] };
          }); }
          catch { /* the next tick can retry the alert claim */ }
          if (claimed) {
            const owner = (input.resolveOwner ?? resolveRepairOwner)(card);
            let alertEvent = 'repair-receipt-alert-sent';
            let alertDetail = detail;
            try {
              if (!owner.seat) throw new Error(`repair receipt owner unavailable: ${owner.reason ?? 'unknown'}`);
              (input.notify ?? defaultNotify)(owner.seat, `repair receipt overdue: card ${card.id} PR #${pr} run ${latest.runId} · ${detail} · inspect worker/Pod terminal evidence before hand decision`);
            } catch (error) {
              alertEvent = 'repair-receipt-alert-failed';
              alertDetail = `${detail} · ${String(error).slice(0, 200)}`;
            }
            try { updateTaskCard(statePath, card.id, (current) => current?.history?.some((entry) => entry.event === 'repair-receipt-alert-claimed' && entry.runId === latest.runId)
              ? { ...current, history: [...current.history, { at: now.toISOString(), event: alertEvent, pr,
                head: latest.head, runId: latest.runId, resultPath: latest.resultPath, detail: alertDetail }] } : undefined); }
            catch { /* the claim still prevents duplicate owner messages */ }
          }
        }
      }
      return { decision: 'repair-pending', reason: `repair run ${latest.runId} ${overdue ? 'receipt overdue' : 'pending'} · ${latest.resultPath}` };
    }
    let detail = result.reason ?? 'repair worker failed';
    let applied: RepairCasOutcome | null = null;
    let claimedThisCycle = false;
    if (result?.ok && result.artifactDir && result.result) {
      const expectedRoot = resolve(dirname(statePath), 'pod-artifacts');
      const artifactDir = resolve(result.artifactDir);
      const inside = artifactDir === join(expectedRoot, result.job ?? '', 'repair') && artifactDir.startsWith(`${expectedRoot}${sep}`);
      let artifact: unknown = null;
      if (inside) try { artifact = JSON.parse(read(join(artifactDir, 'result.json'))); } catch { /* unreadable */ }
      const a = artifact && typeof artifact === 'object' && !Array.isArray(artifact) ? artifact as Record<string, unknown> : null;
      if (!inside) detail = 'repair artifact outside the HQ instance root';
      else if (!a || a.runId !== latest.runId || a.runId !== result.result.runId || a.pr !== result.result.pr || a.baseHead !== result.result.baseHead
        || a.commit !== result.result.commit || a.bundleSha256 !== result.result.bundleSha256) detail = 'repair result artifact differs from stdout marker';
      else {
        const bundlePath = join(artifactDir, 'commit.bundle');
        let pushClaimed = false;
        applied = (input.apply ?? applyRepairBundle)({ repo, pr, expectedHead: latest.head,
          bundlePath, result: result.result, branch: latest.branch,
          claimBeforePush: () => {
            let claimed = false;
            updateTaskCard(statePath, card.id, (current) => current?.repairs?.some((entry) => entry.runId === latest.runId && entry.status === 'requested')
              ? (claimed = true, { ...current, repairs: current.repairs.map((entry) => entry.runId === latest.runId
                ? { ...entry, status: 'unconfirmed' as const, commit: result.result!.commit,
                  bundleSha256: result.result!.bundleSha256, bundlePath, detail: 'verified repair push intent recorded' } : entry) }) : undefined);
            pushClaimed = claimed;
            return claimed;
          } });
        detail = applied.ok ? `same PR #${pr} fast-forward ${latest.head.slice(0, 12)} → ${applied.toHead.slice(0, 12)}` : applied.reason;
        if (!applied.ok && applied.reason.startsWith('repair push intent claim'))
          return { decision: 'repair-pending', reason: detail };
        if (!pushClaimed && readTaskCard(card.id, statePath)?.repairs?.some((entry) => entry.runId === latest.runId && entry.status === 'unconfirmed'))
          return { decision: 'repair-pending', reason: `repair run ${latest.runId} already has another collector's push intent` };
        claimedThisCycle = pushClaimed;
      }
    }
    const status = applied?.ok ? 'applied' : applied?.unconfirmed ? 'unconfirmed' : 'failed';
    const failureSignature = status === 'failed' && !result.ok
      ? result.failureSignature ?? repairFailureSignature(result.reason ?? '') : null;
    // NEXTMOVE-GENERAL-RELAUNCH-MOVEID — 결과 파일의 수 id 를 카드(발사 순간 적은 값)와 짝짓는다. 못 짝지으면 관측만(소비는 그대로).
    const pairing = pairMoveId(latest.moveId, result.moveId);
    if (pairing.kind === 'unpaired') try { debug.log('task-agent', 'move-id-unpaired', { card: card.id, pr, head: latest.head,
      runId: latest.runId, source: 'result-file', expected: pairing.expected, observed: pairing.observed }); } catch { /* fail-soft */ }
    const pairedMoveId = pairing.kind === 'paired' ? { moveId: pairing.moveId } : {};
    try { debug.log('task-agent', 'repair-attempt-result', { card: card.id, pr, head: latest.head,
      runId: latest.runId, failureType: status === 'applied' || status === 'unconfirmed' ? null : result.ok ? 'artifact-or-cas' : 'worker',
      model: latest.toModel, resultPath: latest.resultPath, artifactDir: result.artifactDir ?? null, status, detail,
      ...(result.gateFailureTests ? { gateFailureTests: result.gateFailureTests } : {}) });
    } catch { /* diagnostics cannot change the result */ }
    try {
      updateTaskCard(statePath, card.id, (current) => current?.repairs?.some((entry) => entry.runId === latest.runId
        && (entry.status === 'requested' || (claimedThisCycle && entry.status === 'unconfirmed' && entry.commit === result?.result?.commit)))
        ? { ...current, repairs: current.repairs.map((entry) => entry.runId === latest.runId
          ? { ...entry, status, detail, ...(failureSignature ? { failureSignature } : {}),
            ...(failureSignature?.startsWith('gate:') && result.gateFailureTests ? { gateFailureTests: result.gateFailureTests } : {}),
            ...(result?.result && status === 'unconfirmed' ? { commit: result.result.commit,
            bundleSha256: result.result.bundleSha256, bundlePath: join(resolve(result.artifactDir!), 'commit.bundle') } : {}),
            ...(applied?.ok ? { commit: applied.toHead } : {}) } : entry),
          history: [...(current.history ?? []), { at: now.toISOString(), event: 'repair-result', pr, head: latest.head,
            runId: latest.runId, effect: status, detail, ...pairedMoveId }] } : undefined);
    } catch (error) { return { decision: 'repair-pending', reason: `repair card write failed after CAS: ${String(error).slice(-200)}` }; }
    const recorded = readTaskCard(card.id, statePath)?.repairs?.find((entry) => entry.runId === latest.runId)?.status === status;
    return recorded ? { decision: applied?.ok ? 'repair-applied' : applied?.unconfirmed ? 'repair-pending' : 'repair-failed', reason: detail,
      repairRunId: latest.runId, repairHead: latest.head }
      : { decision: 'repair-pending', reason: 'repair result card changed concurrently' };
  }
  if (latest?.status === 'applied' && latest.head.toLowerCase() === head.toLowerCase())
    return { decision: 'repair-pending', reason: `repair pushed; await PR head ${latest.commit?.slice(0, 12) ?? '?'}` };
  const failedAttempts = attempts.filter((entry) => entry.status === 'failed');
  let supervisorDeficit = input.supervisorDeficit;
  let supervisorResult = input.supervisorResult;
  if (!supervisorDeficit && card.runId) {
    try {
      const rows = (input.readRunLedger ?? loadRunLedger)(card.runId);
      const recent = rows?.slice().reverse();
      const latest = recent?.find((row) => row.event === 'goal-slot-fill' || row.event === 'supervisor-report-deficit');
      const lastFill = recent?.find((row) => row.event === 'goal-slot-fill');
      const lastDeficit = recent?.find((row) => row.event === 'supervisor-report-deficit');
      const terminalClassification = lastDeficit?.data.classification;
      const terminalReport = latest === lastDeficit && terminalClassification !== null && typeof terminalClassification === 'object'
        && (terminalClassification as { classification?: unknown }).classification === 'report-deficit';
      if (lastDeficit && (terminalReport || lastFill && latest === lastFill
        && lastFill.data.result !== 'filled' && lastFill.data.result !== 'already-filled'
        && lastFill.data.round === lastDeficit.data.round)
        && lastDeficit.runId === card.runId && (terminalReport || lastFill?.runId === card.runId)
        && typeof lastDeficit.data.evidenceId === 'string' && typeof lastDeficit.data.previousEvidence === 'string'
        && typeof lastDeficit.data.round === 'number'
        && (lastDeficit.data.kind === 'unmeasured' || lastDeficit.data.kind === 'unwired')) {
        supervisorResult = terminalReport ? 'unverifiable' : lastFill?.data.result === 'rejected' ? 'rejected' : 'unverifiable';
        supervisorDeficit = { evidenceId: lastDeficit.data.evidenceId, previousEvidence: lastDeficit.data.previousEvidence,
          round: lastDeficit.data.round, kind: lastDeficit.data.kind,
          ...(typeof lastDeficit.data.gateLog === 'string' ? { gateLog: lastDeficit.data.gateLog } : {}) };
      }
    } catch { /* unreadable ledger is not evidence of an unwired goal */ }
  }
  const judged = repairNextMove({ pr, head, branch, mustFix: input.mustFix,
    ...(supervisorDeficit ? { supervisorDeficit } : {}),
    ...(supervisorResult ? { supervisorResult } : {}),
    priorNarrowAttempts: failedAttempts.filter((entry) => entry.move === 'narrow-relaunch' || entry.move === 'salvage-relaunch').length,
    priorAlternativeAttempts: failedAttempts.filter((entry) => entry.move === 'alternative').length },
    input.mintMoveId ? { mintMoveId: input.mintMoveId } : {});
  if (judged.kind === 'grounding') {
    const reason = `${judged.action} · evidence ${judged.supervisorDeficit.evidenceId}`;
    updateTaskCard(statePath, card.id, (current) => current && !current.history?.some((entry) =>
      entry.event === 'repair-grounding' && entry.runId === card.runId && entry.detail === reason)
      ? { ...current, history: [...(current.history ?? []), { at: now.toISOString(), event: 'repair-grounding',
        runId: card.runId, pr, head, detail: reason }] } : undefined);
    return { decision: 'would-repair', reason };
  }
  if (judged.kind === 'stop') {
    if (failedAttempts.length >= 2) {
      const detail = `수리 수렴 실패: PR #${pr} head ${head.slice(0, 12)} · 실패 ${failedAttempts.length}회 · ${judged.reason}`;
      updateTaskCard(statePath, card.id, (current) => {
        if (!current || current.status !== 'launched' || (current.repairs ?? []).filter((entry) => entry.pr === pr && entry.status === 'failed').length < 2) return undefined;
        return { ...current, status: 'failed', history: [...(current.history ?? []),
          { at: now.toISOString(), event: 'repair-convergence-failed', pr, head, detail }] };
      });
      const current = readTaskCard(card.id, statePath);
      const exhausted = current?.history?.some((entry) => entry.event === 'repair-convergence-failed' && entry.pr === pr);
      const notified = current?.history?.some((entry) => entry.event === 'repair-owner-notified' && entry.pr === pr);
      if (exhausted && !notified && current) {
        const owner = (input.resolveOwner ?? resolveRepairOwner)(current);
        if (!owner.seat) {
          const reason = `repair exhaustion owner unresolved: ${owner.reason ?? 'owner unresolved'}; notification refused`;
          updateTaskCard(statePath, card.id, (latestCard) => latestCard && !latestCard.history?.some((entry) => entry.event === 'repair-owner-missing' && entry.pr === pr)
            ? { ...latestCard, history: [...(latestCard.history ?? []), { at: now.toISOString(), event: 'repair-owner-missing', pr, head, detail: reason }] } : undefined);
          return { decision: 'repair-stopped', reason };
        }
        try {
          (input.notify ?? defaultNotify)(owner.seat, `${detail} · card ${card.id} · owner ${owner.seat} via ${owner.source}`);
          updateTaskCard(statePath, card.id, (latestCard) => latestCard && !latestCard.history?.some((entry) => entry.event === 'repair-owner-notified' && entry.pr === pr)
            ? { ...latestCard, history: [...(latestCard.history ?? []), { at: now.toISOString(), event: 'repair-owner-notified', pr, head, detail }] } : undefined);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          updateTaskCard(statePath, card.id, (latestCard) => latestCard
            ? { ...latestCard, history: [...(latestCard.history ?? []), { at: now.toISOString(), event: 'repair-owner-notify-failed', pr, head, detail: reason }] } : undefined);
        }
      }
    }
    return { decision: 'repair-stopped', reason: judged.reason };
  }
  if (!input.liveMoves.has(judged.judgement.move)) return { decision: 'would-repair', reason: `${judged.judgement.move} via graph next-move → dispatch (shadow)` };
  const owner = (input.resolveOwner ?? resolveRepairOwner)(card);
  if (!owner.seat) {
    const reason = `repair owner seat missing: card ${card.id}; ${owner.reason ?? 'owner unresolved'}; launch refused`;
    updateTaskCard(statePath, card.id, (current) => current && current.status === 'launched'
      ? { ...current, status: 'failed', history: [...(current.history ?? []), { at: now.toISOString(), event: 'repair-owner-missing', pr, head, detail: reason }] } : undefined);
    return { decision: 'repair-stopped', reason };
  }
  if (input.repairBudget && input.repairBudget.requested >= input.repairBudget.max) {
    input.repairBudget.capped++;
    const reason = `repairMaxPerTick 상한 ${input.repairBudget.max} · 다음 틱에 재판정`;
    try { debug.log('task-agent', 'repair-tick-cap', { card: card.id, pr, head, max: input.repairBudget.max,
      requested: input.repairBudget.requested, capped: input.repairBudget.capped, move: judged.judgement.move }); } catch { /* fail-soft */ }
    return { decision: 'would-repair', reason };
  }
  const lastModel = latest?.toModel ?? '';
  const needsSubscriptionCheck = card.tier === '상' || card.tier === '특'
    || lastModel.includes('gpt-6-sol') || lastModel.includes('grok-4.6');
  const availability = input.modelAvailability ?? (needsSubscriptionCheck
    ? await repairModelAvailability(input.readBudgetInputs) : { codexSubscription: false, grokSubscription: false });
  if (latest?.status === 'failed' && (lastModel.includes('gpt-6-sol') && !availability.codexSubscription
    || lastModel.includes('grok-4.6') && !availability.grokSubscription)) {
    const reason = `repair model ${lastModel} subscription unavailable; retry deferred without downgrade`;
    try { debug.log('task-agent', 'repair-model-unavailable', { card: card.id, pr, head,
      failureType: 'subscription-unavailable', model: lastModel, resultPath: latest.resultPath }); } catch { /* fail-soft */ }
    if (now.getTime() - Date.parse(latest.at) >= ESCALATE_MS) {
      let alertClaimed = false;
      try { updateTaskCard(statePath, card.id, (current) => {
        const lastAlert = current?.history?.filter((entry) => entry.runId === latest.runId
          && entry.event.startsWith('repair-model-alert-')).at(-1);
        const staleClaim = lastAlert?.event === 'repair-model-alert-claimed'
          && now.getTime() - Date.parse(lastAlert.at) >= ALERT_CLAIM_STALE_MS;
        if (!current?.repairs?.some((entry) => entry.runId === latest.runId && entry.status === 'failed')
          || lastAlert && lastAlert.event !== 'repair-model-alert-failed' && !staleClaim) return undefined;
        alertClaimed = true;
        return { ...current, history: [...(current.history ?? []), { at: now.toISOString(),
          event: 'repair-model-alert-claimed', pr, head: latest.head, runId: latest.runId,
          resultPath: latest.resultPath, detail: reason }] };
      }); } catch { /* keep the failed repair eligible for a later tick */ }
      if (alertClaimed) {
        let event = 'repair-model-alert-sent';
        let detail = reason;
        try { (input.notify ?? defaultNotify)(owner.seat,
          `repair model unavailable >6h: card ${card.id} PR #${pr} run ${latest.runId} · ${reason} · inspect subscription or hand off`); }
        catch (error) { event = 'repair-model-alert-failed'; detail = `${reason} · ${String(error).slice(0, 200)}`; }
        try { updateTaskCard(statePath, card.id, (current) => current?.history?.some((entry) => entry.event === 'repair-model-alert-claimed'
          && entry.runId === latest.runId) ? { ...current, history: [...current.history, { at: now.toISOString(), event,
            pr, head: latest.head, runId: latest.runId, resultPath: latest.resultPath, detail }] } : undefined); }
        catch { /* a stale claim is retried on a later tick */ }
      }
    }
    return { decision: 'would-repair', reason };
  }
  const next = attempts.length + 1;
  // 결정 순간 만든 수 id — 아래 발사·카드·관측이 «이 값»만 쓴다(다시 만들지 않는다).
  const moveId = judged.moveId;
  const { from, to } = alternateRepairModel(card, availability);
  const nextModel = `${to.provider}/${to.model}`;
  const repeatSignature = latest?.status === 'failed' && latest.head.toLowerCase() === head.toLowerCase()
    && latest.reviewSignature === reviewSignature(input.mustFix) && latest.failureSignature
    && (latest.failureSignature.startsWith('gate:sha256:')
      || latest.failureSignature.startsWith('provider:ambiguous-primary:') && latest.toModel === nextModel)
    ? latest.failureSignature : null;
  if (repeatSignature) {
    const prior = latest!;
    const tests = prior.gateFailureTests?.slice(0, 4).join(' | ');
    const reason = `same PR/head/review deterministic repair failure ${repeatSignature}; owner repair required${tests ? ` · ${tests}` : ''}`;
    let recorded = false;
    updateTaskCard(statePath, card.id, (current) => {
      if (!current || current.status !== 'launched' || !current.repairs?.some((entry) =>
        entry.runId === prior.runId && entry.status === 'failed' && entry.failureSignature === repeatSignature
        && entry.reviewSignature === prior.reviewSignature)
        || current.history?.some((entry) => entry.event === 'repair-signature-repeat-stopped' && entry.pr === pr
          && entry.head?.toLowerCase() === head.toLowerCase() && entry.runId === prior.runId)) return undefined;
      recorded = true;
      return { ...current, status: 'failed', history: [...(current.history ?? []),
        { at: now.toISOString(), event: 'repair-signature-repeat-stopped', pr, head, runId: prior.runId, detail: reason }] };
    });
    if (recorded) try { debug.log('task-agent', 'repair-signature-repeat-stopped', { card: card.id, pr, head,
      signature: repeatSignature, priorRunId: prior.runId, skippedRelaunch: true }); } catch { /* fail-soft */ }
    let notifyClaimed = false;
    updateTaskCard(statePath, card.id, (current) => {
      const history = current?.history ?? [];
      const lastAlert = history.filter((entry) => entry.runId === prior.runId && entry.event.startsWith('repair-repeat-owner-')).at(-1);
      const staleClaim = lastAlert?.event === 'repair-repeat-owner-claimed'
        && now.getTime() - Date.parse(lastAlert.at) >= ALERT_CLAIM_STALE_MS;
      if (!current || !history.some((entry) => entry.event === 'repair-signature-repeat-stopped'
        && entry.pr === pr && entry.head?.toLowerCase() === head.toLowerCase() && entry.runId === prior.runId)
        || lastAlert && lastAlert.event !== 'repair-repeat-owner-failed' && !staleClaim) return undefined;
      notifyClaimed = true;
      return { ...current, history: [...history,
        { at: now.toISOString(), event: 'repair-repeat-owner-claimed', pr, head, runId: prior.runId, detail: reason }] };
    });
    if (notifyClaimed) {
      let event = 'repair-repeat-owner-sent';
      let detail = reason;
      try {
        (input.notify ?? defaultNotify)(owner.seat, `${reason} · card ${card.id} · owner ${owner.seat} via ${owner.source}`);
      } catch (error) {
        event = 'repair-repeat-owner-failed';
        detail = `${reason} · ${String(error).slice(0, 200)}`;
      }
      updateTaskCard(statePath, card.id, (current) => current?.history?.some((entry) =>
        entry.event === 'repair-repeat-owner-claimed' && entry.runId === prior.runId)
        ? { ...current, history: [...current.history, { at: now.toISOString(), event, pr, head, runId: prior.runId, detail }] } : undefined);
    }
    return { decision: 'repair-stopped', reason };
  }
  const runId = mintRunId();
  const resultPath = repairResultPath(statePath, card.id, pr, head, next, runId);
  const goalFile = resultPath.replace(/\.json$/, '.goal.txt');
  const repairContract = `기존 PR #${pr}의 head ${head}를 기존 같은 가지에서만 수리한다. 새 PR을 열지 않는다. 요청 범위만 수정하고 commit-only 결과를 반환한다. 착지는 열차가 한다 (--no-auto-merge).`;
  const goal = input.goalOverride ? `${repairContract}\n\n${input.goalOverride}`
    : `${repairContract}\n\n아래 must-fix 원문만 고친다.\n${input.mustFix.map((item, i) => `${i + 1}. ${item}`).join('\n')}`;
  mkdirSync(dirname(goalFile), { recursive: true });
  writeFileSync(goalFile, goal);
  let claimed = false;
  updateTaskCard(statePath, card.id, (current) => {
    if (!current || current.status !== 'launched' || (current.repairs ?? []).length !== (card.repairs ?? []).length) return undefined;
    claimed = true;
    return { ...current, repairs: [...(current.repairs ?? []), { pr, head, branch, at: now.toISOString(),
      move: judged.judgement.move, moveId, runId, resultPath, fromModel: from, toModel: `${to.provider}/${to.model}`,
      reviewSignature: reviewSignature(input.mustFix), status: 'requested' }],
      history: [...(current.history ?? []), { at: now.toISOString(), event: 'repair-launched', pr, head, runId,
        effect: judged.judgement.move, moveId, detail: `source pr:${pr} · owner ${owner.seat} via ${owner.source} · must-fix ${input.mustFix.length} · childLlm ${from} → ${to.provider}/${to.model}` }] };
  });
  if (!claimed) return { decision: 'repair-pending', reason: 'another tick claimed repair launch' };
  try {
    await (input.request ?? defaultRequestRepair)({ card: card.id, pr, head, repo, resultPath, goalFile,
      runId, model: to, seat: owner.seat, moveId,
      ...(card.parentRoleLlm?.length ? { parentRoleLlm: card.parentRoleLlm } : {}) });
    if (input.repairBudget) input.repairBudget.requested++;
  } catch (error) {
    const reason = `repair launch failed: ${error instanceof Error ? error.message : String(error)}`;
    updateTaskCard(statePath, card.id, (current) => current?.repairs?.some((entry) => entry.runId === runId && entry.status === 'requested')
      ? { ...current, repairs: current.repairs.map((entry) => entry.runId === runId ? { ...entry, status: 'failed' as const, detail: reason } : entry) } : undefined);
    return { decision: 'repair-failed', reason };
  }
  // The request may throw before a worker exists. A post-launch observation
  // failure must not turn an accepted worker into a failed launch.
  try {
    updateTaskCard(statePath, card.id, (current) => current?.repairs?.some((entry) => entry.runId === runId)
      && !current.history.some((entry) => entry.event === 'harness.role-llm' && entry.runId === runId)
      ? { ...current, history: [...current.history, { at: now.toISOString(), event: 'harness.role-llm', pr, head, runId,
        detail: `repair child model ${to.provider}/${to.model}` }] } : undefined);
  } catch (error) {
    try { debug.log('task-agent', 'repair-role-llm-observation-failed', { card: card.id, pr, head, runId, error: String(error) }); } catch { /* fail-soft */ }
  }
  try {
    if (input.observeLaunch) input.observeLaunch(judged.judgement.move, runId, moveId);
    else {
      passJourneyNode('next-move', { provenance: 'task-agent-repair', outcome: judged.judgement.move, runId,
        data: { card: card.id, source: `pr:${pr}`, pr, head, branch, mustFix: input.mustFix, moveId } });
      recordJourneyEdge(judged.route, 'dispatch', undefined, { moveId, runId, card: card.id, pr, head });
    }
  } catch (error) {
    const detail = `repair observation failed after worker launch: ${error instanceof Error ? error.message : String(error)}`;
    try { updateTaskCard(statePath, card.id, (current) => current
      ? { ...current, history: [...(current.history ?? []), { at: now.toISOString(), event: 'repair-observation-failed', pr, head, runId, detail }] } : undefined); }
    catch { /* launch remains requested even if its diagnostic cannot be persisted */ }
    return { decision: 'repair-requested', reason: `${judged.judgement.move} → dispatch · move ${moveId} · run ${runId} · ${detail}` };
  }
  return { decision: 'repair-requested', reason: `${judged.judgement.move} → dispatch · move ${moveId} · run ${runId} · ${from} → ${to.provider}/${to.model}` };
}
