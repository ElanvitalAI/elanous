import { deepStrictEqual, match, strictEqual } from 'node:assert/strict';
import { hostname } from 'node:os';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49160-PROOF',
  title: 'Detached pregate survives lost acknowledgements and waits for a complete receipt',
  async run({ universeRoot: root, recorder }) {
    const store = liveDeskStore(root);
    const head = 'a'.repeat(40);
    const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'SIM', params: { pr: '1', head } }, Date.now()).job;
    store.write({ ...job, status: 'running', host: hostname(), startedAt: new Date(0).toISOString() });

    const output = `__GATE_DESK_PREGATE_BEGIN__
{"head":"${head}","steps":[{"name":"diff-check","exit":0},{"name":"focused","exit":0},{"name":"changed-tsc","exit":0}]}
__GATE_DESK_PREGATE_END__
`;
    const stderr = '\n__GATE_REMOTE_RC=0\n';
    const receipt = `0 12000\n${output.length} ${stderr.length}\n${output}${stderr}`;
    const replies = ['missing\n', 'running\n', receipt.slice(0, -1), receipt];
    const calls: string[] = [];
    let id = '';
    const runner: GateRemoteRunner = {
      local: (_, args) => ({ rc: 0, stdout: args[0] === 'cat-file' ? 'commit' : head, stderr: '' }),
      ssh(_, script) {
        const row = store.read(job.key);
        if (script.includes('cat > run <<')) {
          // Observe the persisted handle before the launch acknowledgement is lost.
          id = row?.remoteRun?.id ?? '';
          calls.push('launch');
          match(id, /^[a-f0-9]{32}$/u);
          strictEqual(script.includes(`/${id}`), true);
          return { rc: 255, stdout: '', stderr: 'connection lost' };
        }
        strictEqual(script.includes(`/${id}`), true);
        if (script.includes('touch collected')) {
          calls.push(`collect:${row?.status}`);
          return { rc: 0, stdout: '', stderr: '' };
        }
        calls.push('poll');
        return { rc: 0, stdout: replies.shift() ?? '', stderr: '' };
      },
    };
    const run = () => runJobOnce(root, job.key, Date.now, {
      expectedAttempt: 1, pregateBoundary: { runner, seatState: root, pull: false },
    });
    try {
      let row = run();
      for (const event of ['ack lost', 'missing during grace', 'lease held', 'truncated receipt']) {
        recorder.event('pregate.pending', { event, status: row?.status, attempt: row?.attempt });
        strictEqual(row?.status, 'running', `${event} ${row?.status} ${row?.result?.why}`);
        strictEqual(row?.attempt, 1);
        strictEqual(row?.remoteRun?.id, id);
        strictEqual(row?.result, undefined);
        strictEqual(row?.runner, undefined);
        const tick = liveDispatch(root, Date.now(), { room: () => [], launch: () => process.pid });
        deepStrictEqual(tick.reaped, []);
        strictEqual(store.read(job.key)?.runner?.pid, process.pid);
        row = run();
      }
      recorder.event('pregate.receipt', { calls, status: row?.status, rc: row?.result?.rc });
      deepStrictEqual(calls, ['launch', 'poll', 'poll', 'poll', 'poll', 'collect:done']);
      strictEqual(row?.remoteRun?.id, id);
      strictEqual(row?.attempt, 1);
      strictEqual(row?.status, 'done');
      strictEqual(row?.result?.rc, 0);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    }
  },
}];
