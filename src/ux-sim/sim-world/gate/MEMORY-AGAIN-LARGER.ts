// MEMORY-AGAIN-LARGER — S: every light check runs in a memory box of 24 GB, on every server.
// C: 12-28, one tsgo over the whole tree took 23.5 to 25 GB; the desk started such a check again in the same 24 GB, up to three times.
// Q: where does the next try fit? A: in a box of `desk.memory_again_gb`, on a server that has that much free now, one such check at a time there. Real: the desk's store,
// its placement, the launch script. Replaced: the servers (names and numbers) and the check's answer.
import { join } from 'node:path';
import { launchScript } from '../../../kit/gate-desk/detached.js';
import { dispatchOnce, finish, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MEMORY-AGAIN-LARGER', title: 'A check that went over its memory gets a larger box on a server with room for it',
  async run(ctx) {
    const kinds = loadJobKinds(), want = kinds.desk.memoryAgainGb ?? 0, at = 1_700_000_000_000;
    const play = (name: string, why: string, second: Record<string, number>, pr = '42') => {
      const store = liveDeskStore(join(ctx.universeRoot, name));
      const deps = (nowMs: number, free: Record<string, number>) => ({ rosterRoot: join(ctx.universeRoot, name), alive: () => true, kill: () => {}, launch: () => 1234, runnerHost: 'desk', nowMs,
        room: () => Object.entries(free).map(([host, gb]) => ({ host, free: 2, tscSlots: 2, memAvailGb: gb })) });
      const { key, attempt } = submit(store, kinds, { kind: 'pregate-light', by: 'steward', params: { pr, head: 'a'.repeat(40) } }, at).job;
      dispatchOnce(store, kinds, deps(at + 1_000, { one: 30 }));
      finish(store, key, attempt, { rc: null, failed: true, why }, at + 2_000);
      dispatchOnce(store, kinds, deps(at + 3_000, second));
      const job = store.read(key)!;
      ctx.recorder.event('memory-again.' + name, { attempt: job.attempt, host: job.host, box: job.params.box_gb });
      return job;
    };
    const over = 'infra memory: over 24 GB @memory', id = '0'.repeat(32), launch = (boxGb?: number) => launchScript(id, 'true', { keepDays: 1, deadlineMs: at, boxGb });
    const larger = play('larger', over, { one: 60, afull: want - 1, broomy: want + 1 });
    if (want <= 24 || larger.attempt !== 2 || larger.params.box_gb !== String(want) || larger.host !== 'broomy') return simWorldFailure('C1: the second try did not go to a server with room for a larger box', JSON.stringify(larger));
    if (!launch(want).includes(`"sh", "box", "${want}"`) || !launch().includes('"sh", "box", "24"')) return simWorldFailure('C1: the box of the run has not the size asked for', launch(want).slice(-900));
    const twin = play('larger', over, { broomy: want + 1, clarge: want + 1 }, '43');
    if (twin.host !== 'clarge') return simWorldFailure('C1: two larger boxes went to one server', JSON.stringify(twin));
    const third = play('larger', over, { broomy: want + 1, clarge: want + 1 }, '44');
    if (third.status !== 'queued') return simWorldFailure('E1: a third one did not wait for its turn', JSON.stringify(third));
    const none = play('none-roomy', over, { afull: want - 1 });
    if (none.status !== 'queued') return simWorldFailure('E1: a larger box went to a server without that much free', JSON.stringify(none));
    const other = play('other-reason', 'infra remote-run-timeout', { afull: want - 1 });
    if (other.params.box_gb !== undefined) return simWorldFailure('U1: a check that stopped for another reason got a larger box', JSON.stringify(other));
    return { ok: true };
  },
}];
