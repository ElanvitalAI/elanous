import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { repairAttemptOf } from '../../../land-graph/repair-attempt.js';
import { decideOwner, loadRepairOwnerPolicy, repairGoalRow } from '../../../land-graph/review-reject-owner.js';
import { defaultSeams } from '../../../self-implement/seams.js';
import { defaultRunCmd } from '../../../autopilot/build/integrity-gate.js';
import { loadFleetBatchPolicy, placeBatch, runFleetBatch } from '../../../worker/fleet-batch.js';
import { batchPreferHost, batchRemoteRoom } from '../../../worker/fleet-batch-remote.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { PRS } from '../land/GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF.js';
import type { SimWorldScenario } from '../types.js';
import { repairWorld } from './FLEET-BATCH-PR-REPAIR-NO-COMMIT.js';

export async function shapeScene(root: string, mutation = false) {
  const pr = PRS.b.number;
  const w = repairWorld(root, [pr]);
  const head = w.heads.get(pr)!;
  const source = 'hand-source';
  const batch = loadFleetBatchPolicy();
  const control = { hostname: 'control', cpus: 8, load1: 0, totalRamMb: 32768, freeRamMb: 32768 };
  const local = async () => { throw new Error('Unexpected local execution'); };
  const first = await runFleetBatch({
    goals: [{ id: 'repair', goal: 'Repair the PR', pr }], kind: 'child-harness',
    host: control, hqHost: control.hostname, hqIdentity: 'hq', policy: batch,
    byHost: { unavailable: { idle: 4, working: 0 }, [source]: { idle: 2, working: 0 } },
    fleet: { spawn: local, collect: local, stop: local }, spotHost: () => false,
    remote: {
      leaseMs: 1, async ready(host) { return host === source; },
      async run(host, goal) {
        const result = await w.spawn(goal.pr!, 'detached-failed');
        return { state: 'finished', envelope: { id: goal.id!, goal: goal.goal, lane: 'repair',
          workerId: host, state: 'failed', summary: result.reason, left: [] } };
      },
    },
  });
  const checkout = w.checkout(pr)!;
  const marker = join(w.gateEnv().TMPDIR!, 'repair-gate.json');
  const scope = JSON.parse(readFileSync(marker, 'utf8'));
  writeFileSync(marker, JSON.stringify({ ...scope, capMs: scope.capMs * 2 }));
  let args: string[] = [];
  let cap = 0;
  const gate = await defaultSeams({ repairGateEnv: w.gateEnv(), repairRunCmd: (cmd, argv, cwd, ms) => {
    args = argv;
    cap = ms;
    return defaultRunCmd(cmd, argv, cwd, ms);
  } }).gate(checkout);
  const env = w.gateEnv();
  rmSync(join(env.TMPDIR!, 'repair-gate.json'));
  const missing = await defaultSeams({ repairGateEnv: env, repoRoot: checkout }).gate(checkout);
  const attempt = repairAttemptOf('source', JSON.stringify(first));
  if (!attempt.stranded) throw new Error(JSON.stringify(first.envelopes));
  const stranded = attempt.stranded;
  const fix = w.branchHead(stranded.branch);
  const policy = loadRepairOwnerPolicy();
  const repair = { pr, head, info: { ...PRS.b, head }, failAt: null, reasons: ['core'] };
  const now = new Date('2026-12-19T00:00:00Z');
  const facts = resolveFacts({ ledger: null, policy: null, now, actors: [source, 'hand-free'].map(host => ({
    id: 'host:' + host, kind: 'host', host, state: 'active', declaredState: 'active', reason: null,
    meta: { roles: ['hand'], health: 'healthy', ncpu: 8, memAvailGb: 32, load1: host === source ? 100 : 0, factsAt: now.toISOString() },
  })) });
  const place = (goals: ReturnType<typeof parseGoalsText>) => placeBatch({
    host: control,
    hqHost: 'control', hqIdentity: 'hq', policy: batch, byHost: {},
    remoteRoom: batchRemoteRoom('control', batch, { facts, stateRoot: root, now, prAccess: true, prefer: batchPreferHost(goals) }),
  });
  const initial = place(parseGoalsText(JSON.stringify([repairGoalRow(repair, policy, attempt)])));
  const last = { batch: 'wait', at: now.toISOString(), host: null, kind: 'refused' as const, detail: initial.reason ?? '' };
  const decide = (ms: number, latest: typeof attempt = last) => decideOwner({ repair, cells: [], cellStatus: {}, liveHolder: null, rounds: 0, gateOpen: true,
    card: { s: 'launched', batch: last.batch }, request: { batch: last.batch, launched: true, last: latest, lastStranded: attempt } }, policy, new Date(+now + ms));
  const elapsed = policy.relaunch.refusedAfterMin * 60_000;
  const retry = decide(elapsed);
  const goals = parseGoalsText(JSON.stringify([repairGoalRow(repair, policy, retry.stranded, { previous: mutation ? undefined : retry.attempt })]));
  const next = place(goals);
  const after = (state: string, summary: string, refusal?: string) => {
    const latest = repairAttemptOf('retry', JSON.stringify({ envelopes: [{ state, summary, refusal }] }));
    const decision = decide(latest.kind === 'lease-lost' ? policy.leaseLost.relaunchAfterMin * 60_000 : elapsed, { ...latest, at: now.toISOString() });
    if (decision.kind !== 'assign') throw new Error(decision.why);
    return parseGoalsText(JSON.stringify([repairGoalRow(repair, policy, decision.stranded, {
      previous: decision.attempt, avoidHosts: decision.avoidHosts, timeoutStep: decision.timeoutStep,
    })]));
  };
  const slots = after('refused', source + ': slot-timeout', 'slot-timeout');
  const timed = after('timeout', 'wallclock-cap before remote launch');
  const lost = after('failed', source + ' lease expired: disconnected · redispatch exhausted');
  let recovery = timed[0]!.recovery;
  let handed = false;
  let newest = false;
  if (recovery && next.mode === 'placed') {
    const blocked = await w.spawn(pr, 'push-refused', recovery);
    const again = repairAttemptOf('retry', JSON.stringify({ envelopes: [{ state: blocked.state, summary: next.host + ': ' + blocked.reason }] }));
    recovery = parseGoalsText(JSON.stringify([repairGoalRow(repair, policy, again)]))[0]!.recovery;
    handed = blocked.reason.includes('simulated refusal') && w.remoteHead(pr) === head
      && stranded.host === source && !!fix && stranded.commit === fix;
    newest = handed && recovery?.host === next.host && recovery.commit === w.refusedTip() && recovery.commit !== fix;
  }
  const end = mutation || newest ? await w.spawn(pr, 'repair', mutation ? undefined : recovery) : null;
  const remote = w.remoteHead(pr);
  return {
    handed, newest,
    actualWorker: first.plan.placement.mode === 'placed' && first.plan.placement.host !== source && stranded.host === source,
    slotReleased: place(slots).mode === 'placed' && slots[0]?.recovery?.commit === fix,
    interrupted: [timed, lost].every(rows => rows[0]?.recovery?.commit === fix && place(rows).mode === 'placed'),
    missingScope: !missing.passed && missing.log === 'Missing repair gate scope',
    focused: gate.passed && JSON.stringify(args) === JSON.stringify(['test', './consumer-' + pr + '.test.ts', './pr-' + pr + '.test.ts']),
    bounded: cap > 0 && cap <= scope.capMs && scope.capMs <= 10 * 60_000,
    waited: initial.mode === 'refused' && decide(elapsed - 1).kind === 'waiting',
    replaced: retry.kind === 'assign' && next.mode === 'placed' && next.host === 'hand-free',
    delivered: !!end && !!fix && fix.startsWith(stranded.commit) && w.parentOf(remote) === w.refusedTip() && w.parentOf(w.refusedTip()) === fix && end.state === 'done'
      && end.last.includes('tests=red') && end.last.includes('recovered partial repair'),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-REPAIR-CAPSULE-SHAPE-B-PROOF',
  title: 'Focus the repair gate and recover a stranded commit on a free host',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'shape-b-'));
    try {
      const observed = await shapeScene(root);
      ctx.recorder.event('repair.shape', observed);
      return Object.values(observed).every(Boolean) ? { ok: true } : { ok: false, reason: 'repair shape', diff: JSON.stringify(observed) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
