import { join } from 'node:path';
import { batchFileDoor } from '../../../worker/fleet-file-lanes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-B519BDB798B4D7DFA51D-PROOF',
  title: 'Repair PR ownership and competing open owners',
  async run(ctx) {
    const file = 'graphs/policies/ops-values.yaml';
    const prs = [{ number: 17, state: 'OPEN', files: [{ path: file }] }];
    const goal = { pr: 17, files: [file] };
    const door = batchFileDoor(join(ctx.universeRoot!, 'lanes'), () => prs);
    const own = await door.enter([goal]);
    const ownAllowed = typeof own === 'function';
    if (typeof own === 'function') own();
    prs.push({ number: 18, state: 'OPEN', files: [{ path: file }] });
    const competing = await door.enter([goal]);
    const observed = typeof competing === 'function' ? 'admitted' : competing;
    if (typeof competing === 'function') competing();
    const unreadable = batchFileDoor(join(ctx.universeRoot!, 'unreadable'), () => { throw new Error('synthetic read failure'); });
    const snapshot = unreadable.snapshot()(goal);
    const admission = await unreadable.enter([goal]);
    const failure = typeof admission === 'function' ? 'admitted' : admission;
    if (typeof admission === 'function') admission();
    ctx.recorder.event('repair-owner', { ownAllowed, competing: observed, snapshot, failure });
    if (snapshot !== 'waiting for open PR files' || failure !== 'Error: synthetic read failure') {
      return simWorldFailure('failed PR lookup was not refused', 'failed PR lookup was not refused');
    }
    if (!ownAllowed) return simWorldFailure('own repair was refused', 'own repair was refused');
    // #51576 and #55890 preserve the running-only policy: a foreign open PR
    // alone does not block a repair. New work must still wait for that owner.
    if (observed !== 'admitted') return simWorldFailure('repair was blocked by an open owner', 'repair was blocked by an open owner');
    const newWork = await door.enter([{ files: [file] }]);
    if (typeof newWork === 'function') {
      newWork();
      return simWorldFailure('new work bypassed an open owner', 'new work bypassed an open owner');
    }
    if (newWork !== 'graphs/policies/ops-values.yaml · open PR #17') {
      return simWorldFailure('new work had the wrong blocker', 'new work had the wrong blocker');
    }
    return { ok: true };
  },
}];
