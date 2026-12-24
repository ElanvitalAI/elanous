// SLOW-HOST-LEFT-OUT-OF-CHECKS · synthetic hosts and checks; the real value door, desk store, desk pass and shipped policy.
// S: on 12-24 from 14:00 to 18:17 msb1 ended 34 of its 65 landing checks by running out of time, all the other servers together 6 of 338.
// Q: does the value keep new checks off that host only, leave the running one and its other work alone, and end when the value is taken back?
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit, type Job } from '../../../kit/gate-desk/index.js';
import { jobKindsPath, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'SLOW-HOST-LEFT-OUT-OF-CHECKS', T0 = Date.parse('2026-12-24T09:30:00Z'), MAIN = 'c'.repeat(40);
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'A host named in the value starts no landing check; its running check and its other work go on', async run(ctx) {
  const root = join(ctx.universeRoot, 'state');
  try {
    const pass = (name: string) => {
      const kinds = loadJobKinds(jobKindsPath(), root), store = fileDeskStore(join(ctx.universeRoot, name), () => T0);
      const check = (pr: string, by: string) => submit(store, kinds, { by, kind: 'cheap-check', params: { pr, head: pr.padStart(40, 'a'), main: MAIN } }, T0).job;
      const running = check('1', 'land-train');
      store.write({ ...running, status: 'running', host: 'Sim-Slow', startedAt: new Date(T0).toISOString(), runner: { host: 'another-headquarters', pid: null } } as unknown as Job);
      for (const [pr, by] of [['2', 'land-train'], ['3', 'landed-red'], ['4', 'land-train']] as const) check(pr, by);
      submit(store, kinds, { by: 'sim', kind: 'pr-facts', params: { pr: '9', head: '9'.padStart(40, 'a'), old: 'false', policy: 'sim' } }, T0);
      const r = dispatchOnce(store, kinds, { nowMs: T0, runnerHost: 'sim-hq', alive: () => true, kill() {}, loadPerCore: () => 4, launch: () => process.pid, laneCap: () => 9,
        room: lane => (lane === 'cheap-check' ? [{ host: 'Sim-Slow', free: 9 }, { host: 'sim-fast', free: 2 }] : lane === 'test-run' ? [{ host: 'Sim-Slow', free: 9 }] : []),
        registryHosts: () => new Set(['Sim-Slow', 'sim-fast']) });
      const on = (host: string, kind: string) => r.launched.filter(j => j.host === host && store.read(j.key)!.kind === kind).length;
      return { slow: on('Sim-Slow', 'cheap-check'), fast: on('sim-fast', 'cheap-check'), facts: on('Sim-Slow', 'pr-facts'), running: store.read(running.key)!.status };
    };
    const put = async (value: string) => { const r = await setOpsValue({ key: 'job-kinds.yaml#desk.checks_leave_out', value, by: 'OP', why: 'synthetic slow host', untilMs: Date.now() + 3_600_000 }, { stateRoot: root, now: new Date() }); assert.ok(r.ok, JSON.stringify(r)); resetOpsValuesMemo(); };
    const shipped = pass('shipped');
    await put('sim-slow');
    const named = pass('named');
    await put('none');
    const back = pass('back');
    ctx.recorder.event('desk.checks-leave-out', { shipped, named, back });
    assert.equal(shipped.slow > 0, true, JSON.stringify(shipped));
    assert.deepEqual(named, { slow: 0, fast: 2, facts: 1, running: 'running' }); assert.deepEqual(back, shipped);
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e)); } finally { resetOpsValuesMemo(); }
} }];
