// Done-when: an operating conductor starts subagent batches in the pad's operating universe, and a batch that would have thought with
// the fake brain is «not measured» — no attempt, no host hold, no yield row, one alert, and the goal goes to a child harness.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { executionYield } from '../../../kit/fleet-conductor/execution-yield.js';
import { capsuleLaunchEnv, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { bodyUniverse, fleetBatchCommand, fleetBatchScript } from '../../../kit/fleet-conductor/remote-fleet-batch.js';
import { FAKE_BRAIN_REFUSAL, fakeBrainBatch, requireLiveCapsuleBrain } from '../../../worker/fleet-capsule-brain.js';
import { loadRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import type { UniverseCapture } from '../../../worker/remote-universe.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-REAL-BRAIN',
  title: 'A dispatched subagent thinks with a real brain or is not measured',
  async run(ctx) {
    const home = ctx.universeRoot, real = join(home, 'hq-state'), prod = join(home, 'prod'), other = join(home, 'other');
    mkdirSync(real, { recursive: true }); mkdirSync(other); symlinkSync(real, prod);
    const own: UniverseCapture = { patch: null, stamp: { kind: 'test', headSha: 'a'.repeat(40), baseSha: 'a'.repeat(40), patchHash: null, patchBytes: 0, configDirId: 'x', stateRootName: 'rtu-test-x' } };
    const command = (kind: 'subagent' | 'child-harness', root: string, universe = own) =>
      fleetBatchCommand({ kind, workDir: '/w', runId: 'r', universe: bodyUniverse(universe, root, prod) })[0];
    const commands = [command('subagent', real), command('child-harness', real), command('subagent', other),
      command('subagent', real, { ...own, stamp: { ...own.stamp, kind: 'sim' } }), command('subagent', real, { ...own, patch: Buffer.from('diff') })];
    const refuses = [fakeBrainBatch('subagent', { ELANOUS_REMOTE_UNIVERSE: 'test', ELANOUS_LLM_MODE: 'fake' }),
      fakeBrainBatch('child-harness', { ELANOUS_REMOTE_UNIVERSE: 'test', ELANOUS_LLM_MODE: 'fake' }), fakeBrainBatch('subagent', {})];

    const dir = join(home, 'state', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-22T03:00:00Z'), at = '2026-12-22T02:59:00.000Z';
    const goal = (id: string, batch: string) => ({ id, title: id, version: 'test', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '',
      status: 'placed', attempts: 1, at, triedHosts: [], goal: id, batch, isolationLevel: 'L2b' });
    const batch = (id: string, goals: string[]) => ({ id, host: `pad-${id}`, goals, at, state: 'placed', account: null, executionPath: 'subagent', hostClass: 'local', explored: [],
      goalKinds: Object.fromEntries(goals.map(g => [g, 'implement'])), scheduler: Object.fromEntries(goals.map(g => [g, { level: 'L2b', tags: ['verb:make'], memoryMb: 1 }])) });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { one: goal('one', 'a'), two: goal('two', 'a'), three: goal('three', 'b') },
      batches: { a: batch('a', ['one', 'two']), b: batch('b', ['three']) } }));
    const mails: string[] = [];
    const ports = { mail: (key: string) => { mails.push(key); return true; },
      readBatch: (_host: string, id: string) => JSON.stringify({ plan: { slots: { slots: 0 } }, envelopes: (id === 'a' ? ['one', 'two'] : ['three']).map(g => ({ id: g, state: 'refused', summary: FAKE_BRAIN_REFUSAL })) }),
    } satisfies Partial<ConductorPorts>;
    nodeHarvest({ dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports: ports as unknown as ConductorPorts });
    const after = readLedger({ dir });
    const goals = Object.values(after.goals).map(g => `${g.status}/${g.attempts}/${g.isolationLevel}/${g.infraRequeues ?? 0}`);
    const measured = executionYield(Object.values(after.batches), at).local.implement?.subagent.goals ?? 0;
    const got = { commands, refuses, goals, measured, holds: Object.keys(after.hostHolds ?? {}).length, alertKeys: [...new Set(mails)] };
    const want = { commands: ['eln', 'eln', 'bun', 'bun', 'bun'], refuses: [true, false, false],
      goals: Array(3).fill('verified/1/L3/0'), measured: 0, holds: 0, alertKeys: ['fleet-environment:subagent:2026-12-22'] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'fake brain counted as work', diff: JSON.stringify({ got, want }) };
  },
}, {
  id: 'CHILD-HARNESS-REAL-BRAIN',
  title: 'A child harness batch an operating conductor starts boots with its real brain',
  async run(ctx) {
    const prod = join(ctx.universeRoot, 'prod'), other = join(ctx.universeRoot, 'other'); mkdirSync(prod, { recursive: true }); mkdirSync(other);
    const own: UniverseCapture = { patch: null, stamp: { kind: 'test', headSha: 'a'.repeat(40), baseSha: 'a'.repeat(40), patchHash: null, patchBytes: 0, configDirId: 'x', stateRootName: 'rtu-test-x' } };
    const env = capsuleLaunchEnv(loadFleetConductorPolicy(), { account: null, why: '', env: { ELANOUS_LLM_MODEL: 'hq:grok', ELANOUS_BRAIN_RELAY_URL: 'https://relay.invalid' } }, false);
    // What the pad's CLI does at boot with the launch env: the universe script pins the fake brain in a test universe, and a production dispatch refuses it.
    const boots = (root: string) => {
      const universe = bodyUniverse(own, root, prod);
      const script = fleetBatchScript({ kind: 'child-harness', workDir: '~/w', runId: 'r', universe }, loadRemoteUniversePolicy(), 'true', env);
      const test = script.includes('ELANOUS_REMOTE_UNIVERSE=test');
      try { requireLiveCapsuleBrain({ ...env, ...(test ? { ELANOUS_LLM_MODE: 'fake' } : {}) }); return { test, refused: false }; }
      catch { return { test, refused: true }; }
    };
    const got = { dispatch: env.ELANOUS_CAPSULE_PROD_DISPATCH, operating: boots(prod), elsewhere: boots(other) };
    return got.dispatch === '1' && !got.operating.test && !got.operating.refused && got.elsewhere.test && got.elsewhere.refused ? { ok: true }
      : { ok: false, reason: 'a child harness batch would not boot with a real brain', diff: JSON.stringify(got) };
  },
}];
