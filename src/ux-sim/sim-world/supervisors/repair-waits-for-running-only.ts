import assert from 'node:assert/strict';
import { join } from 'node:path';
import { batchFileDoor, fileBlocker } from '../../../worker/fleet-file-lanes.js';
import { hotFileLanes } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-WAITS-FOR-RUNNING-ONLY',
  title: 'Repairs wait for running work only',
  async run(ctx) {
    const file = 'src/example.ts';
    const prs = [{ number: 12, state: 'OPEN', files: [{ path: file }] }];
    const repair = { pr: 11, files: [file] };
    const fresh = { files: [file] };
    const door = batchFileDoor(join(ctx.universeRoot!, 'file-lanes'), () => prs);
    assert.equal(fileBlocker(prs, new Map())(repair), undefined);
    assert.equal(fileBlocker(prs, new Map())(fresh), 'src/example.ts · open PR #12');
    assert.equal(fileBlocker(prs, new Map([[file, 'other']]))(repair), 'src/example.ts · batch other');
    const release = await door.enter([repair]);
    assert.equal(typeof release, 'function');
    if (typeof release !== 'function') throw Error(release);
    try {
      assert.match(String(await door.enter([repair])), /running batch/);
      assert.match(String(door.snapshot()(repair)), /running batch/);
      assert.equal(await door.enter([{ pr: 11, files: ['different.ts'] }]), 'PR #11 · running batch');
      assert.equal(door.snapshot()({ pr: 11 }), 'PR #11 · running batch');
    } finally { release(); }
    const again = await door.enter([{ pr: 11, files: ['different.ts'] }]);
    assert.equal(typeof again, 'function');
    if (typeof again !== 'function') throw Error(again);
    again();
    assert.deepEqual(hotFileLanes([{ id: 'a', goal: 'a', pr: 11, files: ['a'] }, { id: 'b', goal: 'b', pr: 11, files: ['b'] }]).map(l => l.goals), [['a', 'b']]);
    assert.equal(await door.enter([fresh]), 'src/example.ts · open PR #12');
    const failed = batchFileDoor(join(ctx.universeRoot!, 'failed'), () => { throw Error('read failed'); });
    const admitted = await failed.enter([repair]);
    assert.equal(typeof admitted, 'function');
    if (typeof admitted !== 'function') throw Error(admitted);
    admitted();
    assert.match(String(await failed.enter([fresh])), /read failed/);
    ctx.recorder.event('file-lane', { repair: 'admitted', newWork: 'waiting', running: 'waiting', readFailure: 'repair admitted, new work refused' });
    return { ok: true };
  },
}];
