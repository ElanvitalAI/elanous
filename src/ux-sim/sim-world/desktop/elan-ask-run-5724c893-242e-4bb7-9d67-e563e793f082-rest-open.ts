// Partial evidence: the existing Windows-first transport still works, and the open list does not claim hardware proof.
import assert from 'node:assert/strict';
import { guest, withSnapshot } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { fakePrl, simWorldScenarios as existing } from './win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-5724C893-242E-4BB7-9D67-E563E793F082-REST-OPEN',
  title: 'Keep unmeasured Mac-to-Windows work open',
  async run(ctx) {
    const prior = await existing[0]!.run(ctx);
    if (!prior.ok) return prior;
    const list = ctx.readProduct('src/rtcu/cross-os-mac-to-windows-open.md');
    const fake = fakePrl();
    const outcome = await withSnapshot({ host: 'local', vm: 'sim-vm', snapshot: '{sim-snap}' }, fake.run, async () => {
      const g = guest(fake.run, 'sim-vm', 1000);
      g.put('empty.bin', Buffer.alloc(0));
      assert.deepEqual(g.get('empty.bin'), Buffer.alloc(0));
    });
    assert.equal(outcome.restore.ok, true);
    assert.equal(fake.state(), 'suspended');
    assert.ok(fake.calls.some(c => c.at(-1)?.includes('[byte[]]@()')));
    assert.ok(!fake.calls.some(c => c.at(-1)?.includes('Get-Content -Raw')));
    const broken = fakePrl();
    const corrupt = await withSnapshot({ host: 'local', vm: 'sim-vm', snapshot: '{sim-snap}' }, (args, ms) => {
      const result = broken.run(args, ms);
      return args.at(-1)?.includes('ToBase64String') ? { status: 0, stdout: 'broken!' } : result;
    }, async () => {
      const g = guest(broken.run, 'sim-vm', 1000);
      g.put('file.bin', Buffer.from('original'));
      const read = guest((args, ms) => args.at(-1)?.includes('ToBase64String') ? { status: 0, stdout: 'broken!' } : broken.run(args, ms), 'sim-vm', 1000);
      read.get('file.bin');
    });
    assert.ok('error' in corrupt && corrupt.error === 'guest get: invalid base64');
    assert.equal(corrupt.restore.ok, true);
    assert.equal(broken.state(), 'suspended');
    assert.ok(list.includes('digest gate, unchanged Mac source, snapshot rollback, PC wake failure, empty-file safety and a Mac-to-Windows direction card'));
    assert.ok(list.includes('scene is absent on this main revision'));
    assert.ok(list.includes('Hardware completion is open and unmeasured; synthetic coverage is not hardware validation.'));
    assert.equal((list.match(/^- /gm) ?? []).length, 2);
    assert.ok(list.includes('it does not establish Mac-to-Windows behavior'));
    return { ok: true, summary: 'Partial: Windows-first synthetic transport and an honest open list; Mac-first and hardware remain unmeasured.' };
  },
}];
