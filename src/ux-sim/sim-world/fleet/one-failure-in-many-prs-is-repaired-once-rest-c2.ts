import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadFleetConductorPolicy, nodePlace, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const AT = '2026-12-23T00:00:00.000Z';
const OLD = 'a'.repeat(40), NEW = 'b'.repeat(40);
const A = 'LAND-REPAIR-41', B = 'LAND-REPAIR-42';
const NONE = { pr: [], implement: 0, scenarios: 0, pregate: 0, rebase: 0 };

function scenario(root: string) {
  const dir = join(root, 'fleet', 'conductor');
  mkdirSync(dir, { recursive: true });
  const goal = (id: string, status: string) => ({ id, title: id, done: 'fixed', version: '0.4.33', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status, at: AT, progressAt: AT, attempts: NONE, triedHosts: [], files: ['test/shared.test.ts'], goal: `${id} — repair` });
  const ledger = join(dir, 'ledger.json');
  writeFileSync(ledger, JSON.stringify({ goals: { [A]: goal(A, 'placed'), [B]: goal(B, 'verified') }, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
  let head = OLD;
  const seat = join(root, 'seat');
  const headsDir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(headsDir, { recursive: true });
  const setHead = (next: string) => { head = next; writeFileSync(join(headsDir, 'open-heads.json'), JSON.stringify({ 42: { head } })); };
  setHead(OLD);
  for (const [sha, failure] of [[OLD, 'test/old.test.ts > old failure'], [NEW, 'test/new.test.ts > current failure']]) {
    const dir = join(pregateLaneDir('PREGATE-RED', seat), `42-${sha.slice(0, 12)}-fixture`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: 42, head: sha, failure, steps: [{ name: 'focused', exit: 1 }] }));
  }
  const redReceipt = liveGoalFactPorts(root, seat).redReceipt;
  const launches: string[] = [];
  const p = loadFleetConductorPolicy();
  const records = new Map([A, B].map((goalId, i) => [`F${i}`, { id: `F${i}`, line: 'test/shared.test.ts > identical failure', status: 'open', goalId }]));
  const ports = {
    mail: () => true, hosts: () => ['pad'], preemptible: () => false,
    batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
    accountPin: () => ({ account: null, why: 'sim' }), missionAvailable: () => ({ door: 'native', why: 'sim' }),
    prView: (_repo: string, pr: number) => ({ state: 'OPEN', isDraft: false, isCrossRepository: false, branch: `fleet/pr-${pr}`, head: pr === 42 ? head : OLD, title: 'Fleet repair', labels: [] }),
    hqLaneText: () => '',
    failureFacts: () => records,
    redReceipt,
    launch: (_host: string, _batch: string, out: readonly { id: string; goal: string }[]) => { launches.push(...out.map(g => g.goal)); return { ok: true, detail: 'sim' }; },
  } as unknown as ConductorPorts;
  const tick = (minutes: number) => nodePlace({ dir, runId: 'sim', now: new Date(Date.parse(AT) + minutes * 60_000), ports,
    policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, explorationShare: 0, subagentShare: 0 } } } as ConductorDeps);
  return { tick, launches, snapshot: () => JSON.parse(readFileSync(ledger, 'utf8')).goals[B], newHead: () => { setHead(NEW); }, finish: () => {
    const data = JSON.parse(readFileSync(ledger, 'utf8'));
    data.goals[A].status = 'done';
    writeFileSync(ledger, JSON.stringify(data));
  }, hours: p.placement.sameFailureWaitHours };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-FAILURE-IN-MANY-PRS-IS-REPAIRED-ONCE-REST-C2', title: 'Waiting repairs resume with their current head failure',
  async run(ctx) {
    const done = scenario(join(ctx.universeRoot, 'finished'));
    done.tick(0);
    const held = done.launches.length === 0;
    done.newHead(); done.finish(); done.tick(3);
    const afterDone = done.launches.length === 1 && done.launches[0].includes('test/new.test.ts > current failure');
    const expiry = scenario(join(ctx.universeRoot, 'expired'));
    expiry.tick(0); expiry.tick(expiry.hours * 60 - 1);
    const beforeExpiry = expiry.launches.length === 0;
    expiry.newHead(); expiry.tick(expiry.hours * 60 + 1);
    const afterExpiry = expiry.launches.length === 1 && expiry.launches[0].includes('test/new.test.ts > current failure');
    ctx.recorder.event('waiting-repairs', { held, afterDone, beforeExpiry, afterExpiry, done: done.snapshot(), doneLaunches: done.launches, expired: expiry.snapshot(), expiredLaunches: expiry.launches });
    if (!held || !afterDone || !beforeExpiry || !afterExpiry) return simWorldFailure('waiting repairs', `held=${held} afterDone=${afterDone} beforeExpiry=${beforeExpiry} afterExpiry=${afterExpiry}`);
    return { ok: true };
  },
}];
