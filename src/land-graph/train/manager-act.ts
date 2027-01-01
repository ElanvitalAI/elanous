// Observation: durable prescriptions. Judgment: existing refusal taxonomy + ops policy.
// Repair: execute a door, carry pending work, escalate the unchanged leader to its owner's up.
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadAuditPolicy } from '../../kit/landing-audit/index.js';
import { waitOf } from '../../kit/landing-audit/waits.js';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appendJsonl, readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { opsNumber, policiesDir } from '../../kit/ops-values/reader.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { readTailRows } from '../../kit/pipeline-check/probes.js';
import { tickHasTime } from '../../kit/tick-clock/index.js';
import { superviseRefusals, type SuperviseAct } from './refusals.js';

type Route = { door: string; owner: string };
type Task = Route & { id: string; reason: string; count: number; deadline: string; act: SuperviseAct; requestId?: string };
type State = { at: number; total: number; pending: Task[]; leader?: Task; checked?: boolean };
export interface ManagerDoors {
  execute(task: Task): Promise<string>;
  escalate(key: string, to: string, evidence: string): string;
}
export function managerPolicy(root: string) {
  const doc = parse(readFileSync(join(policiesDir(), 'train-manager-act.yaml'), 'utf8'));
  const actors = parse(readFileSync(join(policiesDir(), 'liaison-map.yaml'), 'utf8')).actors;
  const owner = (name: string) => Object.keys(actors).find(id => id === name || actors[id].display === name);
  const route = (act: SuperviseAct): Route => {
    const named = doc.codes[act.code] ?? doc.routes[act.category] ?? doc.routes.unknown;
    const r = act.prIds?.length || named.door === 'fail-host' ? named : doc.no_pr;
    const id = owner(r.owner);
    if (!id) throw Error('Missing R&R owner: ' + r.owner);
    return { door: r.door, owner: id };
  };
  const n = (key: string) => opsNumber('train-manager-act.yaml#' + key, root);
  return { route, up: (id: string): string | undefined => actors[id]?.up,
    period: n('period_min') * 60_000, top: n('top_n'), cap: n('per_tick'), timeout: n('door_timeout_sec') * 1000, ratio: n('spike_ratio'), spike: n('spike_min') };
}
export const managerTailBytes = (root: string) => opsNumber('train-manager-act.yaml#ledger_tail_bytes', root);

/** A door that neither answers nor refuses ends with its task's own deadline: the caller holds the act lock while it waits. */
async function untilDeadline<T>(answer: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([answer, new Promise<never>((_, no) => { timer = setTimeout(() => no(Error('No answer before the deadline')), Math.max(1, ms)); })]); }
  finally { clearTimeout(timer); }
}

export async function managerAct(root: string, acts: readonly SuperviseAct[], counts: readonly { code: string; count: number }[],
  now: Date, doors = liveManagerDoors(root, now)) {
  const file = join(root, 'land-graph', 'manager-act.json');
  const release = tryAdvisoryFileLock(file + '.lock');
  if (!release) return;
  try {
    const p = managerPolicy(root), at = +now, began = performance.now();   // an earlier door may have used up the time of a later one
    const ledger = join(root, 'land-graph', 'manager-prescriptions.jsonl');
    const recorded = existsSync(ledger) ? readTailRows(ledger, managerTailBytes(root)) : [];
    const log = (row: { id?: string; [key: string]: unknown }) => {
      if (!row.id || !recorded.some(r => r.id === row.id)) appendJsonl(ledger, { at: now.toISOString(), ...row });
    };
    let state = readJson<State>(file);
    if (existsSync(file) && !state) throw Error('Prescription state unreadable');
    const total = counts.reduce((sum, c) => sum + c.count, 0);
    // 12-22: one door that could never answer stayed pending for 16 h, and no new prescription is made while anything is pending.
    // A task past its own deadline ends with one row, before anything else can fail; the next round reads the refusals afresh.
    const late = state?.pending.filter(t => at >= Date.parse(t.deadline)) ?? [];
    if (state && late.length) {
      for (const task of late) log({ id: task.id + ':expired', event: 'prescription-expired', reason: task.reason, count: task.count, door: task.door, owner: task.owner, deadline: task.deadline });
      state.pending = state.pending.filter(t => !late.includes(t));
      writeJsonAtomic(file, state);
    }
    if (state?.leader && !state.checked && at >= state.at + p.period) try {
      const before = state.leader, count = counts.find(c => c.code === before.reason)?.count ?? 0;
      if (count >= before.count) {
        const up = p.up(before.owner);
        if (!up || up === 'TRAIN-MANAGER' || up === before.owner) throw Error('No non-self escalation owner for ' + before.owner);
        const evidence = JSON.stringify({ reason: before.reason, before: before.count, count, owner: before.owner, request: before.requestId ?? before.id });
        const requestId = doors.escalate(before.id + ':up', up, evidence);
        log({ id: before.id + ':up', event: 'escalation', reason: before.reason, owner: up, requestId, evidence });
      }
      state.checked = true;
      writeJsonAtomic(file, state);
    } catch (error) { log({ event: 'escalation-error', reason: state.leader.reason, owner: state.leader.owner, error: String(error) }); }
    // An empty observation must not consume the next period: the first real refusal is actionable now.
    const due = !state || (!state.leader && acts.length > 0) || at >= state.at + p.period;
    const spike = state && total >= Math.max(p.spike, state.total * p.ratio) && total > state.total;
    if ((!state || !state.pending.length) && (due || spike)) {
      const pending = acts.slice(0, p.top).map(act => ({ ...p.route(act), act, reason: act.code, count: act.count,
        id: `tm:act:${at}:${act.code}`, deadline: new Date(at + p.period).toISOString() }));
      // A spike must not reset the previous leader's hourly check.
      const retainLeader = spike && !due && !!state?.leader;
      state = { at: retainLeader ? state!.at : at, total, pending,
        leader: retainLeader ? state!.leader : pending[0], checked: retainLeader ? state!.checked : false };
      writeJsonAtomic(file, state);
    }
    if (!state) return;
    for (const task of state.pending.slice(0, p.cap)) {
      if (!tickHasTime()) break;
      try {
        const requestId = recorded.find(r => r.id === task.id)?.requestId ?? await untilDeadline(doors.execute(task), Date.parse(task.deadline) - at - (performance.now() - began));
        if (typeof requestId !== 'string' || !requestId) throw Error('Door returned no receipt');
        log({ id: task.id, event: 'prescription', reason: task.reason, count: task.count, door: task.door, owner: task.owner, requestId, deadline: task.deadline });
        if (state.leader?.id === task.id) state.leader.requestId = requestId;
        state.pending = state.pending.filter(t => t.id !== task.id);
        writeJsonAtomic(file, state);
      } catch (error) {
        log({ event: 'door-error', reason: task.reason, door: task.door, error: String(error) });
        state.pending = [...state.pending.filter(t => t.id !== task.id), task];
        writeJsonAtomic(file, state);
      }
    }
  } finally { release(); }
}

export function liveManagerDoors(root: string, now: Date, headFor?: (pr: number) => Promise<string | null>): ManagerDoors {
  const headOf = async (pr: number) => {
    if (headFor) return headFor(pr);
    const { fetchPrHeadAsync, livePaths } = await import('./live.js');
    return fetchPrHeadAsync(livePaths().repo, pr, managerPolicy(root).timeout);
  };
  const mail = (key: string, to: string, body: string) => {
    const { openMsgStore, defaultMsgStorePath } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
    const { appendOnce } = require('../../msg/append-once.js') as typeof import('../../msg/append-once.js');
    const store = openMsgStore(defaultMsgStorePath(root));
    try { return 'msg:' + appendOnce(store, key, () => ({ from: 'TRAIN-MANAGER', to, kind: 'request', body, refs: [key] })).mail.id; }
    finally { store.close(); }
  };
  return { escalate: mail, async execute(task) {
    const evidence = JSON.stringify({ reason: task.reason, count: task.count, prs: task.act.prIds, hosts: task.act.hosts, next: task.act.next });
    if (task.door === 'hold-owner') return mail(task.id, task.owner, `Expired hold requires reassessment. ${evidence}`);
    if (task.door === 'fail-host' || task.door === 'fail-repair') {
      const { submitFailure } = await import('../../kit/failure-inbox/index.js');
      const refs = task.door === 'fail-host' ? (task.act.hosts.length ? task.act.hosts : ['fleet-capacity']) : (task.act.prIds ?? []).map(String);
      if (!refs.length) throw Error('Repair intake needs a PR identity');
      const ids: string[] = [];
      for (const ref of refs) {
        const row = await submitFailure(task.reason, { kind: task.door === 'fail-host' ? 'host' : 'pr', ref, by: 'TRAIN-MANAGER', evidence }, root, +now);
        ids.push('fail:' + row.id);
      }
      return ids.join(',');
    }
    if (task.door === 'train-recheck') {
      const { askTrainRecheck } = await import('./recheck.js');
      askTrainRecheck(root, { id: task.id, at: +now, reason: task.reason, hosts: task.act.hosts });
      return task.id;
    }
    if (task.door === 'train-drop') {
      const { fileQueueStore, landTrainQueuePath } = await import('./queue.js');
      const { dropQueueLine, queueDropFile } = await import('./queue-drop.js');
      const file = landTrainQueuePath(root), queue = fileQueueStore(file);
      const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
      for (const pr of task.act.prIds ?? []) {
        const line = text.split('\n').find(l => Number(l.split('|')[0]) === pr);
        const head = line?.match(/\bhead=([a-f0-9]{12,40})\b/i)?.[1];
        if (line && !head) throw Error('Stale queue line has no head identity');
        const current = head ? await headOf(pr) : null;
        if (head && !current) throw Error('Current PR head unavailable');
        if (head && current?.toLowerCase().startsWith(head.toLowerCase())) continue; // A fresh replacement line is not stale.
        if (head && !dropQueueLine(queue, queueDropFile(file), { pr, head, by: 'TRAIN-MANAGER', why: task.reason }, () => now)) throw Error('Queue busy');
      }
      return task.id;
    }
    if (task.door === 'bisect') {
      const { livePaths, livePorts, resolveCars, loadLandTrainPolicyFile } = await import('./live.js');
      const { runLandTrain } = await import('./body.js');
      const { parseLandTrainPolicy } = await import('./plan.js');
      const { liveClaimTake } = await import('../../cli/land-train-cli.js');
      const { readCompositionHold } = await import('./composition-hold.js');
      const { landTrainQueuePath } = await import('./queue.js');
      const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl') };
      const policy = parseLandTrainPolicy(loadLandTrainPolicyFile(undefined, root));
      const { cars, skipped } = await resolveCars(task.act.prIds ?? [], paths);
      if (!cars.length || skipped.length) throw Error('Bisect awaits eligible cars');
      const ports = livePorts(policy, paths);
      ports.supervise = undefined;
      const middle = Math.ceil(cars.length / 2);
      for (const half of [cars.slice(0, middle), cars.slice(middle)]) if (half.length) {
        const accepted = liveClaimTake(root)(half, batch => {
          if (readCompositionHold(landTrainQueuePath(root), +now)) throw Error('Composition held');
          ports.ledger({ event: 'train.take', prs: batch.map(c => c.pr) });
        });
        try {
          const result = await runLandTrain(accepted, ports, { ...policy, isolate: { ...policy.isolate, mode: 'split' } }, { signal: AbortSignal.timeout(managerPolicy(root).timeout) });
          const { submitRepair } = await import('./regate-repair.js');
          const { culpritRepair } = await import('./queue.js');
          for (const car of result.culprits) await submitRepair(culpritRepair(car), root, +now);
        }
        finally { ports.ledger({ event: 'train.serve-done', cars: accepted.map(c => c.pr) }); }
        if (accepted.length !== half.length) throw Error('Bisect claim busy');
      }
      return task.id;
    }
    const { liveReviewIo } = await import('../../kit/stage-ledger/review-live.js');
    const { requestReview } = await import('../../kit/stage-ledger/review.js');
    const ids: string[] = [];
    const unreadable: number[] = [];
    for (const pr of task.act.prIds ?? []) {
      const head = await headOf(pr);
      if (!head) { unreadable.push(pr); continue; }
      if (task.door === 're-pregate') {
        const { submit } = await import('../../kit/gate-desk/index.js');
        const { liveDeskStore, loadJobKinds } = await import('../../kit/gate-desk/live.js');
        // A refused receipt requires one fresh check per prescription, even if an older same-head job passed.
        const result = submit(liveDeskStore(root), loadJobKinds(undefined, root), { kind: 'pregate-light', by: 'train-manager', params: { pr: String(pr), head, regate: task.id } }, +now);
        if (result.job.status !== 'queued' && result.job.status !== 'running') throw Error('Pregate request not active: ' + result.job.status);
        ids.push(result.job.key);
      }
      else {
        const io = liveReviewIo(root);
        if (!io) throw Error('Review intake unavailable');
        const r = requestReview(io, { pr, head, actor: 'TRAIN-MANAGER', via: task.door === 'judge-request' ? 'judge' : 'land-train', reason: task.reason }, now);
        if (!r.ok) throw Error('Review intake refused');
        ids.push(String(r.id));
      }
    }
    if (unreadable.length) throw Error('Unmeasured PR heads: ' + unreadable.join(', '));
    if (!ids.length) throw Error('No PR identity for request');
    return ids.join(',');
  } };
}

export async function managerLedgerTick(root: string, now: Date, doors?: ManagerDoors) {
  if (!existsSync(join(root, 'land-graph', 'ledger.jsonl'))) throw Error('Landing ledger unmeasured');
  const { parseTrainSituations } = await import('./adapt.js');
  const t = parseTrainSituations(readFileSync(join(policiesDir(), '../land/train-situations.yaml'), 'utf8')).refusals!;
  const rows = ['ledger.jsonl', 'train.jsonl'].flatMap(name => {
    const file = join(root, 'land-graph', name);
    return existsSync(file) ? readTailRows(file, managerTailBytes(root)) : [];
  });
  const s = superviseRefusals({ rows, history: [], t, nowMs: +now, accountable: 'TRAIN-MANAGER', upOf: id => managerPolicy(root).up(id) ?? null });
  await managerAct(root, s.remedies, s.now.top, now, doors);
  await reassessExpiredHolds(root, rows, now, doors ?? liveManagerDoors(root, now));
  return { decisions: s.remedies, counts: s.now.top, waits: s.now.waits };
}

/** Only the latest standing, finite hold can be reassessed. The lock and stable identity make retries safe. */
async function reassessExpiredHolds(root: string, rows: readonly Record<string, unknown>[], now: Date, doors: ManagerDoors) {
  const file = join(root, 'land-graph', 'manager-prescriptions.jsonl');
  const release = tryAdvisoryFileLock(join(root, 'land-graph', 'manager-act.json.lock'));
  if (!release) return;
  try {
    const standing = new Map<number, Record<string, unknown>>();
    for (const row of rows) {
      if (row.event === 'train.take' && Array.isArray(row.prs)) for (const pr of row.prs) if (typeof pr === 'number') standing.delete(pr);
      if (row.event === 'train.serve-done' && Array.isArray(row.landed)) for (const pr of row.landed) if (typeof pr === 'number') standing.delete(pr);
      if (typeof row.pr !== 'number') continue;
      if (row.event === 'train.unpark' || row.event === 'train.unpark-drop' || row.event === 'train.queue-drop' || row.event === 'train.landed') standing.delete(row.pr);
      if (row.event === 'train.parked' || row.event === 'train.park-renew') standing.set(row.pr, row);
    }
    const rules = loadAuditPolicy().waits?.rules ?? [];
    const recorded = existsSync(file) ? readTailRows(file, managerTailBytes(root)) : [];
    for (const [pr, row] of standing) {
      const until = typeof row.until === 'string' ? Date.parse(row.until) : NaN;
      const rule = rules.find(r => r.id === row.reasonCode && r.owner === row.owner);
      if (!rule || !Number.isFinite(until) || until > +now || typeof row.head !== 'string' || !row.head || typeof row.why !== 'string' || waitOf(null, row.why, { rules: [rule], ended_by: [] }) !== rule) continue;
      const id = 'tm:hold:' + createHash('sha256').update(JSON.stringify([pr, row.head, row.reasonCode, row.owner, row.until])).digest('hex');
      if (recorded.some(r => r.id === id && r.event === 'prescription')) continue;
      const act: SuperviseAct = { act: 'repair', code: rule.id, category: 'hold', to: rule.owner, step: 0, count: 1, prs: 1, prIds: [pr], hosts: [], reason: row.why };
      const task: Task = { id, door: 'hold-owner', owner: rule.owner, reason: rule.id, count: 1, deadline: row.until as string, act };
      try {
        const requestId = await untilDeadline(doors.execute(task), managerPolicy(root).timeout);
        if (typeof requestId !== 'string' || !requestId) throw Error('Door returned no receipt');
        appendJsonl(file, { at: now.toISOString(), id, event: 'prescription', reason: rule.id, owner: rule.owner, door: task.door, pr, head: row.head, expiry: row.until, requestId });
      } catch (error) { appendJsonl(file, { at: now.toISOString(), event: 'door-error', reason: rule.id, owner: rule.owner, pr, error: String(error) }); }
    }
  } finally { release(); }
}
