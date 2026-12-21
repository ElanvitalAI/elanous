import { repairKey } from '../../land-graph/train/repair-pr.js';
import { addItem, listChecklist, type ChecklistAddInput } from '../../release-loop/checklist.js';
import { prodInstanceRoot, sameInstanceRoot } from '../../instance/resolve.js';
import { remedy } from './remedy.js';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { opsNumber, policiesDir } from '../ops-values/reader.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { ledgerReadState, liveMergedPrs, loadFleetConductorPolicy, readLedger } from '../fleet-conductor/graph-nodes.js';
import { elanGoalContract, liveRepairRowFor, withConductorLock } from '../fleet-conductor/external-goal.js';
import { salvageRepairOf, verifyGoal, writeGoal } from '../fleet-conductor/index.js';
import { mainRepairPolicy, retryableRepair } from '../../land-graph/train/main-red-state.js';
import { releaseLine } from '../../release-loop/release-line.js';
type Kind = 'test' | 'main-red' | 'pr' | 'host' | 'disk' | 'vm' | 'spot' | 'brain-login' | 'loop' | 'other';
interface Report {
  kind?: Kind; ref?: string; evidence?: string; by?: string;
  repairKey?: string; goalId?: string; head?: string; cls?: string; done?: string;
}
export interface Failure extends Report {
  id: string; kind: Kind; line: string; count: number; submitted: number;
  status: 'new' | 'routed' | 'fixing' | 'closed';
  retryJob?: string; verdict?: string; ladder?: string; door?: string; decision?: string; quick?: number; receipt?: string;
  launched?: number; cell?: string; priority?: 'P0' | 'P1'; helper?: string;
  routed?: number; closed?: number; proof?: string; pendingProof?: string; owner?: string; escalated?: number; error?: string;
}
const policy = 'failure-inbox.yaml';
const config = parse(readFileSync(join(policiesDir(), policy), 'utf8'));
export const isHealFailure = (row: Pick<Failure, 'kind'>): boolean => config.heal_kinds.includes(row.kind);
const path = (root: string) => join(root, 'failure-inbox.jsonl');
const dirOf = (root: string) => loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
export function failures(root = elanousStateRoot()) {
  const rows = new Map<string, Failure>();
  if (existsSync(path(root))) for (const line of readFileSync(path(root), 'utf8').split('\n')) {
    if (!line) continue;
    const row: Failure = JSON.parse(line);
    rows.set(row.id, row);
  }
  return [...rows.values()];
}
// Each append is a complete revision. Never hold the lock across runner awaits.
function edit<T>(root: string, fn: (rows: Failure[], save: (row: Failure) => void) => T) {
  mkdirSync(root, { recursive: true });
  const release = acquireLockSync(path(root) + '.lock', { breakDeadHolder: true });
  try { return fn(failures(root), row => appendFileSync(path(root), JSON.stringify(row) + '\n')); }
  finally { release(); }
}
export function recordFailure(message: string, report: Report, root: string, now: number) {
  const line = message.trim().split(/[\r\n]/)[0]!.trim();
  const kind = report.kind ?? 'other', ref = report.ref?.trim() ?? '';
  if (!line || !config.kinds.includes(kind)) throw Error('Expected an error line and a valid failure kind');
  if (kind === 'pr' && (!/^#?[1-9]\d*$/.test(ref) || !Number.isSafeInteger(Number(ref.replace('#', '')))))
    throw Error('PR failure requires a numeric --ref');
  // Train references are head-specific. A later head can fail with the same compiler diagnostic.
  const identity = kind === 'pr' ? ref.replace('#', '') + (report.head ? '@' + report.head : '') : ref;
  const hash = createHash('sha256').update(JSON.stringify([kind, identity, line])).digest('hex').slice(0, 20).toUpperCase();
  const id = edit(root, (rows, save) => {
    const prior = rows.find(r => r.id.startsWith(hash + '-') && r.closed === undefined);
    const id = prior?.id ?? hash + '-' + rows.length;
    save(prior ? { ...prior, count: prior.count + 1, evidence: report.evidence ?? prior.evidence, by: report.by ?? prior.by }
      : { ...report, id, line, kind, ref, submitted: now, count: 1, status: 'new' });
    return id;
  });
  return id;
}
export async function submitFailure(message: string, report: Report = {}, root = elanousStateRoot(), now = Date.now(), retry = false) {
  const id = recordFailure(message, report, root, now);
  const kind = report.kind, ref = report.ref?.trim();
  // Typed train receipts already require a structural repair. Interactive intake returns immediately.
  if (report.goalId || report.cls || retry || (kind === 'host' && ref === 'fleet-capacity')) await runInbox(root, now, id, undefined, retry);
  return failures(root).find(r => r.id === id)!;
}
export function routeFlowFailure(root: string, now: number, cell: ChecklistAddInput & { owner: string }) {
  const row = edit(root, (rows, save) => {
    const prior = rows.find(r => r.cell === cell.id);
    if (prior) return prior;
    const failure: Failure = { id: cell.id, kind: 'loop', ref: 'flow-council', by: 'TC', line: cell.title,
      evidence: cell.body, count: 1, submitted: now, routed: now, owner: cell.owner, cell: cell.id,
      status: 'routed', verdict: 'STRUCTURAL', priority: 'P0' };
    save(failure);
    return failure;
  });
  mail(root, row, cell.owner, 'FLOW-REPAIR');
}
// Synchronous GUARDIAN ticks use the same deduplicated HEAL handoff as the inbox runner.
export function requestFleetHeal(root: string, now: number, message: string, evidence: string) {
  const id = recordFailure(message, { kind: 'host', ref: 'fleet-capacity', by: 'GUARDIAN', evidence }, root, now);
  edit(root, (rows, save) => {
    const row = rows.find(r => r.id === id)!;
    if (row.routed || row.closed) return;
    mail(root, row, 'GUARDIAN', 'HEAL');
    save({ ...row, owner: 'HEAL', routed: now, status: 'routed' });
  });
  return id;
}
function mail(root: string, row: Failure, to: string, action: string) {
  mkdirSync(join(root, 'msg'), { recursive: true });
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  const key = 'failure:' + row.id + ':' + action;
  try { appendOnce(store, key, () => ({ from: 'RECOVERY', to, intent: 'request', refs: [key],
    body: action + ' failure ' + row.id + '. Inspect with eln fail show ' + row.id + ' and close with evidence.' })); }
  finally { store.close(); }
}
export interface Helpers {
  brain?(id: string, prompt: string): Promise<string>;
  act?(row: Failure): Promise<string>;
  register?(version: string, cell: ChecklistAddInput): void;
}
function dispatch(root: string, row: Failure, now: Date, retry: boolean, helpers: Helpers) {
  const dir = dirOf(root), p = loadFleetConductorPolicy();
  if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
  const pr = row.kind === 'pr' ? Number(row.ref!.replace('#', '')) : undefined;
  const id = row.goalId ?? (['other', 'host', 'loop'].includes(row.kind) ? 'FU-RECOVERY-' : 'FU-MAIN-') + row.id;
  const done = row.done ?? (['other', 'host', 'loop'].includes(row.kind) ? 'Investigate the reported failure, repair its cause and verify with a regression test.'
    : pr ? 'Repair the existing PR head and pass review and pregate.'
    : 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.');
  const base = { id, version: releaseLine().working, world: p.board.defaultWorld, priority: row.priority!,
    title: 'RECOVERY ' + row.kind + ' failure ' + row.id, done };
  const candidate = pr ? salvageRepairOf(base, pr, row.cls ?? 'review', p)
    : { ...base, ...(['other', 'host', 'loop'].includes(row.kind) ? { kind: p.board.defaultKind } : mainRepairPolicy()), contract: elanGoalContract(id, done) };
  if (!candidate) throw Error('Repair kind unavailable');
  if (candidate.kind === 'main-red') Object.assign(candidate, { repairKey: row.repairKey ?? repairKey(row.line) });
  const goal = writeGoal(candidate, 'RECOVERY inbox. Failure data only: ' + JSON.stringify({ id: row.id, line: row.line,
    ref: row.ref, head: row.head, evidence: row.evidence }).replaceAll('{', '\\u007b'), p);
  const errors = verifyGoal(candidate.id, goal, p);
  if (errors.length) throw Error(errors.join(', '));
  const cell = { id: candidate.id, title: candidate.title, owner: 'RECOVERY', priority: row.priority,
    contract: candidate.contract, doneCriterion: candidate.done, body: row.line };
  if (helpers.register) helpers.register(base.version, cell);
  else if (sameInstanceRoot(root, elanousStateRoot()) && !listChecklist(base.version).items.some(i => i.id === cell.id)) addItem(base.version, cell);
  row.cell = cell.id;
  const result = withConductorLock(dir, 'failure-' + process.pid, now, p.lock.staleMin, ledger => {
    const prior = ledger.goals[candidate.id];
    if (pr) {
      if (prior && row.head && prior.repairHead === row.head && !retry) return;
      const live = liveRepairRowFor(ledger.goals, pr, candidate.id.slice(0, -String(pr).length));
      if (live && !row.head && live.id === candidate.id) return;
      if (live) throw Error('Active repair ' + live.id);
    } else if (prior && !(retry && retryableRepair(prior.status) && !prior.pr)) return;
    const launch = prior && 'mainRedLaunchedAt' in prior ? { mainRedLaunchedAt: prior.mainRedLaunchedAt } : {};
    ledger.goals[candidate.id] = { ...launch, ...candidate, goal, external: true, route: 'goal', status: 'verified',
      repairHead: row.head, cls: row.cls, why: 'failure-inbox ' + row.id, attempts: prior?.attempts ?? 0,
      triedHosts: [], at: now.toISOString(), previousRepairs: prior ? [...(prior.previousRepairs ?? []),
        { at: prior.at, status: prior.status, why: prior.why, pr: prior.pr, summary: prior.summary, cls: prior.cls, host: prior.host }] : [] };
  });
  if (!result.ok) throw Error(result.busy);
  row.goalId = candidate.id;
}
const limit = (root: string, key: string) => opsNumber(policy + '#' + key, root);
const minute = 60_000;
async function classify(row: Failure, root: string, helpers: Helpers) {
  const match = row.goalId || row.cls ? undefined : Object.keys(config.doors).find(k => new RegExp(config.doors[k].match, 'i').test(row.line));
  const door = match === 'queue-drop' && !(row.kind === 'pr' && /^[a-f0-9]{40}$/.test(row.head ?? '')) ? undefined : match;
  const rule = config.doors[door ?? ''];
  let answer = '';
  if (!row.goalId && !row.cls) try {
    // A fleet CLI gets only a policy vocabulary, never a submitter's command or evidence.
    const signals = row.line.toLowerCase().match(/\b(tmpdir|host|gate|timeout|refused|loop|requeue|regression|crash|retry|blocked|batch|side effect|failure)\b/g);
    const prompt = 'Triage ' + row.kind + ' reports=' + row.count + ' signals=' + signals?.slice(0, 12).join(',') + ' available remedy=' + (door ?? 'none') +
      '. Output only P0 or P1, then surgery|quick-win|medium|long and QUICK|BOTH|STRUCTURAL. Prefer BOTH for recurring faults.';
    if (helpers.brain) answer = await helpers.brain(row.id, prompt);
    else if (sameInstanceRoot(root, prodInstanceRoot())) {
      const { runFleetPool } = await import('../../worker/fleet-pool-live.js');
      const { hostsFor } = await import('../resource-facts/index.js');
      const remaining = row.submitted + limit(root, 'failure_route_p50_min') * minute - Date.now();
      const signal = AbortSignal.timeout(Math.max(1, Math.min(remaining, loadFleetConductorPolicy().write.brainTimeoutSec * 1000)));
      const pool = runFleetPool({ tasks: [{ id: row.id, prompt, workKind: 'triage', shape: 'light' }],
        hosts: hostsFor('hand-placement'), local: false, signal });
      const note = await Promise.race([pool.then(p => p.notes[0]), new Promise<undefined>(resolve =>
        signal.addEventListener('abort', () => resolve(undefined), { once: true }))]);
      if (note?.ok) answer = note.summary;
    }
  } catch (error) { row.error = String(error); }
  const pick = /^(P[01]) (surgery|quick-win|medium|long) (QUICK|BOTH|STRUCTURAL)$/.exec(answer.trim());
  row.helper = pick ? 'fleet' : 'policy';
  row.priority = pick?.[1] === 'P1' && row.kind !== 'main-red' ? 'P1' : 'P0';
  row.owner = 'RECOVERY';
  row.door = door;
  row.verdict = rule ? (pick?.[3] === 'BOTH' ? 'BOTH' : rule.verdict) : 'STRUCTURAL';
  row.ladder = pick?.[2] ?? rule?.ladder ?? 'long';
  row.decision = [row.verdict, row.priority, row.ladder, door ?? 'fleet repair'].join(' ');
}
export async function sweepFailures(root = elanousStateRoot(), now = Date.now(), helpers: Helpers = {}) {
  const queue = failures(root).filter(r => !r.closed).sort((a,b) => Number(!!a.routed) - Number(!!b.routed));
  await Promise.all(Array.from({ length: Math.min(queue.length, limit(root, 'helpers')) }, async (_, slot) => {
    let release;
    try { release = acquireLockSync(path(root) + '.helper-' + slot, { maxTries: 1, breakDeadHolder: true,
      staleMs: limit(root, 'failure_structural_min') * minute }); } catch { return; }
    try {
      for (let row; (row = queue.shift()); ) {
        try { await runInbox(root, sameInstanceRoot(root, prodInstanceRoot()) ? Date.now() : now, row.id, undefined, false, helpers); }
        catch (error) { console.error('RECOVERY retry', row.id, error); }
      }
    } finally { release(); }
  }));
}
async function runInbox(root: string, now: number, only: string, proof?: string, retry = false, helpers: Helpers = {}) {
  const { runGraph } = await import('../../graph-runner/runner.js');
  const start = Date.now(), clock = () => now + (sameInstanceRoot(root, prodInstanceRoot()) ? Date.now() - start : 0);
  let unlock;
  try { unlock = acquireLockSync(path(root) + '.' + only, { maxTries: 1, breakDeadHolder: true, staleMs: limit(root,'failure_route_p50_min') * minute }); }
  catch (error) { if (proof) throw error; return; }
  try {
    const row = failures(root).find(r => r.id === only)!;
    if (row.closed) return;
    if (row.ref === 'flow-council' && row.cell && row.routed && row.by === 'TC') {
      if (proof) edit(root, (_, save) => save({ ...row, status: 'closed', closed: clock(), proof }));
      return;
    }
    const supply = row.kind === 'loop' && row.ref === 'supply-refill';
    if (supply || isHealFailure(row)) {
      if (!proof && row.routed) return;
      if (!proof) mail(root, row, supply ? 'BRD' : 'HEAL', supply ? 'SUPPLY' : 'HEAL');
      edit(root, (rows, save) => {
        const latest = rows.find(r => r.id === only)!;
        if (latest.closed !== undefined) return; // HEAL may have completed while routing mail.
        save({ ...latest, owner: supply ? 'SUPPLY' : 'HEAL', routed: latest.routed ?? clock(),
          status: proof ? 'closed' : 'routed', ...(proof ? { closed: clock(), proof } : {}) });
      });
      return;
    }
    if (row.owner !== 'RECOVERY') { delete row.verdict; row.status = 'new'; }
    const stage = (fn: () => void | Promise<void>) => async () => {
      const before = JSON.stringify(row);
      try { await fn(); } catch (error) { row.error = String(error); }
      if (JSON.stringify(row) !== before) edit(root, (rows, save) => {
        const latest = rows.find(r => r.id === only)!;
        save({ ...row, count: latest.count, evidence: latest.evidence, by: latest.by });
      });
      return { ok: true, outcome: 'done' };
    };
    const result = await runGraph(join(policiesDir(), '../failure-inbox/graph.yaml'), { quiet: true, deps: { root, inProcessHandlers: {
      'classify-llm': stage(async () => {
        if (!row.verdict) { await classify(row, root, helpers); row.routed = clock(); }
      }),
      act: stage(async () => {
        if (proof) row.pendingProof = proof;
        if (row.pendingProof || !row.verdict) return;
        if (row.door && !row.receipt) try {
          row.receipt = await (helpers.act?.(row) ?? remedy(root, row));
          row.quick = clock();
          if (row.verdict === 'QUICK') row.pendingProof = row.receipt;
        } catch (error) { row.error = String(error); }
        if (row.verdict === 'QUICK' && !row.receipt && clock() - row.submitted >= limit(root, 'failure_quick_min') * minute) {
          row.verdict = 'BOTH';
          row.decision = 'BOTH ' + row.priority + ' ' + row.ladder + ' · QUICK overdue, launching repair';
        }
        if (row.verdict !== 'QUICK' && (!row.cell || row.status === 'new' || retry)) dispatch(root, row, new Date(clock()), retry || !!row.cell, helpers);
        row.status = 'routed';
        if (!row.door || row.receipt) delete row.error;
      }),
      watch: stage(() => {
        const goals = readLedger({ dir: dirOf(root) }).goals, merged = liveMergedPrs(root);
        const goal = row.goalId ? goals[row.goalId] : undefined;
        const pr = row.kind === 'pr' ? Number(row.ref!.replace('#', '')) : goal?.pr;
        if (goal?.greenReceipt) row.pendingProof = goal.greenReceipt;
        if (goal?.status === 'placed' || goal?.pr || row.pendingProof || (pr && merged?.has(pr))) row.status = 'fixing';
        if (goal?.inboxLaunchedAt) row.launched ??= Date.parse(goal.inboxLaunchedAt);
        if (goal && !goal.pr && !goal.greenReceipt && ['failed','carded'].includes(goal.status)) row.status = 'new';
        if (pr && merged?.has(pr)) row.pendingProof ??= 'PR merged #' + pr;
      }),
      finish: stage(() => {
        const evidence = row.pendingProof;
        if (evidence) {
          // A green measurement can race placement. Retire only this incident's unplaced goal.
          if (row.goalId && /^test green/i.test(evidence)) {
            const dir = dirOf(root);
            if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
            const result = withConductorLock(dir, 'green-' + process.pid, new Date(now), loadFleetConductorPolicy().lock.staleMin, l => {
              const goal = l.goals[row.goalId!];
              if (goal?.status === 'verified' && goal.why === 'failure-inbox ' + row.id) {
                goal.status = 'done';
                goal.summary = evidence;
              }
            });
            if (!result.ok) { row.error = result.busy; return; }
          }
          delete row.error;
          delete row.pendingProof;
          row.proof = evidence;
          row.closed = clock();
          row.status = 'closed';
        } else {
          const key = !row.routed ? 'failure_route_p50_min' : row.door && !row.quick ? 'failure_quick_min'
            : !row.launched ? 'failure_structural_min' : 'failure_close_p50_min';
          if (!row.escalated && clock() - row.submitted >= limit(root, key) * minute) {
            mail(root, row, 'TC', 'Escalate'); row.escalated = clock();
          }
        }
      }),
    } } });
    if (result.status !== 'done') throw Error('Failure sweep ' + result.status);
  } finally { unlock(); }
}
export async function closeFailure(id: string, evidence: string, root = elanousStateRoot(), now = Date.now()) {
  if (!/^(PR merged #?[1-9]\d*|(?:test green|host ready)\s+\S.*)$/i.test(evidence.trim()))
    throw Error('Provide PR merged #number, test green <receipt> or host ready <receipt>');
  const target = failures(root).find(r => r.id === id);
  if (!target) throw Error('Unknown failure');
  if (/^host ready/i.test(evidence.trim()) && !isHealFailure(target) && target.kind !== 'loop' && target.kind !== 'other')
    throw Error('Host readiness cannot clear a test or PR failure');
  if (target.kind === 'pr' && /^PR merged/i.test(evidence.trim()) &&
      evidence.trim().match(/\d+$/)?.[0] !== target.ref?.replace('#', '')) throw Error('Wrong PR receipt');
  await runInbox(root, now, id, evidence.trim());
  const row = failures(root).find(r => r.id === id);
  if (!row || (row.closed === undefined && !row.pendingProof)) throw Error('Failure closure unavailable');
  return row;
}

// HEAL owns infrastructure revisions; a concurrent repeat must retain its count and evidence.
export function recordHealResult(root: string, id: string, now: number, proof: string | undefined, detail: string, expectedCount: number) {
  return edit(root, (rows, save) => {
    const row = rows.find(r => r.id === id);
    if (!row || row.closed !== undefined || !isHealFailure(row)) return;
    if (row.count !== expectedCount) proof = undefined;
    save({ ...row, owner: 'HEAL', quick: now, routed: row.routed ?? now, status: proof ? 'closed' : 'routed',
      ...(proof ? { closed: now, proof } : { error: detail }) });
  });
}
