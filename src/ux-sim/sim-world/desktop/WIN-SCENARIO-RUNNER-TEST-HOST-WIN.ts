import assert from 'node:assert/strict';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { replay } from './rtcu-real-machine-spike.js';
import type { SimWorldScenario } from '../types.js';

const hash = '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e';
const events = ['install', 'first-window', 'no-wsl', 'doctor', 'atelier'].map(id => JSON.stringify({
  id, result: 'pass', sha256: hash, ms: 31,
  ...(id === 'doctor' ? { rc: 0 } : {}),
  ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 29 } } : {}),
}));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-SCENARIO-RUNNER-TEST-HOST-WIN',
  title: 'Injected Windows host facts drive real scenario replay without the world ledger',
  async run(ctx) {
    // replay injects two host facts: an ineligible HQ host and an eligible test host.
    // It also asserts that the real runner selects host-a at its transport boundary.
    for (const pr of [601, 602]) {
      const args = replay(ctx.universeRoot, pr, events);
      const result = await runScenario(args);
      assert.equal(result.result, 'pass');
      assert.deepEqual(args.store.show(pr).map(row => row.result), ['pass']);
      ctx.recorder.event('desktop.injected-host', { pr, result: result.result });
    }
    const empty = replay(ctx.universeRoot, 603, events);
    await assert.rejects(runScenario({ ...empty, hosts: [] }), /no eligible Windows test host/);
    assert.deepEqual(empty.store.show(603), []);
    const broken = replay(ctx.universeRoot, 604, ['{']);
    const failed = await runScenario(broken);
    assert.equal(failed.result, 'fail');
    assert.deepEqual(broken.store.show(604).map(row => row.result), ['fail']);
    ctx.recorder.event('desktop.host-rejection', { empty: 'rejected', broken: failed.result });
    return { ok: true };
  },
}];
