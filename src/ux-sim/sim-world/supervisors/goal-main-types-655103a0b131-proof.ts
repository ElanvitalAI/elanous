// Result collection crosses a persisted string back into a guest session identifier.
import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { officePolicy, type OfficeDeps } from '../../../land-graph/win-office.js';
import { officeParallelsHost } from '../../../rtcu/office-parallels-host.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-655103A0B131-PROOF',
  title: 'Office result sessions are valid UUIDs',
  async run(ctx) {
    try {
      const calls: string[] = [];
      const deps: OfficeDeps = {
        root: ctx.universeRoot, base: 'base', baseSnapshot: 'ready', policy: officePolicy(),
        run(args) { calls.push(args.join(' ')); return { status: 0, stdout: 'aGVsbG8=' }; },
        lock: () => ({ unlock() {} }), freeGb: () => 0, async prepare() {}, register() {},
      };
      const host = officeParallelsHost('local', deps, { sh: () => ({ status: 0, stdout: '' }) });
      assert.ok(host.guests);
      const combine = host.guests.combine;
      assert.ok(combine);
      const result = await combine([
        { pc: 'vm-good', file: '20000000-0000-0000-0000-000000000001' },
        { pc: 'vm-bad', file: "bad' ; injected" },
      ]);
      assert.match(result, /Result files collected: 1 of 2/);
      assert.equal(readFileSync(join(ctx.universeRoot, 'results', 'vm-good.txt'), 'utf8'), 'hello');
      assert.equal(calls.length, 1);
      assert.ok(calls[0]?.includes('eln-prl-20000000-0000-0000-0000-000000000001'));
      const repeat = await combine([{ pc: 'vm-good', file: '20000000-0000-0000-0000-000000000001' }]);
      assert.match(repeat, /Result files collected: 1 of 1/);
      assert.equal(readFileSync(join(ctx.universeRoot, 'results', 'vm-good.txt'), 'utf8'), 'hello');
      const empty = await combine([]);
      assert.match(empty, /Result files collected: 0 of 0/);
      const failing: OfficeDeps = { ...deps, run(args) {
        if (args.includes('vm-timeout')) return { status: 0, stdout: 'aGVsbG8=', timedOut: true };
        if (args.includes('vm-failed')) return { status: 1, stdout: 'aGVsbG8=' };
        return { status: 0, stdout: 'broken!' };
      } };
      const failedHost = officeParallelsHost('local', failing, { sh: () => ({ status: 0, stdout: '' }) });
      assert.ok(failedHost.guests);
      const failed = await failedHost.guests.combine([
        { pc: 'vm-timeout', file: '20000000-0000-0000-0000-000000000001' },
        { pc: 'vm-failed', file: '20000000-0000-0000-0000-000000000002' },
        { pc: 'vm-broken', file: '20000000-0000-0000-0000-000000000003' },
      ]);
      assert.match(failed, /Result files collected: 0 of 3/);
      assert.equal(existsSync(join(ctx.universeRoot, 'results', 'vm-timeout.txt')), false);
      assert.equal(existsSync(join(ctx.universeRoot, 'results', 'vm-failed.txt')), false);
      assert.equal(existsSync(join(ctx.universeRoot, 'results', 'vm-broken.txt')), false);
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
