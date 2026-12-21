import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHandsModels, resolveModel, loadHandSpawnPolicy } from '../../../kit/hand-spawn/index.js';
import { convergeSnapshotPath, runHandConvergeTick } from '../../../kit/hand-spawn/converge-tick.js';
import { readRx, rxPath, loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { runCapacityCouncil } from '../../../kit/stage-capacity/council-node.js';
import { runFirstRun } from '../hands/hand-spawn-first-run-screen.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-HAND-CLI-VERSION-GATE-AND-SPAWN-KPI-PROOF',
  title: 'Serialize changed CLI builds until a successful prompt and escalate sustained missing hands',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'spawn-health');
    const policy = loadHandSpawnPolicy();
    const brain = Object.entries(policy.models).find(([, m]) => m.runtime === 'agy')![0];
    let prepared = 0;
    const spawn = (version: string, failInput = false) => runFirstRun(['›'], brain, undefined, undefined,
      { root, version, failInput, onPrep: () => { prepared++; } });
    const old = await spawn('1.0');
    const version = `2.${ctx.seed}`;
    const [failed, blocked] = await Promise.all([spawn(version, true), spawn(version)]);
    const empty = await spawn('');
    const retry = await spawn(version);
    const approved = await Promise.all([spawn(version), spawn(version)]);
    const outcomes = [old, failed, blocked, empty, retry, ...approved].map(x => x.result.outcome);
    ctx.recorder.event('spawn', { outcomes, prepared });
    if (outcomes.join() !== 'spawned,failed,refused,refused,spawned,spawned,spawned' || prepared !== 5 ||
        !blocked.result.line.includes('canary') || !retry.result.steps.some(s => s.endsWith(': canary')))
      return { ok: false, reason: 'canary admission', diff: JSON.stringify({ outcomes, prepared }) };

    const plan = resolveModel(brain, policy, loadHandsModels());
    const host = crypto.randomUUID();
    // A foreign PID can be absent locally or collide with this very process.
    const shared = join(root, 'shared');
    const module = join(import.meta.dir, '../../../kit/hand-spawn/spawn-health.ts');
    const child = Bun.spawn([process.execPath, '-e', `
      import { reserve } from ${JSON.stringify(module)};
      const claim = reserve(...JSON.parse(process.argv.at(-1)));
      console.log(claim.owner);
      await Bun.sleep(10000);
    `, JSON.stringify([shared, plan.runtime, version, { host, pid: ctx.seed === 1 ? 2147483647 : process.pid }])],
      { stdout: 'pipe', stderr: 'inherit' });
    const contender = () => runFirstRun(['›'], brain, undefined, undefined, { root: shared, version });
    try {
      const ready = await child.stdout.getReader().read();
      const owner = new TextDecoder().decode(ready.value);
      const other = await contender();
      if (!owner.startsWith(host + '/') || !other.result.line.includes('canary in progress'))
        return { ok: false, reason: 'foreign owner lost exclusion', diff: other.result.line };
    } finally { child.kill('SIGKILL'); await child.exited; }
    const successor = await contender();
    if (successor.result.outcome !== 'spawned' || !successor.result.steps.some(s => s.endsWith(': canary')))
      return { ok: false, reason: 'dead owner blocked handoff', diff: successor.result.line };

    const path = convergeSnapshotPath(root);
    // This runtime is canary-only. Observe the seat created by the successful
    // retry instead of asking automatic convergence to spawn an excluded model.
    const seat = retry.result.seat!;
    if (!seat) throw Error('Successful CLI retry did not produce a seat');
    const start = Date.parse('2026-12-20T00:00:00Z');
    const sample = async (min: number, mode: 'empty' | 'unknown' | 'repair' = 'empty') => {
      const opened = mode === 'repair';
      await runHandConvergeTick({
        stateRoot: root, healthRoot: root, now: () => start + min * 60_000,
        hosts: () => [{ host, roles: ['hand'], ncpu: 8, load1: 0, loadAt: new Date(start + min * 60_000).toISOString(),
          health: 'healthy', source: 'ledger', hq: false, paid: false, paidApproved: false, priority: 1, note: null }],
        desired: () => Number(mode === 'repair'), weights: () => ({ [brain]: 1 }), openCell: () => null,
        panes: async () => mode === 'unknown' ? null : opened ? [{ seat, host, working: false }] : [],
        federation: { read: () => JSON.stringify({ hosts: { [host]: {} }, seats: opened
          ? { [seat]: { runtime: plan.runtime, model: plan.modelId } } : {} }) },
        spawn: async () => { throw new Error('unexpected automatic spawn'); },
        stop: async () => { throw new Error('unexpected stop'); },
      });
      return JSON.parse(readFileSync(path, 'utf8')).brains[brain];
    };
    await sample(0);
    const early = await sample(29);
    const breach = await sample(30);
    const observed = new Date(start + 30 * 60_000).toISOString();
    const io = { now: () => start + 31 * 60_000, landTarget: () => 1,
      doctorBase: () => ({ idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null }) };
    const council = (operation: string) => runCapacityCouncil({ nodeInput: { operation }, input: { vars: { stateRoot: root } }, outputs: {} }, io);
    await council('gather');
    await council('act');
    const rx = readRx(rxPath(root, 'guardian', {}, loadElanLedgerPolicy())).find(r => r.id.startsWith(`tc:stage-capacity:zero-hands:${brain}@`));
    const unknown = await sample(32, 'unknown');
    const resumed = await sample(33);
    const restored = await sample(34, 'repair');
    const evidence = { early, breach, unknown, resumed, restored, rx };
    ctx.recorder.event('health', evidence);
    return early.violated === false && breach.violated && breach.successRate === 4 / 7 &&
      unknown.violated === null && resumed.violated === false && restored.live === 1 && restored.zeroSince === null &&
      rx?.kpi === 'brain_zero_hands' && rx.door.includes(brain) && rx.symptom.includes(observed) &&
      rx.symptom.includes(new Date(start).toISOString()) && rx.verify === `probe:file:loop-agents/guardian/hand-converge.json#brains.${brain}.live>=1`
      ? { ok: true } : { ok: false, reason: 'brain KPI to council', diff: JSON.stringify(evidence) };
  },
}];
