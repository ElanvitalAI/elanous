import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { indexPregateReceiptDirs } from '../../../kit/receipt/index.js';
import { greenReceiptIn } from '../../../land-graph/train/green-intake.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-DETACHED-REMOTE-RUN',
  title: 'Pregate-light survives SSH hangup and HQ poll timeouts',
  async run({ universeRoot: root, recorder }) {
    const store = liveDeskStore(root);
    const head = 'a'.repeat(40);
    const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'SIM', params: { pr: '1', head } }, Date.now()).job;
    store.write({ ...job, status: 'running', host: hostname(), startedAt: new Date(0).toISOString() });
    let launches = 0, polls = 0, hungUp = false;
    const runner: GateRemoteRunner = {
      local: (_, args) => ({ rc: 0, stdout: args[0] === 'cat-file' ? 'commit' : head, stderr: '' }),
      ssh(_, script, timeout) {
        // Keep the desk's launcher, lease, receipt and collector. Only replace the remote checkout workload.
        if (script.includes('cat > run <<')) {
          launches++;
          const work = `touch "$HOME/ready"
i=0
while [ ! -f "$HOME/go" ]; do i=$((i+1)); [ "$i" -lt 500 ] || exit 1; sleep 0.02; done
echo '__GATE_DESK_PREGATE_BEGIN__'
echo '{"head":"${head}","steps":[{"name":"diff-check","exit":0},{"name":"focused","exit":0},{"name":"changed-tsc","exit":0}]}'
echo '__GATE_DESK_PREGATE_END__'
printf '\\n__GATE_REMOTE_RC=0\\n' >&2`;
          script = script.replace(/(<<'END_[a-f0-9]+' .+\n)[\s\S]*?(\nEND_[a-f0-9]+\n)/u, (_, start, end) => start + work + end);
          if (!script.includes(work)) throw new Error('Could not install isolated workload');
          script += 'while [ ! -f "$HOME/ready" ]; do sleep 0.02; done\nkill -HUP 0\n';
        } else if (!launches) {
          throw new Error('Expected a detached launch before polling');
        } else if (++polls <= 2) {
          return { rc: null, error: 'ETIMEDOUT', stdout: '', stderr: '' };
        }
        // Give the fake SSH shell its own session so hangup targets only that process group.
        const r = spawnSync('perl', ['-MPOSIX', '-e', 'POSIX::setsid() >= 0 or die; exec "sh", "-s"'], {
          input: script, timeout, cwd: root, env: { NODE_ENV: 'test', HOME: root, PATH: process.env.PATH }, encoding: 'utf8',
        });
        if (r.signal === 'SIGHUP') hungUp = true;
        return { rc: r.status, stdout: r.stdout, stderr: r.stderr, ...(r.error ? { error: String(r.error) } : {}) };
      },
    };
    const run = () => runJobOnce(root, job.key, Date.now, { expectedAttempt: 1, pregateBoundary: { runner, seatState: root } });
    const first = run();
    const id = first?.remoteRun?.id;
    const tick = () => {
      liveDispatch(root, Date.now(), { room: () => [], launch: () => process.pid });
      return run();
    };
    const pending = [first, tick(), tick(), tick()];
    writeFileSync(join(root, 'go'), '');
    if (!id) return { ok: false, reason: 'No durable remote run after launch', diff: String(first?.status) };
    const dir = join(root, '.elanous/gate-runs', id);
    const until = Date.now() + 5000;
    while (!existsSync(join(dir, 'receipt')) && Date.now() < until) await Bun.sleep(25);
    const done = tick();
    const receiptPath = done?.result?.receiptPath;
    const receipt = receiptPath && JSON.parse(readFileSync(receiptPath, 'utf8'));
    const events = readFileSync(join(store.root, 'events.jsonl'), 'utf8');
    const greenDirs = indexPregateReceiptDirs(root, 'PREGATE-GREEN').get(1) ?? [];
    const actual = {
      launches, hungUp, timeouts: events.match(/infra poll: ETIMEDOUT/g)?.length,
      states: pending.map(row => row?.status), sameRun: [...pending, done].every(row => row?.remoteRun?.id === id),
      status: done?.status, attempt: done?.attempt, rc: done?.result?.rc,
      collected: existsSync(join(dir, 'collected')),
      trainHeads: greenDirs.map(path => greenReceiptIn(path, 1)?.head),
      receipt: [receipt?.pr, receipt?.head, receipt?.status],
    };
    recorder.event('pregate-light', { id, ...actual });
    const expected = {
      launches: 1, hungUp: true, timeouts: 2, states: ['running', 'running', 'running', 'running'],
      sameRun: true, status: 'done', attempt: 1, rc: 0, collected: true,
      trainHeads: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
      receipt: [1, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'LIGHT_PASS_NOT_FULL_GATE'],
    };
    return isDeepStrictEqual(actual, expected) ? { ok: true } :
      { ok: false, reason: 'Detached pregate did not survive HQ interruption', diff: JSON.stringify(actual) };
  },
}];
