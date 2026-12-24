// DESK-LEAVES-A-BUSY-HOST · synthetic hosts and one check; the real desk store, the real pass and the shipped policy.
// S: on 12-24 the desk sent #54836's check to msb1 three times and msb1 was busy each time: 22 minutes, with room elsewhere.
// Q: does a check that one host refused go to another, and does it come back when nothing else can take it or the ten minutes are over?
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, requeueBusy, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'DESK-LEAVES-A-BUSY-HOST', T0 = Date.parse('2026-12-24T06:00:00Z'), MIN = 60_000;
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'A host that refused a check as busy is not asked again for ten minutes while another can take it', async run(ctx) {
  try {
    const kinds = loadJobKinds();
    /** Each pass: the minute, and the free places. sim-a always looks the emptiest, and every host refuses. */
    const passes = (name: string, rows: [number, Record<string, number>][], second = false, known: string[] = []) => {
      let now = T0; const store = fileDeskStore(join(ctx.universeRoot, name), () => now), ask = (pr: string) => submit(store, kinds, { by: 'sim', kind: 'pr-facts', params: { pr, head: pr.padStart(40, 'a'), old: 'false', policy: 'sim' } }, now).job;
      const job = ask('1');
      return rows.map(([min, free]) => {
        now = T0 + min * MIN; if (second && min) ask('2');
        const r = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'sim-hq', alive: () => true, kill() {}, loadPerCore: () => 4, launch: () => process.pid,
          room: (lane) => (lane === 'test-run' ? Object.entries(free).map(([host, n]) => ({ host, free: n })) : []), registryHosts: () => new Set([...Object.keys(free), ...known]) });
        const sent = r.launched.map((j) => `${store.read(j.key)!.params.pr}:${j.host}`).sort().join(' ');
        const cur = store.read(job.key)!; if (cur.status === 'running') requeueBusy(store, job.key, cur.attempt, 'busy', now);
        return sent || 'waits';
      });
    };
    const got = {
      other: passes('other', [[0, { 'sim-a': 9, 'sim-b': 2 }], [2, { 'sim-a': 9, 'sim-b': 2 }]]),
      // the other host is only full: the check waits for it, and the ten minutes end
      full: passes('full', [[0, { 'sim-a': 9, 'sim-b': 0 }], [2, { 'sim-a': 9, 'sim-b': 0 }], [11, { 'sim-a': 9, 'sim-b': 0 }]]),
      alone: passes('alone', [[0, { 'sim-a': 9 }], [2, { 'sim-a': 9 }]]),
      // sim-c is a known server that this kind of work is not offered
      elsewhere: passes('elsewhere', [[0, { 'sim-a': 9 }], [2, { 'sim-a': 9 }]], false, ['sim-c']),
      // both refused it: neither is left out
      both: passes('both', [[0, { 'sim-a': 9, 'sim-b': 2 }], [2, { 'sim-a': 9, 'sim-b': 2 }], [4, { 'sim-a': 9, 'sim-b': 2 }]]),
      // it is this check's refusal, no word about the host
      others: passes('others', [[0, { 'sim-a': 9, 'sim-b': 2 }], [2, { 'sim-a': 9, 'sim-b': 2 }]], true),
    };
    ctx.recorder.event('desk.busy-host', got);
    assert.deepEqual(got, { other: ['1:sim-a', '1:sim-b'], full: ['1:sim-a', 'waits', '1:sim-a'], alone: ['1:sim-a', '1:sim-a'], elsewhere: ['1:sim-a', '1:sim-a'], both: ['1:sim-a', '1:sim-b', '1:sim-a'], others: ['1:sim-a', '1:sim-b 2:sim-a'] });
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e)); }
} }];
