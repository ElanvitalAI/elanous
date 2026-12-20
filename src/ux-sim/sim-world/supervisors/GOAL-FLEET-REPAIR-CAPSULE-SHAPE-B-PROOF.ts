import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { repairAttemptOf } from '../../../land-graph/repair-attempt.js';
import { decideOwner, loadRepairOwnerPolicy, repairGoalRow } from '../../../land-graph/review-reject-owner.js';
import { defaultSeams } from '../../../self-implement/seams.js';
import { defaultRunCmd } from '../../../autopilot/build/integrity-gate.js';
import { loadFleetBatchPolicy, placeBatch } from '../../../worker/fleet-batch.js';
import { batchPreferHost, batchRemoteRoom } from '../../../worker/fleet-batch-remote.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { PRS } from '../land/GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF.js';
import type { SimWorldScenario } from '../types.js';
import { repairWorld } from './FLEET-BATCH-PR-REPAIR-NO-COMMIT.js';

export async function shapeScene(root: string, mutation = false) {
  const pr = PRS.b.number;
  const w = repairWorld(root, [pr]);
  const head = w.heads.get(pr)!;
  const first = await w.spawn(pr, 'detached-failed');
  const checkout = w.checkout(pr)!;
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
  const source = 'hand-source';
  const attempt = repairAttemptOf('source', JSON.stringify({ envelopes: [{ state: 'failed', summary: source + ': ' + first.reason }] }));
  const stranded = attempt.stranded!;
  const fix = w.branchHead(stranded.branch);
  const policy = loadRepairOwnerPolicy();
  const repair = { pr, head, info: { ...PRS.b, head }, failAt: null, reasons: ['core'] };
  const now = new Date('2026-12-19T00:00:00Z');
  const facts = resolveFacts({ ledger: null, policy: null, now, actors: [source, 'hand-free'].map(host => ({
    id: 'host:' + host, kind: 'host', host, state: 'active', declaredState: 'active', reason: null,
    meta: { roles: ['hand'], health: 'healthy', ncpu: 8, memAvailGb: 32, load1: host === source ? 100 : 0, factsAt: now.toISOString() },
  })) });
  const batch = loadFleetBatchPolicy();
  const place = (goals: ReturnType<typeof parseGoalsText>) => placeBatch({
    host: { hostname: 'control', cpus: 8, load1: 0, totalRamMb: 32768, freeRamMb: 32768 },
    hqHost: 'control', hqIdentity: 'hq', policy: batch, byHost: {},
    remoteRoom: batchRemoteRoom('control', batch, { facts, stateRoot: root, now, prAccess: true, prefer: batchPreferHost(goals) }),
  });
  const initial = place(parseGoalsText(JSON.stringify([repairGoalRow(repair, policy, attempt)])));
  const last = { batch: 'wait', at: now.toISOString(), host: null, kind: 'refused' as const, detail: initial.reason ?? '' };
  const decide = (ms: number) => decideOwner({ repair, cells: [], cellStatus: {}, liveHolder: null, rounds: 0, gateOpen: true,
    card: { s: 'launched', batch: last.batch }, request: { batch: last.batch, launched: true, last, lastStranded: attempt } }, policy, new Date(+now + ms));
  const elapsed = policy.relaunch.refusedAfterMin * 60_000;
  const retry = decide(elapsed);
  const goals = parseGoalsText(JSON.stringify([repairGoalRow(repair, policy, retry.stranded, { previous: mutation ? undefined : retry.attempt })]));
  const next = place(goals);
  let recovery = goals[0]!.recovery;
  let handed = false;
  let newest = false;
  if (!mutation && next.mode === 'placed') {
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
    missingScope: !missing.passed && missing.log === 'Missing repair gate scope',
    focused: gate.passed && JSON.stringify(args) === JSON.stringify(['test', './consumer-' + pr + '.test.ts', './pr-' + pr + '.test.ts']),
    bounded: cap > 0 && cap <= 10 * 60_000,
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
