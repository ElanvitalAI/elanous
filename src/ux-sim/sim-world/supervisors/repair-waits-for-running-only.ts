import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { batchFileDoor, fileBlocker } from '../../../worker/fleet-file-lanes.js';
import { hotFileLanes } from '../../../worker/fleet-batch.js';
import { runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-WAITS-FOR-RUNNING-ONLY',
  title: 'Repairs wait for running work only',
  async run(ctx) {
    const show = (value: unknown) => JSON.stringify(value) ?? String(value);
    const equal = (actual: unknown, expected: unknown, part: string) => assert.equal(actual, expected, `${part}: expected ${show(expected)}, observed ${show(actual)}`);
    const match = (actual: string, expected: RegExp, part: string) => assert.match(actual, expected, `${part}: expected ${expected}, observed ${show(actual)}`);
    const file = 'src/example.ts';
    const prs = [{ number: 12, state: 'OPEN', files: [{ path: file }] }];
    const repair = { pr: 11, files: [file] };
    const fresh = { files: [file] };
    const door = batchFileDoor(join(ctx.universeRoot!, 'file-lanes'), () => prs);
    const repairBlocker = fileBlocker(prs, new Map())(repair);
    const first = await batchFileDoor(join(ctx.universeRoot!, 'first'), () => prs).enter([repair]);
    const starts = typeof first === 'function' ? 1 : 0;
    if (typeof first === 'function') first();
    if (repairBlocker !== undefined || starts !== 1) throw Error(`C1 blocker for a repair when another PR has the file: expected undefined, observed ${show(repairBlocker)}\u2028U1 repairs of PR 11 let through to start while PR 12 edits the same file: expected 1, observed ${starts}`);
    const launchRoot = join(ctx.universeRoot!, 'repair-launch');
    const launchFile = 'src/launch-example.ts';
    const launchPrs = [
      { number: 21, state: 'OPEN', files: [{ path: launchFile }] },
      { number: 22, state: 'OPEN', files: [{ path: launchFile }] },
    ];
    const launchDoor = batchFileDoor(launchRoot, () => launchPrs);
    const progress: string[] = [];
    const spawnedPrs: unknown[] = [];
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(request) {
        spawnedPrs.push(request.params?.repairPr);
        return { ok: true, workerId: 'sim-worker', driver: 'child-harness', selection: null };
      },
      async collect() { return { refused: 'simulated worker disconnected after start' }; },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    try {
      await runFleetBatch({
        goals: [
          { id: 'repair-launch', goal: 'Repair the open pull request', pr: 21, files: [launchFile] },
          { id: 'new-launch', goal: 'New work on the same file', files: [launchFile] },
        ],
        kind: 'child-harness',
        fleet,
        fileDoor: launchDoor,
        host: { hostname: 'sim', totalRamMb: 32768, freeRamMb: 32768, cpus: 8, load1: 0 },
        policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true },
        spotHost: () => false,
        onProgress: line => progress.push(line),
      });
      assert.deepEqual(spawnedPrs, [21], `U1 repair PRs sent to the worker: expected [21], observed ${show(spawnedPrs)}`);
      const repairStarts = progress.filter(line => line.startsWith('[started] repair-launch ')).length;
      equal(repairStarts, 1, 'C1 and U1 repair starts while PR 22 edits the same file');
    } finally {
      rmSync(launchRoot, { recursive: true, force: true });
    }
    equal(fileBlocker(prs, new Map())(fresh), 'src/example.ts · open PR #12', 'E1 blocker for new work on an open PR file');
    equal(fileBlocker(prs, new Map([[file, 'other']]))(repair), 'src/example.ts · batch other', 'C1 blocker for a repair with one file in a batch');
    // An old open PR lets new work go; a young one, a PR without a date and a running batch still hold it.
    const opened = Date.parse('2026-12-27T00:00:00Z');
    const dated = (createdAt?: string) => fileBlocker([{ ...prs[0]!, ...(createdAt ? { createdAt } : {}) }], new Map(), opened)(fresh);
    equal(dated('2026-12-07T00:00:00Z'), undefined, 'E1 an open PR of three weeks ago');
    equal(dated('2026-12-27T01:00:00Z'), 'src/example.ts · open PR #12', 'E1 an open PR of today');
    equal(dated(), 'src/example.ts · open PR #12', 'E1 an open PR without a date');
    equal(fileBlocker([{ ...prs[0]!, createdAt: '2026-12-07T00:00:00Z' }], new Map([[file, 'other']]), opened)(fresh), 'src/example.ts · batch other', 'E1 a running batch on the file of an old PR');
    const release = await door.enter([repair]);
    equal(typeof release, 'function', 'C1 release value type for an available lane');
    if (typeof release !== 'function') throw Error(release);
    try {
      match(String(await door.enter([repair])), /running batch/, 'C1 repair waits for a running batch on its file');
      match(String(door.snapshot()(repair)), /running batch/, 'C1 snapshot reports a running batch on the repair file');
      equal(await door.enter([{ pr: 11, files: ['different.ts'] }]), 'PR #11 · running batch', 'C1 blocker for the same PR on a different file');
      equal(door.snapshot()({ pr: 11 }), 'PR #11 · running batch', 'C1 snapshot reports another repair of the same pull request');
    } finally { release(); }
    const again = await door.enter([{ pr: 11, files: ['different.ts'] }]);
    equal(typeof again, 'function', 'C1 release value type after leaving the PR lane');
    if (typeof again !== 'function') throw Error(again);
    again();
    const lanes = hotFileLanes([{ id: 'a', goal: 'a', pr: 11, files: ['a'] }, { id: 'b', goal: 'b', pr: 11, files: ['b'] }]).map(l => l.goals);
    assert.deepEqual(lanes, [['a', 'b']], `C1 lane goals for two repairs of PR 11: expected [["a","b"]], observed ${show(lanes)}`);
    equal(await door.enter([fresh]), 'src/example.ts · open PR #12', 'E1 blocker for new work on an open PR file');
    const failed = batchFileDoor(join(ctx.universeRoot!, 'failed'), () => { throw Error('read failed'); });
    const admitted = await failed.enter([repair]);
    equal(typeof admitted, 'function', 'C1 release value type when PR lookup fails');
    if (typeof admitted !== 'function') throw Error(admitted);
    admitted();
    match(String(await failed.enter([fresh])), /read failed/, 'E1 new work waits when open pull request lookup fails');
    ctx.recorder.event('file-lane', { repair: 'admitted', newWork: 'waiting', running: 'waiting', readFailure: 'repair admitted, new work refused' });
    return { ok: true };
  },
}];
