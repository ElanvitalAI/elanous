import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { launchModeOf, rescueAllows } from './rescue.js';
import { join } from 'node:path';
import { fetchLinearIssues } from '../connectors/linear.js';
import { getSecretAsync } from '../nexus/config/secrets/index.js';
import { getUserConfig } from '../user-config/reader.js';
import { emitDecision } from '../live/detail-switch.js';
import { debug, redactSecretText } from '../debug/log.js';
import { loopEvent } from '../loops/observe.js';
import { runtimeUniverse } from '../provenance/provenance.js';
import { checkLoops, daemonScheduleEntries, entriesFromRegistry, extendHealthyLauncher, launcherEvidence, notifyOwners, scheduleFindings, versionEvidence, type CheckEntry } from '../loops/checker.js';
import { listSchedules, schedulesDbPath, type ScheduleRow } from '../domains/schedule-registry.js';
import { Database } from 'bun:sqlite';
import { defaultLoopRoot, listAllLoops, listLoops } from '../loops/registry.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { redactSecrets } from '../task-cards/card-store.js';
import { directiveHash } from './directive.js';
import { notifyOutcome, type OutcomeNotifyDeps } from './outcome-notify.js';
import { recordIntakeOnCards, recordTriageOnCards, recordLaunchOnCard, recordOutcomeOnCard, recordHitlOnCard, type StewardCardDeps } from './steward-cards.js';
import { planLaunches, launch, collectOutcomes, raiseHitl, readLaunchLedger, saveLaunchLedger, type LaunchDeps } from './launch.js';
import { listFabricExecutionCandidates } from '../self-dev/fabric-plan-core.js';
import { InvalidWorkingBackwardsDraft, recordWorkingBackwardsOnCards } from './working-backwards.js';
import { CardStore } from '../task-cards/card-store.js';
import { draftWithinBudget, triageWithinBudget } from './triage-budget.js';
import { askSteward, classifyIssue, installedCapabilities, planIssues, ruleJudgment, unsafeReason, type ClassifiedIssue, type StewardAsk } from './triage-plan.js';
import { failureAlertText, markStageStart, markStageEnd, readFailureStreak, shouldAlert, writeFailureStreak, type FailureStreak, type StewardStage } from './failure-streak.js';
import { briefVerdictChange } from './digest-delivery.js';

export type Rung = 0 | 1 | 2 | 3 | 4 | 5 | 'hitl';
/** `other` = the judge chose human review for a reason outside the four named ones (kept as HITL, never downgraded). */
export type HitlReason = 'money' | 'public' | 'security' | 'irreversible' | 'other';
export interface TriageIssue { identifier: string; ref: string; title: string; body: string }
export interface TriageDecision {
  issue: string; rung: Rung; dependsOn: string[]; priority: number; duplicateOf?: string;
  hitlReason?: HitlReason; why: string; role?: string; cost?: number;
  /** Owner track from `loops.steward.tracks` (absent when no table is configured or the judge picked none of its keys). */
  owner?: string;
  /** Carried from a previous triage without a current judgment; scheduling must not route it. */
  deferred?: true;
  capability?: ClassifiedIssue['capability'];
}
export interface ScheduledDecision extends TriageDecision { disposition: 'now' | 'wait' | 'hitl' }
export interface StewardSettings {
  /** `rescue` (HQ-SEAT): live launches/harvest/alerts/decision cards only — see ./rescue.ts. */
  mode?: 'off' | 'shadow' | 'live' | 'rescue'; linearTeam?: string;
  roles?: Record<string, { maxConcurrent?: number }>;
  budget?: number;
  tracks?: Record<string, string>;
  alertAfterFailures?: number;
  launch?: 'off' | 'shadow' | 'live';
  maxParallel?: number;
  podPool?: string;
}
export interface StewardDeps {
  fetch?: typeof fetch;
  getSecret?: (id: string) => Promise<string | undefined>;
  judge?: (issue: TriageIssue, issues: TriageIssue[], tracks?: Record<string, string>) => Promise<unknown>;
  decide?: typeof emitDecision;
  sendDigest?: (text: string) => Promise<void>;
  /** 흐름 판정 변화 브리핑 한 줄 발송(OVW-BRIEF) — 생략하면 킨드 `ops-report`(운영 봇)이 기본. */
  sendBrief?: (text: string) => Promise<void>;
  now?: () => Date;
  root?: string;
  cardStore?: StewardCardDeps['store'];
  warn?: (message: string) => void;
  ask?: StewardAsk;
  /** Maximum time for each working-backwards wish draft in schedule (milliseconds). */
  draftItemMs?: number;
  /** Maximum time for the whole wish-drafting phase in schedule (milliseconds); wishes still undrafted are carried. */
  draftDeadlineMs?: number;
  launchSettings?: Pick<StewardSettings, 'mode' | 'launch' | 'maxParallel' | 'podPool'>;
  launchCommand?: LaunchDeps['command'];
  spawnLaunch?: LaunchDeps['spawn'];
  /** Isolated OP view for tests; production resolves the registered HQ seat (launch.ts stewardLaunchSeat). */
  launchSeat?: LaunchDeps['launchSeat'];
  launchGate?: LaunchDeps['gate'];
  outcomeNotify?: Pick<OutcomeNotifyDeps, 'document' | 'message' | 'worktreeCommand' | 'loadOrigin' | 'loadOrigins'>;
  /** Internal command boundary: the current sync has already claimed this pid. */
  stageOwnedByCommand?: boolean;
  /** Isolated scheduler inventory for this tick; production reads the unified registry. */
  scheduleInventory?: () => CheckEntry[];
  daemonSchedules?: () => ScheduleRow[];
}

/** rescue launches/harvests like live (HQ-SEAT). */
const liveLike = (mode: StewardSettings['mode']): boolean => mode !== undefined && launchModeOf(mode) === 'live';

export function stewardSettings(): StewardSettings {
  return getUserConfig().loops?.steward ?? { mode: 'shadow' };
}

function effectiveStewardMode(settings: StewardSettings): 'off' | 'shadow' | 'live' | 'rescue' {
  return settings.mode ?? settings.launch ?? 'shadow';
}

function resolvedStewardSettings(override?: StewardDeps['launchSettings']): StewardSettings {
  const settings = { ...stewardSettings(), ...override };
  if (override?.launch !== undefined && override.mode === undefined) settings.mode = override.launch;
  return { ...settings, mode: effectiveStewardMode(settings) };
}

function parseJudgment(issue: TriageIssue, raw: unknown, tracks?: Record<string, string>): TriageDecision {
  const value = typeof raw === 'string' ? JSON.parse(raw) as unknown : raw;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid triage judgment: ${issue.identifier}`);
  const d = value as Record<string, unknown>;
  if (![0, 1, 2, 3, 4, 5, 'hitl'].includes(d.rung as Rung) ||
      !Array.isArray(d.dependsOn) || !d.dependsOn.every(v => typeof v === 'string') ||
      typeof d.priority !== 'number' || !Number.isFinite(d.priority) || typeof d.why !== 'string' || !d.why.trim()) {
    throw new Error(`Invalid triage judgment: ${issue.identifier}`);
  }
  const forced = unsafeReason(issue);
  const named = forced ?? (['money', 'public', 'security', 'irreversible'].includes(d.hitlReason as string) ? d.hitlReason as HitlReason : undefined);
  // A HITL judgment without one of the four named reasons stays HITL (`other`) — one issue must not stop the stage.
  const hitlReason = named ?? (d.rung === 'hitl' ? 'other' as const : undefined);
  return {
    issue: issue.identifier, rung: hitlReason ? 'hitl' : d.rung as Rung,
    dependsOn: d.dependsOn as string[], priority: d.priority as number,
    ...(typeof d.duplicateOf === 'string' ? { duplicateOf: d.duplicateOf } : {}),
    ...(hitlReason ? { hitlReason } : {}), why: (d.why as string).trim().replace(/\s+/g, ' '),
    ...(typeof d.role === 'string' ? { role: d.role } : {}),
    ...(typeof d.cost === 'number' && Number.isFinite(d.cost) && d.cost >= 0 ? { cost: d.cost } : {}),
    ...(tracks && typeof d.owner === 'string' && Object.hasOwn(tracks, d.owner) ? { owner: d.owner } : {}),
  };
}

/** Liaison is authoritative for known actors; retain configured legacy tracks and fail open if unavailable. */
async function stewardTracks(tracks?: Record<string, string>): Promise<Record<string, string> | undefined> {
  // Keep command-node subprocess startup independent from the full liaison kit. Race and lock commands may
  // provide their own stage runner and should be ready before optional triage policy data is loaded.
  const { loadLiaisonMap } = await import('../kit/liaison/index.js');
  const liaison = loadLiaisonMap();
  if (!liaison) return tracks;
  const table = { ...tracks };
  for (const [id, actor] of liaison.actors) {
    if (actor.area.trim()) table[id] = actor.area;
  }
  return table;
}

/** Format the resolved role table as prompt lines. */
export function trackTablePrompt(tracks?: Record<string, string>): string {
  if (!tracks || !Object.keys(tracks).length) return '';
  const keys = Object.keys(tracks);
  return `\n담당 트랙(owner) — 아래 중 하나(${keys.map(k => JSON.stringify(k)).join('|')}) · 이슈가 어느 트랙 일인지:\n${keys.map(k => `- ${k}: ${tracks[k]}`).join('\n')}`;
}

export async function triageIssues(issues: TriageIssue[], judge?: NonNullable<StewardDeps['judge']>, decide: typeof emitDecision = emitDecision, tracks?: Record<string, string>, previous: Array<TriageDecision & { inputHash?: string }> = [], ask: StewardAsk = askSteward, budget?: { deadlineMs: number; perIssueMs: number; concurrency: number }): Promise<TriageDecision[]> {
  const started = judge ? 0 : Date.now();
  const classified: ClassifiedIssue[] = [];
  const classifiedIds = new Set<string>();
  const counts = { rule: 0, classify: 0, planning: 0 };
  // Inventory is shared by every classification in this batch; do not spawn --help per issue.
  let inventory: ReturnType<typeof installedCapabilities> | undefined;
  const signal = (result: TriageDecision): void => {
    try { debug.log('steward.triage', 'decision', {
      kind: String(result.rung), target: result.issue, wouldAct: false,
    }); } catch { /* logging must not change the judgment */ }
    decide({ kind: result.rung === 'hitl' ? 'ESCALATE' : 'ROUTE', what: result.issue, reason: result.why,
      purpose: 'steward triage', target: result.owner ? `${result.rung} · ${result.owner}` : String(result.rung), refs: { issue: result.issue } });
  };
  const { decisions } = await triageWithinBudget({ issues, previous, tracks, ...(budget ?? {}), judge: async (issue, observedIssues) => {
    try {
      if (judge) return parseJudgment(issue, await judge(issue, observedIssues ?? issues, tracks), tracks);
      const byRule = ruleJudgment(issue, observedIssues ?? issues);
      if (byRule) { counts.rule++; return { ...byRule, dependsOn: [], priority: 0 }; }
      counts.classify++;
      const row = await classifyIssue(issue, ask, inventory ??= installedCapabilities());
      return { ...row, dependsOn: [], priority: 0 };
    } catch (error) {
      try { debug.log('steward.stage', 'judgment-invalid', { issue: issue.identifier, reason: redactSecrets(String(error)) }); } catch { /* fail-soft */ }
      return { issue: issue.identifier, rung: 'hitl', hitlReason: 'other', dependsOn: [], priority: 0, why: 'triage judgment unavailable — human review' };
    }
  }, onJudged: result => {
    if (!judge && !result.deferred && !result.duplicateOf &&
        result.why !== 'triage judgment unavailable — human review' &&
        result.why !== 'triage judgment timed out — human review' &&
        result.why !== 'triage deferred — deadline') {
      classified.push({ issue: result.issue, rung: result.rung, why: result.why,
        ...(result.capability ? { capability: result.capability } : {}),
        ...(result.hitlReason ? { hitlReason: result.hitlReason } : {}) });
      classifiedIds.add(result.issue);
    } else signal(result);
  } });
  const planningBatch = classified.slice();
  if (!judge && planningBatch.length) {
    const remaining = 240_000 - (Date.now() - started);
    try {
      if (remaining <= 0) throw new Error('planning deadline');
      counts.planning++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let plans;
      try {
        plans = await Promise.race([planIssues(planningBatch, ask, tracks, issues), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('planning deadline')), remaining);
        })]);
      } finally { if (timer) clearTimeout(timer); }
      const byIssue = new Map(plans.map(plan => [plan.issue, plan]));
      for (const row of decisions) {
        const plan = byIssue.get(row.issue);
        if (plan && !row.deferred) {
          row.priority = plan.priority;
          row.dependsOn = plan.dependsOn;
          if (plan.owner) row.owner = plan.owner;
        }
      }
    } catch (error) {
      debug.log('steward.stage', 'planning-invalid', { reason: redactSecrets(String(error)) });
      for (const row of decisions) if (classifiedIds.has(row.issue) && !row.deferred && !row.duplicateOf) {
        row.rung = 'hitl'; row.hitlReason = 'other'; row.why = 'triage judgment unavailable — human review';
      }
    }
    for (const row of decisions) if (classifiedIds.has(row.issue) && !row.deferred) signal(row);
  }
  debug.log('steward.triage', 'llm-calls', counts);
  return decisions;
}

/** Stable priority-ordered topological schedule; missing/cyclic dependencies wait, never auto-approve. */
export function scheduleTriage(decisions: TriageDecision[], settings: StewardSettings = {}, running: Record<string, number> = {}, completed: ReadonlySet<string> = new Set()): ScheduledDecision[] {
  const byId = new Map(decisions.map(d => [d.issue, d]));
  if (byId.size !== decisions.length) throw new Error('Duplicate issue identifier');
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const sorted: TriageDecision[] = [];
  const visit = (item: TriageDecision): void => {
    if (visited.has(item.issue) || visiting.has(item.issue)) return;
    visiting.add(item.issue);
    for (const dep of item.dependsOn) { const upstream = byId.get(dep); if (upstream) visit(upstream); }
    visiting.delete(item.issue); visited.add(item.issue); sorted.push(item);
  };
  for (const item of [...decisions].sort((a, b) => a.priority - b.priority || a.issue.localeCompare(b.issue))) visit(item);
  const slots = { ...running };
  let remaining = settings.budget ?? Infinity;
  return sorted.map(item => {
    const role = item.owner ?? item.role ?? String(item.rung);
    const max = settings.roles?.[role]?.maxConcurrent ?? Infinity;
    const blocked = item.dependsOn.some(dep => !completed.has(dep));
    const status: ScheduledDecision['disposition'] = item.deferred || item.rung === 'hitl' || item.hitlReason ? 'hitl' :
      item.rung === 0 || item.duplicateOf || blocked || (slots[role] ?? 0) >= max || (item.cost ?? 0) > remaining ? 'wait' : 'now';
    if (status === 'now') { slots[role] = (slots[role] ?? 0) + 1; remaining -= item.cost ?? 0; }
    return { ...item, disposition: status };
  });
}

async function linear<T>(key: string, query: string, variables: Record<string, unknown>, fetchFn: typeof fetch): Promise<T> {
  let response: Response;
  try { response = await fetchFn('https://api.linear.app/graphql', { method: 'POST', headers: { Authorization: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) }); }
  catch { throw new Error('Linear GraphQL request failed'); }
  if (!response.ok) throw new Error(`Linear GraphQL HTTP ${response.status}`);
  let body: { data?: T; errors?: unknown[] };
  try { body = await response.json() as typeof body; }
  catch { throw new Error('Linear GraphQL invalid JSON response'); }
  if (body.errors?.length || !body.data) throw new Error('Linear GraphQL returned errors or missing data');
  return body.data;
}

function graphRunId(): string | undefined {
  const path = process.env.ELANOUS_GRAPH_CONTEXT;
  if (!path) return undefined;
  try {
    const context = JSON.parse(readFileSync(path, 'utf8')) as { graphId?: string; runId?: string };
    return context.graphId === 'steward' && /^[a-zA-Z0-9._-]+$/.test(context.runId ?? '') ? context.runId : undefined;
  } catch { return undefined; }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

function skippedPath(root: string): string {
  // A graph run has a stable id across command nodes. Without a graph context,
  // keep the skip until the next sync: stage subprocess parents may differ.
  const runId = graphRunId();
  return join(root, 'steward', runId ? `skipped-${runId}.json` : 'skipped-no-context.json');
}

function currentOpen(root: string, stage: StewardStage): FailureStreak['open'] & { pid?: number; runId?: string } {
  const open = readFailureStreak(root).open;
  return open ?? { stage, startedAt: new Date().toISOString() };
}

function skipOverlappingRun(root: string, open: FailureStreak['open'] & { pid?: number; runId?: string }): void {
  // The skip marker is shared by every stage of one graph run. A loser inside the SAME run must not write it,
  // or the winner's own triage·schedule·report would skip too — it just exits.
  if (open.runId && open.runId === graphRunId()) {
    debug.log('steward.stage', 'skipped-overlap-same-run', { openStage: open.stage, pid: open.pid });
    return;
  }
  debug.log('steward.stage', 'skipped-overlap', { openStage: open.stage, pid: open.pid });
  writeFileSync(skippedPath(root), JSON.stringify({ openStage: open.stage, pid: open.pid }));
  logTickDecision(root, 'skipped', `overlapping ${open.stage} (pid ${open.pid ?? 'unknown'})`);
}

function reportPath(root: string): string { return join(root, 'steward', 'observe.json'); }

type TickDecision = { verdict: 'launched' | 'failed'; reason: string; goalId?: string };

function logTickDecision(root: string | undefined, verdict: 'launched' | 'skipped' | 'reported' | 'failed', reason: string, goalId?: string): void {
  const runId = graphRunId();
  const marker = root && runId && existsSync(join(root, 'steward')) ? join(root, 'steward', `decision-logged-${runId}.json`) : undefined;
  const decision = { verdict, reason: redactSecretText(reason), ...(goalId ? { goalId } : {}), ...(runId ? { runId } : {}) };
  if (marker) try {
    const previous = JSON.parse(readFileSync(marker, 'utf8')) as { verdict?: string; reason?: string };
    // A replay keeps the first success; a failure replaces a success; a success after a failure replaces the failure.
    if (previous.verdict === decision.verdict && previous.reason === decision.reason) return;
    if (previous.verdict !== 'failed' && verdict !== 'failed') return;
  } catch { /* Missing or stale marker: retry the observation. */ }
  try {
    debug.log('loop.steward', 'decision', decision);
    if (marker) writeFileSync(marker, JSON.stringify(decision));
  } catch { /* Observation must not change the tick outcome. */ }
}

function tickDecisionPath(root: string, runId: string): string {
  return join(root, 'steward', `decision-${runId}.json`);
}
function rememberLaunchDecision(root: string, entry: TickDecision): void {
  const runId = graphRunId();
  if (!runId) return;
  const path = tickDecisionPath(root, runId);
  try {
    let current: TickDecision | undefined;
    try { current = JSON.parse(readFileSync(path, 'utf8')) as TickDecision; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return; }
    // Keep the first failure (and its goal/cause), even if a retried schedule later succeeds.
    if (current?.verdict === 'failed' || current?.verdict === entry.verdict) return;
    writeFileSync(path, JSON.stringify(entry));
  } catch { /* An unavailable observation store must not block execution. */ }
}
function readLaunchDecision(root: string): TickDecision | undefined {
  const runId = graphRunId();
  if (!runId) return undefined;
  try { return JSON.parse(readFileSync(tickDecisionPath(root, runId), 'utf8')) as TickDecision; }
  catch { return undefined; }
}
function logStageFailure(root: string, stage: StewardStage, reason: string): void {
  const runId = graphRunId();
  if (runId) try { rmSync(tickDecisionPath(root, runId), { force: true }); } catch { /* Observation must not change the failure. */ }
  logTickDecision(root, 'failed', `${stage}: ${reason}`);
}
const SCHEDULE_CHECK_MS = 15 * 60_000;

/** Atomic marker write: stage the payload at `<marker>.tmp-<pid>`, then renameSync it into place so a
 *  crash mid-write never leaves a half-written marker for the next sync to trip over. */
export function writeScheduleCheckMarker(
  marker: string,
  at: Date,
  write: (path: string, data: string) => void = writeFileSync,
): void {
  const tmp = `${marker}.tmp-${process.pid}`;
  try {
    write(tmp, JSON.stringify({ at: at.toISOString() }));
    renameSync(tmp, marker);
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* Preserve the write or rename error. */ }
    throw error;
  }
}

/** Called by runStewardStage(sync) under its stage slot, never from the checker CLI. */
async function checkStewardSchedules(root: string, settings: StewardSettings, deps: StewardDeps): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  const marker = join(root, 'steward', 'schedule-check.json');
  let previous: { at?: string } = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(marker, 'utf8'));
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      && (!('at' in parsed) || typeof parsed.at === 'string')) {
      previous = parsed as typeof previous;
    } else {
      debug.log('steward.schedule-check', 'marker-recovered', { reason: 'invalid-marker-shape' });
    }
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') { /* first run in this window — previous stays {} */ }
    else if (error instanceof SyntaxError) {
      // Corrupt marker bytes self-heal: previous stays {} so this check runs now and the fresh
      // writeScheduleCheckMarker below replaces the broken file. The recovery is observed.
      debug.log('steward.schedule-check', 'marker-recovered', { reason: redactSecretText(String(error)) });
    }
    else throw error;
  }
  const elapsed = now.getTime() - Date.parse(previous.at ?? '');
  if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < SCHEDULE_CHECK_MS) return;
  const inventory = deps.scheduleInventory ?? (() => {
    const repo = deps.root ?? defaultLoopRoot();
    const registryOptions = { now, root: repo, stateRoot: root,
      ...(deps.root ? { schedules: [] } : {}) };
    const { entries } = entriesFromRegistry({ now, listAllLoops: () => listAllLoops(registryOptions) });
    const graphs = listLoops(registryOptions);
    const byId = new Map(graphs.map(graph => [graph.id, graph.file]));
    return versionEvidence(launcherEvidence(entries.map(entry => byId.has(entry.id)
      ? { ...entry, file: byId.get(entry.id) } : entry), root), repo, root);
  });
  const daemonRows = deps.daemonSchedules ?? (() => {
    const path = deps.root ? join(root, 'schedules.db') : schedulesDbPath();
    if (!existsSync(path)) return [];
    try {
      const db = new Database(path, { readonly: true });
      try { return listSchedules(db); } finally { db.close(); }
    } catch (error) {
      debug.log('steward.schedule-check', 'daemon-inventory-unavailable', { reason: redactSecretText(String(error)) });
      return [];
    }
  });
  const entries = inventory();
  const seen = new Set(entries.map(entry => entry.id));
  const checked = checkLoops([...entries, ...daemonScheduleEntries(daemonRows(), now).filter(row => !seen.has(row.id))], now);
  const findings = scheduleFindings(checked, now);
  if (settings.mode === 'live') {
    let recovered = 0;
    const unresolved = findings.filter(finding => {
      try {
        if (extendHealthyLauncher(root, finding, now)) { recovered++; return false; }
      } catch (error) {
        debug.log('steward.schedule-check', 'recovery-failed', { id: finding.id, reason: redactSecretText(String(error)) });
      }
      return true;
    });
    const remainingChecks = checked.filter(row => unresolved.some(finding => finding.id === row.id && finding.kind === row.state));
    const ownerRequests = notifyOwners(remainingChecks, { root, now }, unresolved);
    const opEscalations = notifyOwners(remainingChecks, { root, now }, unresolved, true);
    debug.log('steward.schedule-check', 'routing', { ownerRequests, opEscalations, recovered });
  }
  debug.log('steward.schedule-check', 'checked', { count: checked.length, findings: findings.length, mode: settings.mode });
  writeScheduleCheckMarker(marker, now);
}

function readState(path: string): { issues: Record<string, string>; digestDay?: string } {
  try { return JSON.parse(readFileSync(path, 'utf8')) as ReturnType<typeof readState>; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { issues: {} }; throw error; }
}

/** Each command node invokes one stage. Live launch still requires the launch gate; merge and approval remain with the harness and human. */
export async function runStewardStage(stage: 'sync' | 'triage' | 'schedule' | 'report', deps: StewardDeps = {}): Promise<void> {
  const settings = resolvedStewardSettings(deps.launchSettings);
  if (settings.mode === 'off') return;
  const root = deps.root ?? effectiveInstanceRoot();
  if (stage === 'sync' && !deps.stageOwnedByCommand) {
    return withStageSlot(root, async () => {
      const open = readFailureStreak(root).open as (FailureStreak['open'] & { pid?: number }) | undefined;
      if (open?.pid && isProcessAlive(open.pid)) { skipOverlappingRun(root, open); return; }
      rmSync(skippedPath(root), { force: true });
      await runStewardStage(stage, { ...deps, stageOwnedByCommand: true });
    }, () => { skipOverlappingRun(root, currentOpen(root, stage)); });
  }
  const dir = join(root, 'steward');
  mkdirSync(dir, { recursive: true });
  const snapshot = join(dir, 'issues.json');
  const judgments = join(dir, 'triage.json');
  const schedule = join(dir, 'schedule.json');
  const fetchFn = deps.fetch ?? fetch;
  const skip = skippedPath(root);
  if (stage !== 'sync' && existsSync(skip)) return;
  const runId = (graphRunId() ?? process.env.ELANOUS_RUN_ID?.trim()) || `steward-stage-${randomUUID()}`;
  let outcome: 'ok' | 'fail' = 'fail';
  try {
  if (stage === 'sync') {
    // The schedule check is an add-on to sync: its failure is observed, never allowed to stop the Linear sync.
    try { await checkStewardSchedules(root, settings, deps); }
    catch (error) { debug.log('steward.schedule-check', 'failed', { reason: redactSecretText(String(error)) }, { level: 'warn' }); }
  }
  const key = await (deps.getSecret ?? getSecretAsync)('connector.linear.apiKey');
  if (!key) throw new Error('connector.linear.apiKey missing');
  if (stage === 'sync') {
    const events = await fetchLinearIssues({ apiKey: key, teamKey: settings.linearTeam ?? 'ELA', fetch: fetchFn });
    const issues = events.map(e => ({ identifier: e.identifier, ref: e.ref, title: e.title, body: e.body }));
    writeFileSync(snapshot, JSON.stringify(issues));
    const cardIssues = issues.filter((issue): issue is TriageIssue => typeof issue.identifier === 'string');
    if (cardIssues.length) {
      const observeCardFailure = (error: unknown, issue?: string): void => {
        const message = `steward sync: card write failed${issue ? ` (${issue})` : ''}: ${redactSecrets(error instanceof Error ? error.message : String(error))}`;
        try { debug.log('steward.cards', 'write-failed', { error: message }); } catch { /* observation must not fail sync */ }
        try { (deps.warn ?? console.warn)(message); } catch { /* observation must not fail sync */ }
      };
      try {
        const store = deps.cardStore ?? new CardStore(root);
        try {
          for (const issue of cardIssues) {
            try { recordIntakeOnCards(store, [issue], deps.now); }
            catch (error) { observeCardFailure(error, issue.identifier); }
          }
        } finally { if (!deps.cardStore) store.close(); }
      } catch (error) { observeCardFailure(error); }
    }
  } else if (stage === 'triage') {
    const issues = JSON.parse(readFileSync(snapshot, 'utf8')) as TriageIssue[];
    const judge = deps.judge;
    let previous: Array<TriageDecision & { inputHash?: string }> = [];
    try {
      const parsed: unknown = JSON.parse(readFileSync(judgments, 'utf8'));
      if (Array.isArray(parsed) && parsed.every((item): item is TriageDecision & { inputHash?: string } =>
        item !== null && typeof item === 'object' && typeof item.issue === 'string' &&
        (item.inputHash === undefined || typeof item.inputHash === 'string') &&
        (item.deferred === undefined || item.deferred === true) &&
        (item.contextInputs === undefined || (Array.isArray(item.contextInputs) &&
          item.contextInputs.every((id: unknown) => typeof id === 'string'))) &&
        [0, 1, 2, 3, 4, 5, 'hitl'].includes(item.rung) &&
        Array.isArray(item.dependsOn) && item.dependsOn.every((dep: unknown) => typeof dep === 'string') &&
        typeof item.priority === 'number' && Number.isFinite(item.priority) && typeof item.why === 'string')) previous = parsed;
    } catch { /* Missing or corrupt previous judgments are an empty cache. */ }
    const { appendTriageTick, readTriageTicks, triageItemEvents, triageItemMetrics, triageTickBudget, triageTickCycle,
      triageTickHealth, triageTickKey } = await import('./triage-budget.js');
    const ticks = readTriageTicks(root);
    const cycle = triageTickCycle(ticks.at(-1), triageTickKey(issues));
    const budget = triageTickBudget({ cycle, issueCount: issues.length });
    const decisions = await triageIssues(issues, judge, deps.decide, await stewardTracks(settings.tracks), previous, deps.ask, budget);
    writeFileSync(judgments, JSON.stringify(decisions));
    const events = triageItemEvents({ cycle, issues, decisions, previous });
    const metrics = triageItemMetrics(events);
    const mode = settings.mode ?? 'shadow';
    const health = triageTickHealth({ previous: ticks.at(-1), mode, events });
    for (const event of events) debug.log('steward.triage', 'item-event', { ...event, health: health.health });
    debug.log('steward.triage', 'tick', { cycle, basis: budget.basis, perIssueMs: budget.perIssueMs,
      concurrency: budget.concurrency, ...metrics, ...health });
    appendTriageTick(root, { at: new Date().toISOString(), mode, key: cycle.key, ticks: cycle.ticks, issues: issues.length,
      deadlineMs: budget.deadlineMs, perIssueMs: budget.perIssueMs, concurrency: budget.concurrency,
      reused: metrics.byOutcome.reused, judged: metrics.byOutcome.judged, timedOut: metrics.byOutcome['timed-out'],
      deferred: metrics.byOutcome.deferred, ...health, events });
  } else if (stage === 'schedule') {
    const decisions = JSON.parse(readFileSync(judgments, 'utf8')) as TriageDecision[];
    const pending = new Set(decisions.flatMap(decision => decision.dependsOn));
    const completed = new Set<string>();
    if (pending.size) {
      const ids = [...pending];
      for (let offset = 0; offset < ids.length; offset += 250) {
        const batch = ids.slice(offset, offset + 250);
        let cursor: string | null = null;
        do {
          const data: { issues: { nodes: Array<{ identifier: string; state?: { type: string } }>; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await linear(key,
            // IssueFilter has no `identifier` field (HTTP 400 GRAPHQL_VALIDATION_FAILED · 10-02 measured); `id` accepts identifiers like ELA-1.
            'query($ids:[ID!]!,$after:String){issues(filter:{id:{in:$ids}},first:250,after:$after){nodes{identifier state{type}} pageInfo{hasNextPage endCursor}}}',
            { ids: batch, after: cursor }, fetchFn);
          if (!Array.isArray(data.issues?.nodes) || !data.issues.pageInfo ||
              (data.issues.pageInfo.hasNextPage && (!data.issues.pageInfo.endCursor || data.issues.pageInfo.endCursor === cursor))) {
            throw new Error('Linear dependencies incomplete');
          }
          for (const item of data.issues.nodes) if (pending.has(item.identifier) && item.state?.type === 'completed') completed.add(item.identifier);
          cursor = data.issues.pageInfo.hasNextPage ? data.issues.pageInfo.endCursor : null;
        } while (cursor);
      }
    }
    let rows = scheduleTriage(decisions, settings, {}, completed);
    const issues = existsSync(snapshot) ? JSON.parse(readFileSync(snapshot, 'utf8')) as TriageIssue[] : [];
    // L2 — a new-capability wish gets its PR/FAQ and manual drafts on the card before any launch is recorded.
    // Only new-capability rows: triage sections are written first so the card reads intake → triage → prfaq → manual → launch;
    // the report stage repeats both calls idempotently. A wish whose draft is invalid goes to hitl on its own —
    // the other rows (and the shadow ledger) still proceed this tick.
    {
      const present = new Set(issues.map(issue => issue.identifier));
      const wishes = rows.filter(row => present.has(row.issue) && row.capability === 'new-capability' && row.rung !== 'hitl');
      const store = wishes.length ? deps.cardStore ?? new CardStore(root) : undefined;
      const invalid = new Set<string>();
      const carried = new Set<string>();
      if (store) try {
        recordTriageOnCards(wishes, issues, { root, store, now: deps.now });
        const outcome = await draftWithinBudget({
          wishes, perItemMs: deps.draftItemMs ?? 120_000, deadlineMs: deps.draftDeadlineMs ?? 240_000,
          // Bound the ask itself so a late answer cannot write to a store closed after this tick.
          draft: (wish, expired) => recordWorkingBackwardsOnCards([wish], issues, store,
            (prompt, role) => Promise.race([(deps.ask ?? askSteward)(prompt, role), expired])),
        });
        for (const wish of outcome.invalid) {
          invalid.add(wish.issue);
          debug.log('steward.stage', 'draft-invalid', { issue: wish.issue });
        }
        for (const { wish, reason } of outcome.carried) {
          carried.add(wish.issue);
          debug.log('steward.schedule', 'draft-carried', { issue: wish.issue, reason });
        }
      } finally { if (!deps.cardStore) store.close(); }
      if (invalid.size || carried.size) rows = rows.map(row => invalid.has(row.issue)
        ? { ...row, rung: 'hitl' as const, disposition: 'hitl' as const, hitlReason: 'other' as const, why: 'working-backwards draft invalid' }
        : carried.has(row.issue) ? { ...row, deferred: true as const, disposition: 'wait' as const } : row);
    }
    for (const row of rows) try { debug.log('steward.schedule', 'decision', {
      kind: row.disposition, target: row.issue, wouldAct: row.disposition === 'now' && liveLike(settings.mode),
    }); } catch { /* logging must not change the schedule */ }
    writeFileSync(schedule, JSON.stringify(rows));
    const ledger = readLaunchLedger(root);
    const launchDeps: LaunchDeps = { root, settings, ledger, command: deps.launchCommand, spawn: deps.spawnLaunch, gate: deps.launchGate, launchSeat: deps.launchSeat };
    const cardDeps = { root, store: deps.cardStore, now: deps.now };
    collectOutcomes(ledger, launchDeps);
    const plan = planLaunches(rows, issues, ledger, settings);
    // Keep fabric candidates distinct from Linear launches until a fabric executor is wired.
    writeFileSync(join(dir, 'fabric-candidates.json'), JSON.stringify(listFabricExecutionCandidates(root)));
    for (const { issue, row } of plan.hitl) {
      const entry = raiseHitl(issue, row, launchDeps);
      recordHitlOnCard(issue, entry, cardDeps);
    }
    let launchDecision: TickDecision | undefined;
    for (const item of plan.launches) {
      const entry = launch(item, launchDeps);
      const decision: TickDecision | undefined = entry.status === 'launched'
        ? { verdict: 'launched', reason: 'harness run spawned', goalId: `linear:${item.issue.identifier}` }
        : entry.status === 'failed'
          ? { verdict: 'failed', reason: entry.reason ?? 'launch failed', goalId: `linear:${item.issue.identifier}` }
          : undefined;
      if (decision && (!launchDecision || (decision.verdict === 'failed' && launchDecision.verdict !== 'failed'))) launchDecision = decision;
      recordLaunchOnCard(item.issue, entry, cardDeps);
    }
    if (launchDecision) rememberLaunchDecision(root, launchDecision);
    if (settings.mode === 'shadow') {
      const { recordShadowTick } = await import('./readiness.js');
      const tick = recordShadowTick(root, rows, plan, (deps.now ?? (() => new Date()))());
      debug.log('steward.readiness', 'shadow-tick', tick);
    }
  } else {
    const rows = JSON.parse(readFileSync(schedule, 'utf8')) as ScheduledDecision[];
    const path = reportPath(root);
    const state = readState(path);
    const at = (deps.now ?? (() => new Date()))().toISOString();
    const issues = JSON.parse(readFileSync(snapshot, 'utf8')) as TriageIssue[];
    try {
      const present = new Set(issues.map(issue => issue.identifier));
      const known = rows.filter(row => present.has(row.issue));
      const store = deps.cardStore ?? new CardStore(root);
      try {
        recordTriageOnCards(known, issues, { root, store, now: deps.now });
        // Rows without a capability verdict (legacy, injected or unjudged) proceed; only drafting is skipped for them.
        await recordWorkingBackwardsOnCards(known, issues, store, deps.ask ?? askSteward);
      } finally { if (!deps.cardStore) store.close(); }
    } catch (error) {
      const message = `steward report: card write failed: ${redactSecrets(error instanceof Error ? error.message : String(error))}`;
      debug.log('steward.cards', 'write-failed', { error: message });
      (deps.warn ?? console.warn)(message);
      if (error instanceof InvalidWorkingBackwardsDraft) throw error;
    }
    for (const row of rows) {
      const issue = issues.find(item => item.identifier === row.issue);
      if (!issue) continue;
      const body = `스튜어드 observe · ${row.disposition} · rung ${row.rung} · 우선순위 ${row.priority} · 의존 ${row.dependsOn.join(', ') || '없음'}${row.duplicateOf ? ` · 중복 ${row.duplicateOf}` : ''} · ${row.why}${row.hitlReason ? ` · HITL ${row.hitlReason}` : ''}`;
      const hash = directiveHash(body);
      if (state.issues[row.issue] === hash) continue;
      const result = await linear<{ commentCreate: { success: boolean } }>(key, 'mutation($input:CommentCreateInput!){commentCreate(input:$input){success}}', { input: { issueId: issue.ref, body } }, fetchFn);
      if (!result.commentCreate?.success) throw new Error(`Linear comment failed: ${row.issue}`);
      state.issues[row.issue] = hash;
      writeFileSync(path, JSON.stringify(state));
    }
    const ledger = readLaunchLedger(root);
    const outcomes = collectOutcomes(ledger, { root, settings, ledger, command: deps.launchCommand, spawn: deps.spawnLaunch, launchSeat: deps.launchSeat });
    for (const outcome of outcomes) {
      const issue = issues.find(item => item.identifier === outcome.issue) ??
        { identifier: outcome.issue, title: outcome.title, ref: '', body: '' };
      recordOutcomeOnCard(issue, outcome, { root, store: deps.cardStore, now: deps.now });
      notifyOutcome(outcome, { root, ledger, shadow: !(settings.mode === 'live' || settings.mode === 'rescue' && rescueAllows(settings.mode, 'alert', { issue: outcome.issue })), ...deps.outcomeNotify });
      const prefix = ['telegram', 'pwa', 'tui', 'cli'].includes(outcome.source) ? `${outcome.source} · ` : '';
      await (deps.sendDigest ?? sendStewardDigest)(`${prefix}${issue.title} · PR ${outcome.prNumber ?? '없음'} · ${outcome.status}`);
      outcome.reported = true;
      saveLaunchLedger(root, ledger);
    }
    const justCollected = new Set(outcomes.map(outcome => outcome.issue));
    for (const outcome of Object.values(ledger.launches)) {
      if ((!liveLike(settings.mode) && outcome.status === 'shadow' && !outcome.notified) ||
          (liveLike(settings.mode) && !justCollected.has(outcome.issue) && outcome.reported && outcome.notified !== 'shadow') ||
          // A finished run whose PR waits for merge still owes the wish's chat its PR link (once; failures retry).
          (liveLike(settings.mode) && outcome.awaitingMerge === true && !outcome.reported && outcome.notified !== 'sent')) {
        notifyOutcome(outcome, { root, ledger, shadow: !(settings.mode === 'live' || settings.mode === 'rescue' && rescueAllows(settings.mode, 'alert', { issue: outcome.issue })), ...deps.outcomeNotify });
      }
    }
    const day = at.slice(0, 10);
    let digested = false;
    if (state.digestDay !== day) {
      const send = deps.sendDigest ?? sendStewardDigest;
      await send(`스튜어드 ${day}: ${rows.map(row => `${row.issue} ${row.disposition}`).join(' · ')}`);
      state.digestDay = day;
      writeFileSync(path, JSON.stringify(state));
      digested = true;
    }
    try {
      await briefVerdictChange(root, { send: deps.sendBrief });
    } catch (error) {
      const message = `steward report: verdict brief failed: ${redactSecretText(error instanceof Error ? error.message : String(error))}`;
      debug.log('steward.verdict-brief', 'failed', { error: message });
      (deps.warn ?? console.warn)(message);
    }
    const launched = readLaunchDecision(root);
    if (launched) logTickDecision(root, launched.verdict, launched.reason, launched.goalId);
    else if (outcomes.length || digested) logTickDecision(root, 'reported', outcomes.length ? `${outcomes.length} outcome(s) reported` : 'daily digest sent');
    else logTickDecision(root, 'skipped', 'no new outcome or digest');
  }
  outcome = 'ok';
  } finally {
    try { loopEvent('steward', 'tick', { runId, stage, outcome, reason: outcome,
      sourceRef: 'graphs/steward/steward.yaml', profile: settings.mode,
      provenance: settings.mode === 'live' || settings.mode === 'rescue'
        ? { universe: runtimeUniverse(), source: 'real' }
        : { universe: runtimeUniverse(), source: 'shadow', device: 'steward' } }); }
    catch { /* Observation must not change the stage outcome. */ }
  }
}

async function sendStewardDigest(text: string): Promise<void> {
  const { deliver } = await import('../domains/outbound-alert.js');
  if (!deliver(text, 'ops-report')) throw new Error('steward digest delivery failed');
}

export interface StewardCommandDeps extends StewardDeps {
  runStage?: typeof runStewardStage;
  deliverAlert?: (text: string, kind: 'alert') => boolean | Promise<boolean>;
}

// One stage at a time per instance: an exclusive flock(2) on a stable file, taken in-process through libc
// (as graph-tick does). The kernel drops it when the process dies, so a killed stage never leaves a stale lock.
// The `flock` command-line tool is Linux-only — on macOS, where the steward cron runs, it does not exist (10-01).
const STAGE_LOCK_WAIT_MS = 15 * 60_000;

async function withStageSlot<T>(root: string, run: () => Promise<T>, onBusy?: () => T): Promise<T> {
  const dir = join(root, 'steward');
  mkdirSync(dir, { recursive: true });
  const library = process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : process.platform === 'linux' ? 'libc.so.6' : null;
  if (!library) throw new Error(`steward stage lock unavailable on ${process.platform}`);
  const { dlopen, FFIType } = await import('bun:ffi');
  const lib = dlopen(library, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
  const flock = (fd: number, operation: number): number => lib.symbols.flock(fd, operation) as number;
  const fd = openSync(join(dir, 'stage-slot.lock'), 'a');
  // LOCK_EX|LOCK_NB (2|4), retried on a timer: a blocking FFI call would freeze the event loop, and a holder in the
  // same process could then never release (the lock is per open file, so a second open in one process contends too).
  // With onBusy (sync), one try only: a busy slot means another run is in flight — skip instead of waiting.
  if (onBusy && flock(fd, 2 | 4) !== 0) { closeSync(fd); lib.close(); return onBusy(); }
  const deadline = Date.now() + STAGE_LOCK_WAIT_MS;
  while (flock(fd, 2 | 4) !== 0) {
    if (Date.now() >= deadline) { closeSync(fd); lib.close(); throw new Error('steward stage lock unavailable: another stage is still running'); }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  try { return await run(); }
  finally { try { flock(fd, 8); } finally { closeSync(fd); lib.close(); } }
}

/** The command-node boundary records both normal exits and an unclosed stage from a killed process. */
export async function runStewardStageCommand(stage: StewardStage, deps: StewardCommandDeps = {}): Promise<0 | 1> {
  if (resolvedStewardSettings(deps.launchSettings).mode === 'off') {
    if (stage === 'sync') logTickDecision(deps.root ?? effectiveInstanceRoot(), 'skipped', 'steward mode off');
    return 0;
  }
  const root = deps.root ?? effectiveInstanceRoot();
  if (stage !== 'sync' && existsSync(skippedPath(root))) return 0;
  try {
    return await withStageSlot(root, async () => {
    const now = deps.now ?? (() => new Date());
    const threshold = stewardSettings().alertAfterFailures ?? 3;
    const alertIfNeeded = async (state: FailureStreak): Promise<void> => {
      if (!shouldAlert(state, threshold)) return;
      try {
        const send = deps.deliverAlert ?? (async (text: string, kind: 'alert') => {
          const { deliver } = await import('../domains/outbound-alert.js');
          return deliver(text, kind) !== false;
        });
        if (!await send(failureAlertText(state, root), 'alert')) throw new Error('steward alert delivery failed');
        state.alertedAt = now().toISOString();
        writeFailureStreak(root, state);
        debug.log('steward.streak', 'alerted', { consecutive: state.consecutive, stage: state.lastStage });
      } catch (error) {
        try { debug.log('steward.streak', 'alert-failed', { consecutive: state.consecutive, stage: state.lastStage,
          reason: redactSecretText(error instanceof Error ? error.message : String(error)) }); } catch { /* alert observability must not change the stage result */ }
      }
    };
    const open = readFailureStreak(root).open as (FailureStreak['open'] & { pid?: number; runId?: string }) | undefined;
    if (stage === 'sync') {
      if (open?.pid && isProcessAlive(open.pid)) {
        skipOverlappingRun(root, open);
        return 0;
      }
      rmSync(skippedPath(root), { force: true });
    } else if (existsSync(skippedPath(root))) return 0;
    const hadOpen = open !== undefined;
    const started = markStageStart(root, stage, now());
    if (started.open) {
      Object.assign(started.open, { pid: process.pid, ...(graphRunId() ? { runId: graphRunId() } : {}) });
      writeFailureStreak(root, started);
    }
    if (hadOpen) {
      debug.log('steward.streak', 'recorded', { consecutive: started.consecutive, stage: started.lastStage });
      await alertIfNeeded(started);
    }
    let error: unknown;
    let ok = false;
    try { await (deps.runStage ?? runStewardStage)(stage, { ...deps, stageOwnedByCommand: true }); ok = true; }
    catch (caught) { error = caught; }
    const reason = ok ? '' : redactSecretText(error instanceof Error ? error.message : String(error)).slice(0, 300);
    const state = markStageEnd(root, stage, ok, reason, now());
    debug.log('steward.streak', 'recorded', { consecutive: state.consecutive, stage });
    await alertIfNeeded(state);
    if (!ok) {
      console.error(`steward ${stage}: stage failed — ${reason}`);
      debug.log('steward.stage', 'failed', { stage, reason });
      if (stage === 'sync' || !existsSync(skippedPath(root))) logStageFailure(root, stage, reason);
      return 1;
    }
    return 0;
    }, stage === 'sync' ? () => { skipOverlappingRun(root, currentOpen(root, stage)); return 0 as const; } : undefined);
  } catch (error) {
    try { if (stage === 'sync' || !existsSync(skippedPath(root))) logStageFailure(root, stage, error instanceof Error ? error.message : String(error)); }
    catch { /* Observation must not change the stage error. */ }
    throw error;
  }
}

export async function runStewardNodeCommand(
  stage: StewardStage,
  deps: StewardCommandDeps = {},
  registerSink: () => Promise<unknown> = async () => (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('steward'),
): Promise<0 | 1> {
  try { await registerSink(); }
  catch (error) {
    console.error(`steward ${stage}: log sink registration failed — ${redactSecretText(error instanceof Error ? error.message : String(error))}`);
  }
  return runStewardStageCommand(stage, deps);
}

if (import.meta.main) {
  const stage = process.argv[2];
  if (!['sync', 'triage', 'schedule', 'report'].includes(stage ?? '')) {
    console.error('steward: expected sync|triage|schedule|report');
    process.exitCode = 2;
  } else {
    void runStewardNodeCommand(stage as StewardStage).then(code => { process.exitCode = code; }).catch((error: unknown) => {
      console.error(`steward ${stage}: ${redactSecretText(error instanceof Error ? error.message : String(error))}`);
      process.exitCode = 1;
    });
  }
}
