import { createSubagentFleetDriver, type SubagentRun } from '../../../worker/fleet-subagent.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet-policy.js';
import { createMakeL2bSubagentPort, MakeL3Required, type MakeL2bPorts } from '../../../worker/subagent-make-l2b.js';
import type { SimWorldScenario } from '../types.js';

type Case = 'cancel-promotion' | 'child-failure' | 'test-failure' | 'typecheck-failure' | 'success';

async function runCase(which: Case) {
  const events: { name: string; data: Readonly<Record<string, unknown>> }[] = [];
  const trace: string[] = [];
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const changes = { revision: 'sealed', files: ['sum.ts', 'sum.test.ts'], tests: ['sum.test.ts'] };
  const ports: MakeL2bPorts = {
    async prepare() { trace.push('prepare:overlay'); return { kind: 'overlay', cwd: '/fixture/upper', base: 'base' }; },
    spawn() { trace.push('edit'); return { id: 'child', done: which === 'cancel-promotion'
      ? Promise.reject(new MakeL3Required('service start'))
      : Promise.resolve(which === 'child-failure' ? { ok: false, text: 'edit failed' } : { ok: true, text: 'edited' }) }; },
    async seal() { trace.push('seal'); return changes; },
    async testSlot() { trace.push('slot'); return { release() { trace.push('release'); } }; },
    async check(kind, _workspace, selected) { trace.push(`${kind}:${selected.revision}`); return !(which === 'test-failure' && kind === 'changed-tests') && !(which === 'typecheck-failure' && kind === 'changed-typecheck'); },
    async commit(_workspace, selected) { trace.push(`commit:${selected.revision}`); return 'sha'; },
    async finish(_workspace, outcome) { trace.push(`finish:${outcome}`); },
    async promote() { trace.push('promote'); enter(); await gate; return { ok: true, text: 'promoted' }; },
    steer: () => '', abort: () => true,
    observe(name, data) { events.push({ name, data }); },
  };
  let run!: SubagentRun;
  const make = createMakeL2bSubagentPort(ports);
  const driver = createSubagentFleetDriver({ spawn() { throw new Error('wrong path'); }, steer: () => '', abort: () => false }, undefined, undefined,
    { ...make, spawn(input) { run = make.spawn(input); return run; } });
  const results: boolean[] = [];
  const policy = loadWorkerFleetPolicy();
  const ref = await driver.spawn({ goal: 'Fix synthetic sum and its test', owner: 'fixture', params: { isolationLevel: 'L2b' } }, policy.drivers.subagent!, e => { if (e.kind === 'result') results.push(e.ok); }, policy);
  if (which === 'cancel-promotion') { await entered; const stopped = driver.stop(ref.ref, 'stop'); release(); await stopped; }
  const result = await run.done;
  await Promise.resolve(); await Promise.resolve();
  return { result, results, events, trace };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49911', title: 'L2b failure and cancellation through fleet driver',
  async run() {
    const failures: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const cancel = await runCase('cancel-promotion');
    check('cancel-result', [false, false, 'finish:failed'], [cancel.result.ok, cancel.results.at(-1), cancel.trace.at(-1)]);
    const child = await runCase('child-failure');
    check('child-failure', [false, false, true, 'finish:failed'], [child.result.ok, child.results.at(-1), child.events.some(e => e.name === 'make.l2b.failed'), child.trace.at(-1)]);
    for (const [name, kind] of [['test-failure', 'changed-tests'], ['typecheck-failure', 'changed-typecheck']] as const) {
      const out = await runCase(name);
      check(name, [false, false, true, true, 'finish:failed'], [out.result.ok, out.results.at(-1), out.events.some(e => e.name === 'make.l2b.check-result' && e.data.kind === kind && e.data.ok === false), out.events.some(e => e.name === 'make.l2b.failed'), out.trace.at(-1)]);
    }
    const success = await runCase('success');
    check('ordinary', [true, true, ['prepare:overlay', 'edit', 'seal', 'slot', 'changed-tests:sealed', 'changed-typecheck:sealed', 'release', 'commit:sealed', 'finish:committed']], [success.result.ok, success.results.at(-1), success.trace]);
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
