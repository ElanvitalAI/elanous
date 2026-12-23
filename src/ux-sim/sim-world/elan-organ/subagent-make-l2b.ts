import { strictEqual, deepStrictEqual } from 'node:assert';
import { createSubagentFleetDriver, type SubagentRun } from '../../../worker/fleet-subagent.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet-policy.js';
import { createMakeL2bSubagentPort, MakeL3Required, type MakeL2bPorts } from '../../../worker/subagent-make-l2b.js';
import type { SimWorldScenario } from '../types.js';

// Port contract simulations, NOT a claim of a live CoW filesystem or elan-organ binding.
// CAPSULE-COW-OVERLAY-PATCH supplies that binding and its integration proof.
export const cases = ['verified', 'test-slot', 'promotion', 'test-red', 'typecheck-red', 'cancel-slot'] as const;
type Case = typeof cases[number];
export async function exerciseMakeL2b(which: Case, record: MakeL2bPorts['observe'] = () => {}) {
  const trace: string[] = [];
  let releaseSlot!: () => void;
  let enteredSlot!: () => void;
  const waiting = new Promise<void>(resolve => { enteredSlot = resolve; });
  const admitted = new Promise<void>(resolve => { releaseSlot = resolve; });
  const changes = { revision: 'fixture-upper', files: ['sum.ts', 'sum.test.ts'], tests: ['sum.test.ts'] };
  const ports: MakeL2bPorts = {
    async prepare() { trace.push('prepare'); return { kind: 'overlay', cwd: '/fixture/upper', base: 'fixture-base' }; },
    spawn(_input, workspace) {
      strictEqual(workspace.cwd, '/fixture/upper');
      trace.push('edit');
      return { id: 'fixture-agent', done: which === 'promotion'
        ? Promise.reject(new MakeL3Required('service start')) : Promise.resolve({ ok: true, text: 'Edited sum and its test' }) };
    },
    async seal() { trace.push('seal'); return changes; },
    async testSlot(_workspace, signal) {
      enteredSlot();
      if (which === 'test-slot' || which === 'cancel-slot') {
        await Promise.race([admitted, new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        })]);
      }
      trace.push('slot');
      return { release() { trace.push('release'); } };
    },
    async check(kind, _workspace, selected) {
      strictEqual(selected, changes);
      trace.push(kind);
      return !(which === 'test-red' && kind === 'changed-tests') && !(which === 'typecheck-red' && kind === 'changed-typecheck');
    },
    async commit(_workspace, selected) { strictEqual(selected, changes); trace.push('commit'); return 'fixture-commit'; },
    async finish(_workspace, outcome) { trace.push(`finish:${outcome}`); },
    async promote() { trace.push('promote'); return { ok: true, text: 'Same task handed to L3' }; },
    steer: () => 'delivered', abort: () => true,
    observe(event, data) { record(event, data); },
  };
  const make = createMakeL2bSubagentPort(ports);
  let launched!: SubagentRun;
  const driver = createSubagentFleetDriver({
    spawn() { throw new Error('L2b must not fall through to an unscoped subagent'); },
    steer: () => '', abort: () => false,
  }, undefined, undefined, { ...make, spawn(input) { launched = make.spawn(input); return launched; } });
  const policy = loadWorkerFleetPolicy();
  const results: boolean[] = [];
  const ref = await driver.spawn({ goal: 'Fix synthetic sum and run its test', owner: 'fixture', params: { isolationLevel: 'L2b' } },
    policy.drivers.subagent!, event => { if (event.kind === 'result') results.push(event.ok); }, policy);
  if (which === 'test-slot' || which === 'cancel-slot') {
    await waiting;
    strictEqual(trace.includes('changed-tests'), false);
    strictEqual(trace.includes('commit'), false);
    record('fixture.test-capacity-exhausted', { checksStarted: false });
    if (which === 'cancel-slot') await driver.stop(ref.ref, 'fixture cancellation');
    else releaseSlot();
  }
  const result = await launched.done;
  // Let the fleet driver's completion observer consume the result.
  await Promise.resolve();
  await Promise.resolve();
  const ok = !['test-red', 'typecheck-red', 'cancel-slot'].includes(which);
  strictEqual(result.ok, ok);
  strictEqual(results.at(-1), ok);
  if (which === 'promotion') {
    deepStrictEqual(trace, ['prepare', 'edit', 'promote', 'finish:promoted']);
  } else if (ok) {
    deepStrictEqual(trace, ['prepare', 'edit', 'seal', 'slot', 'changed-tests', 'changed-typecheck', 'release', 'commit', 'finish:committed']);
  } else {
    strictEqual(trace.includes('commit'), false);
    strictEqual(trace.at(-1), 'finish:failed');
    if (which !== 'cancel-slot') strictEqual(trace.includes('release'), true);
  }
  return trace;
}

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(which => ({
  id: `SUBAGENT-MAKE-L2B-PORT-${which.toUpperCase()}`,
  title: `L2b lifecycle port: ${which}`,
  async run(ctx) {
    try { await exerciseMakeL2b(which, (event, data) => ctx.recorder.event(event, data)); return { ok: true }; }
    catch (error) { return { ok: false, diff: String(error) }; }
  },
}));
