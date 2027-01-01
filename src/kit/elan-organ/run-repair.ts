import { isPidAlive } from '../../process/pid-liveness.js';
import { openSharedWorkerStore } from '../../nexus/worker-registry/agent-worker.js';
import type { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import { registryProfile } from '../../worker/profile.js';
import { loadStallDoorPolicy } from '../../worker/stall-door.js';
import { hostname } from 'node:os';
import type { Case } from '../case-ledger/index.js';
import { actDoorHourCap } from './act-door-cap.js';
import { actsPath, loadActDoors, readActs, runActDoor } from './act-doors.js';
import { cancel, launchKey, submit, type DeskStore, type Job, type JobKinds } from '../gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../gate-desk/live.js';
import { readOpenPrSnapshotFile } from '../gh-governor/open-pr-snapshot.js';
import { security4Hits } from '../../judge-butler/done-when.js';
import { capsuleRepoContext } from '../../loop-agent/v3/scale-dispatch-capsules.js';
import type { ActionResult, BodyCtx, PlannedAction, Subject } from '../../loop-agent/runtime.js';
import type { RedGate, RunDoctorDeps, Diagnosis } from '../../loop-agent/bodies/run-doctor.js';
import type { Report } from '../failure-inbox/index.js';
import type { FleetFailure } from '../fleet-conductor/doctor-triage.js';
import { UNNAMED } from '../fleet-conductor/failure-causes.js';
import type { HandStall } from '../hand-stall/index.js';
import type { LoopFault } from '../../loop-agent/bodies/loop-exceptions.js';

const organ = 'run-doctor';
export const doctorDoors = new Set(['run-retry-other-host', 'run-relaunch', 'run-cancel-stale', 'run-reassign', 'run-escalate']);
export interface DoctorDesk {
  store: DeskStore;
  kinds: JobKinds;
  authority?: string;
  workers?(): WorkerRegistryStore | null;
  prs: readonly { number: number; headRefOid: string; files: readonly { path: string }[] }[];
}
export function doctorDesk(root: string): DoctorDesk {
  const slug = capsuleRepoContext().env?.GH_REPO ?? null;
  return { workers: openSharedWorkerStore, store: liveDeskStore(root), kinds: loadJobKinds(), prs: readOpenPrSnapshotFile(root, { slug })?.prs ?? [] };
}

interface Repair extends PlannedAction {
  item: string;
  signature: string;
  at: number;
  waiting?: () => boolean;
  perform(): boolean;
}

// The desk owns process trees. A collector's pid disappearing says nothing about a detached body.
function expired(j: Job, kinds: JobKinds, now: number) {
  const timeout = kinds.kinds.get(j.kind)?.timeoutMin ?? j.timeoutMin;
  return j.status === 'running' && !j.remoteRun && !!timeout && timeout > 0 &&
    now - Math.max(Date.parse(j.startedAt ?? j.updatedAt), Date.parse(j.updatedAt)) > timeout * kinds.desk.overrunMultiplier * 60_000;
}

// Only ESRCH on the runner's own host proves exit. Keep the slot on launch, permission errors or unknown ownership.
function runnerGone({ runner }: Job): boolean {
  if (!runner?.pid || runner.pid < 1 || runner.host !== hostname()) return false;
  try { process.kill(runner.pid, 0); return false; }
  catch (err) { return (err as NodeJS.ErrnoException).code === 'ESRCH'; }
}

const terminal = new Set(['done', 'failed', 'cancelled', 'exited']);


type Worker = ReturnType<WorkerRegistryStore['listWorkers']>[number];
function silentMission(db: WorkerRegistryStore, rows: Worker[], mission: Worker, cutoff: number): number | { descendant: string } | null {
  if (mission.actualState !== 'working' && mission.actualState !== 'stalled') return null;
  const beat = db.lastActivity(mission.id, mission.createdAt);
  if (!beat) return null;
  const at = Math.max(Date.parse(beat), Date.parse(mission.updatedAt));
  if (!(at < cutoff)) return null;
  // Follow registry ancestry through exited intermediates, including double forks.
  let protectedByActivity = false;
  const family = new Set([mission.id]);
  for (const id of family) for (const child of rows) {
    if (child.parent !== id || family.has(child.id)) continue;
    family.add(child.id);
    if (terminal.has(child.actualState)) continue;
    const pid = JSON.parse(child.capabilitiesJson ?? '{}')?.pid;
    if (!Number.isSafeInteger(pid) || pid <= 0) return { descendant: child.id };
    if ((child.host && child.host !== 'local' && child.host !== hostname()) || isPidAlive(pid)) protectedByActivity = true;
    const latest = db.lastActivity(child.id, child.createdAt) ?? child.updatedAt;
    if (!(Math.max(Date.parse(latest), Date.parse(child.updatedAt)) < cutoff)) protectedByActivity = true;
  }
  return protectedByActivity ? null : at;
}

export function repairQueue(root: string, deps: RunDoctorDeps) {
  const pending = new Map<string, Repair>();
  const used = new Map<string, number>();
  let doors = new Map<string, ReturnType<typeof loadActDoors>[number]>();
  function select(ctx: BodyCtx, subjects: readonly Subject[], rules: PlannedAction[], reds: ReadonlyMap<string, RedGate> | undefined,
    diagnose: (g: RedGate) => Diagnosis, loops: ReadonlyMap<string, LoopFault>, stalls: ReadonlyMap<string, HandStall>, maxAge: number,
    cases: readonly Case[], relaunch: (target: string) => boolean, fleet: readonly FleetFailure[] = [], waysMax = 0) {
    pending.clear();
    if (!deps.desk) return rules;
    const { store, kinds, prs, authority, workers } = deps.desk();
    const now = ctx.now.getTime();
    const history = readActs(actsPath(root, organ)).filter(r => r.ok);
    used.clear();
    for (const r of history) if (now - Date.parse(r.at) <= 3_600_000) used.set(r.door, (used.get(r.door) ?? 0) + 1);
    const done = new Map(history.map(r => [JSON.stringify([r.door, r.item, r.version]), Date.parse(r.at)]));
    const add = (action: string, item: string, signature: string, at: number, perform: () => boolean, target = item, waiting?: () => boolean) => {
      if (!Number.isFinite(at) || done.has(JSON.stringify([action, item, signature]))) return;
      pending.set(target, { action, item, signature, at, target, why: signature, perform, waiting });
    };
    const marks = ctx.state.marks ??= {};
    delete marks['doctor:told'];
    // A cause that needs a repair becomes one record in the failure inbox, whose sweep opens one goal for it. It was a mail: of 119 in one
    // day none was answered (12-23).
    const repair = (item: string, signature: string, at: number, line: string, report: Report, target = item) =>
      add('run-escalate', item, signature, at, () => { if (!deps.openRepair) return false; deps.openRepair(line, { ...report, evidence: [`${item} · ${signature}`, report.evidence].filter(Boolean).join(' · ') }, ctx.now); return true; }, target);
    // Not the pull request's fault: the server's, and HEAL reads server faults from the same inbox.
    const hostFault = (item: string, signature: string, g: RedGate) =>
      repair(item, signature, g.at, `gate host fault: ${signature}`, { kind: 'host', ref: g.host || 'gate', signature });
    for (const f of [...fleet].sort((a, b) => a.at - b.at)) {
      const item = `goal:${f.goal}`;
      // An autopsy question without a name still deserves an explicit answer.
      if (f.unknown) {
        add('run-relaunch', item, `unknown @${f.batch}`, f.at, () => { if (!deps.sendGoal) return false; deps.sendGoal(f, ctx.now); return true; });
        continue;
      }
      if (f.notTaken) {
        repair(item, `${f.cause} @${f.batch}`, f.at, `A finished body waits at HQ: its answer is not taken (${f.goal})`, { kind: 'loop', ref: `fleet-cause:${f.cause}`, signature: f.cause,
          done: `HQ takes the answer of ${f.goal} or ends the goal with its reason. What HQ said: ${f.reason.slice(0, 300)}. A regression scene shows it.` });
        continue;
      }
      const fleetEvidence = `goal=${f.goal} batch=${f.batch} host=${f.host} cause=${f.cause} reason=${f.reason}`;
      const escalateUnnamed = (line: string) => {
        const signature = `unnamed @${f.batch} on ${f.host}`;
        repair(item, signature, f.at, line, {
          kind: 'loop', ref: `fleet-failure:${f.goal}:${f.batch}:${f.host}`, signature, evidence: fleetEvidence,
          done: `Investigate the unnamed outcome for ${f.goal} on ${f.host}; original reason: ${f.reason.slice(0, 300)}. A regression scene shows it.`,
        });
      };
      // A start-limit hold still needs an actionable owner when the body named no cause. It is not proof of repetition.
      if (f.startLimit && f.cause === UNNAMED) {
        escalateUnnamed(`Fleet goal ${f.goal} reached its start limit with an unnamed outcome; investigate the original failure`);
        continue;
      }
      // No way = a person decides. A split and a missing earlier cell are the conductor's own moves.
      if (!f.way || f.way === 'split' || f.way === 'prerequisite') continue;
      // The same try a third time ends the same way, whoever gave the first two.
      if (f.way !== 'done' && ((f.way === 'again' && f.times > 1) || f.before.some(b => b.cause === f.cause) || f.before.length >= waysMax)) {
        if (f.cause === UNNAMED) {
          escalateUnnamed(`Fleet goal ${f.goal} failed without a named cause; investigate the original failure`);
          continue;
        }
        repair(item, `${f.cause} again`, f.at, `Fleet goals end twice with the same cause: ${f.cause}`, { kind: 'loop', ref: `fleet-cause:${f.cause}`, signature: f.cause,
          evidence: `batch:${f.batch}${f.reason?.trim() ? ` · outcome reason: ${f.reason.trim()}` : ''}`,
          done: `Investigate the repeated «${f.cause}» outcome and address any confirmed fault. Suggested action: ${f.action}. A regression scene shows it.` });
        continue;
      }
      add(f.way === 'done' ? 'run-cancel-stale' : 'run-relaunch', item, `${f.cause} → ${f.way} @${f.batch}`, f.at, () => { if (!deps.sendGoal || (f.way === 'done' && !deps.claimDone?.(f))) return false; deps.sendGoal(f, ctx.now); return true; });
    }
    // A stop request can remain pending beyond the reporting window. Only a terminal generation closes it.
    const open: Record<string, number> = JSON.parse(marks['doctor:open'] ?? '{}');
    for (const job of store.list()) {
      if (!expired(job, kinds, now) || !runnerGone(job)) continue;
      add('run-cancel-stale', job.key, `expired:${job.attempt}`, Date.parse(job.updatedAt), () =>
        cancel(store, job.key, now, undefined, { by: ctx.card.address, why: 'Expired job lease' },
          cur => cur.attempt === job.attempt && expired(cur, kinds, now) && runnerGone(cur))?.cancellation?.by === ctx.card.address);
    }
    const observations: { item: string; descendant: string; reason: string }[] = [];
    const registry = workers?.();
    try {
      const policy = registry && loadStallDoorPolicy();
      if (registry && policy && workers) {
        const cutoff = now - policy.reapAfterMin * 60_000;
        const active = registry.listWorkers();
        for (const row of active) {
          if (registryProfile(row, null, now).body !== 'mission' || !policy.reapKinds.includes(row.kind)) continue;
          const item = `mission:${row.id}:${row.generation}`;
          if (terminal.has(row.actualState)) { delete open[item]; continue; }
          const at = silentMission(registry, active, row, cutoff);
          if (at === null) continue;
          if (typeof at !== 'number') {
            observations.push({ item, ...at, reason: 'descendant-pid-unknown' });
            continue;
          }
          open[item] ??= at;
          add('run-cancel-stale', item, `heartbeat:${at}`, at, () => {
            const db = workers();
            if (!db) return false;
            try {
              return !!db.enqueueRemoteStop(row.id, ctx.card.address, 'Mission heartbeat expired', cur =>
                cur.generation === row.generation && cur.owner === row.owner && silentMission(db, db.listWorkers(), cur, cutoff) === at);
            } finally { db.close(); }
          });
        }
      }
    } finally { registry?.close(); }
    marks['doctor:open'] = JSON.stringify(open);
    marks['doctor:observations'] = JSON.stringify(observations);
    const retries = new Set(deps.retries().map(r => r.key));
    const scheduled = new Set<string>();
    const observed = new Map(subjects.map(s => [s.id, s]));
    const handled = new Set<string>();
    for (const [target, g] of [...(reds ?? [])].sort((a, b) => a[1].at - b[1].at)) {
      if (!observed.has(target) || now - g.at > maxAge) continue;
      const d = diagnose(g);
      // A closed PR needs no repair and no owner card. An empty snapshot proves nothing, so it closes nothing.
      if (g.pr && prs.length && !prs.some(p => p.number === g.pr)) continue;
      const item = `${g.pr ?? 'x'}-${g.head.slice(0, 12)}`;
      const signature = d.cls.split('@')[0]!;
      if (d.kind === 'unknown') {
        // A red of a head the pull request has left needs nothing.
        const head = prs.find(p => p.number === g.pr && g.head.length >= 12 && p.headRefOid.startsWith(g.head))?.headRefOid;
        if (head) repair(item, signature, g.at, `The gate of #${g.pr} is red: ${signature}`, { kind: 'pr', ref: `#${g.pr}`, head, cls: 'pregate-red' });
        continue;
      }
      if (d.kind !== 'infra') continue;
      const key = JSON.stringify(['run-retry-other-host', item, signature]);
      const prior = done.get(key);
      // Only a RED newer than a successful retry proves recurrence.
      if (prior !== undefined && g.at > prior) {
        for (const [id, plan] of pending) if (plan.item === item) pending.delete(id);
        hostFault(item, signature, g);
        continue;
      }
      if (prior !== undefined || retries.has(item) || scheduled.has(item)) continue;
      scheduled.add(item);
      const pr = prs.find(p => p.number === g.pr && g.head.length >= 12 && p.headRefOid.startsWith(g.head));
      if (!pr?.files.length || security4Hits(pr.files.map(f => f.path)).length) {
        hostFault(item, signature, g); continue;
      }
      const previous = store.read(launchKey(kinds.kinds.get('pregate-light')!, { pr: String(pr.number), head: pr.headRefOid }));
      if (!g.host || g.mode !== 'light' || /windows|win32/iu.test([g.host, g.failure, previous?.params.platform].join(' '))) {
        hostFault(item, signature, g); continue;
      }
      add('run-retry-other-host', item, signature, g.at, () => {
        if (deps.retries().some(r => r.key === item)) return false;
        if (!deps.diagnoses().some(row => row.id === target)) {
          deps.writeDiagnosis({ id: target, at: ctx.now.toISOString(), subject: `#${pr.number} ${g.head.slice(0, 12)} @${g.host} ${g.stage}`, ...d });
        }
        const params = { ...previous?.params, pr: String(pr.number), head: pr.headRefOid, failed_host: g.host,
          avoid_hosts: g.host, exclude_hq: '1', infra_retry: `doctor-${item}` };
        const result = submit(store, kinds, { kind: 'pregate-light', by: previous?.by ?? ctx.card.address, params }, now,
          cur => cur.attempt !== previous?.attempt || cur.updatedAt !== previous?.updatedAt ? 'Job changed' : undefined);
        if (result.reused) return false;
        deps.recordRetry({ key: item, at: ctx.now.toISOString(), host: 'gate-desk' });
        return true;
      }, target, () => deps.inflight(g.head.slice(0, 12)));
    }
    for (const rule of rules) {
      const f = loops.get(rule.target);
      if (rule.action === 'retry-loop' && f) {
        const sig = f.error || f.tail || f.node;
        const c = cases.find(c => c.id === rule.target);
        // A registry failure is one attempt. After escalation each deputy note starts the next interval.
        const attempt = c?.state === 'escalated' ? ['deputy', c.history.length] : [f.at, f.runId, f.attempt];
        if (!sig) repair(rule.target, 'Unknown loop failure', f.at, `Loop ${f.graphId} fails without a reason`, { kind: 'loop', ref: f.graphId, signature: 'no-reason' });
        else add('run-relaunch', rule.target, JSON.stringify([sig, c?.detectedAt, ...attempt]), f.at, () => relaunch(rule.target));
      }
      const hand = stalls.get(rule.target);
      if (rule.action === 'escalate-stall' && hand && hand.kind !== 'approval') {
        handled.add(rule.target);
        add('run-reassign', rule.target, `${hand.kind}:${hand.sinceMs}`, hand.sinceMs, () => !!deps.handStall?.post &&
          deps.handStall.post(`run-reassign:${rule.target}:${hand.sinceMs}`, 'DSP', `[RUN-DOCTOR] run-reassign ${rule.target} — ${hand.kind}:${hand.sinceMs}`) !== false);
      }
    }
    doors = new Map(loadActDoors(organ, authority).map(d => [d.id, d]));
    const queue = [...pending.values()].sort((a, b) => a.at - b.at);
    marks['doctor:queue'] = JSON.stringify(queue.map(({ action, target, signature, at }) => ({ action, target, signature, at })));
    // Keep overflow in the checkpoint, without spending the tick re-reading a full ledger per capped plan.
    const room = new Map([...doors].map(([id, door]) => [id, actDoorHourCap(door) - (used.get(id) ?? 0)]));
    const admitted = queue.filter(p => {
      // An in-flight head remains visible in the checkpoint, but must not consume
      // a tick or door slot that another head can use. Recheck at execution too.
      if (p.waiting?.()) return false;
      const n = room.get(p.action) ?? 0;
      room.set(p.action, n - 1);
      return n > 0;
    });
    return [...admitted, ...rules.filter(r => r.action !== 'retry-other-host' && r.action !== 'retry-loop' && !handled.has(r.target) && !pending.has(r.target))];
  }
  function run(action: string, target: string, ctx: BodyCtx): ActionResult {
    const p = pending.get(target);
    const door = doors.get(action);
    if (!p || p.action !== action || !door) return { ok: false, deferred: true, line: 'No matching authorized repair' };
    if (p.waiting?.()) return { ok: false, deferred: true, line: 'Pregate still running for this head' };
    const result = runActDoor({ stateRoot: root, organ, door, now: ctx.now,
      items: [{ id: p.item, version: p.signature, why: p.why }], port: { run: p.perform } });
    const row = result.acted[0];
    if (!row) return { ok: false, deferred: true, line: 'Repair queued for the next available slot' };
    return { ok: row.ok, line: row.why, undo: row.undo, ref: row.item };
  }
  return { select, run };
}
