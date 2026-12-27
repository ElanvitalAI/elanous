import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { launchScript } from '../../../kit/gate-desk/detached.js';
import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-DETACHED-LAUNCH-DEADLINE-FU',
  title: 'A launch resumed after grace cannot start a second pregate worker',
  async run(ctx) {
    const root = ctx.universeRoot;
    const env = { ...process.env, HOME: root, ELANOUS_GATE_RUNS_DIR: join(root, '.elanous/gate-runs') };
    const head = 'a'.repeat(40);
    const store = liveDeskStore(root);
    // Advance desk time to the remote wall clock when releasing the paused shell.
    const start = Date.now() - 91_000;
    let now = start;
    const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'SIM', params: { pr: '1', head } }, now).job;
    const assign = (host: string) => store.write({ ...store.read(job.key)!, host, status: 'running', startedAt: new Date(now).toISOString() });
    const waitFor = async (file: string) => {
      const until = Date.now() + 5000;
      while (!existsSync(file) && Date.now() < until) await Bun.sleep(10);
      assert.ok(existsSync(file), file);
    };
    // Pause the launcher immediately before its guarded run-directory mkdir. A file-backed clock lets each
    // child resume immediately before, exactly at, and just after the deadline.
    // No collector runs here: it must not hide a missing launch deadline fence.
    const clockLib = join(root, 'clock-lib', 'Time');
    mkdirSync(clockLib, { recursive: true });
    writeFileSync(join(clockLib, 'HiRes.pm'), `package Time::HiRes;
sub import { no strict 'refs'; *{caller().'::time'} = \\&time; }
sub time () { open my $f, '<', $ENV{SIM_CLOCK} or die $!; return scalar(<$f>) / 1000; }
1;\n`);
    try {
    for (const [index, ms] of [90_001, 90_000, 89_999].entries()) {
      const dir = join(root, `boundary-${index}`), clock = join(dir, 'clock');
      mkdirSync(dir, { recursive: true });
      writeFileSync(clock, '0');
      const id = String(index + 1).repeat(32);
      const script = launchScript(id, 'echo started', { keepDays: 1, deadlineMs: 90_000, box: null });
      const child = spawn('sh', ['-c', `perl() {
  touch "$SIM_DIR/paused"
  while [ ! -e "$SIM_DIR/go" ]; do sleep 0.01; done
  command perl "$@"
}
${script}`], { env: { ...process.env, HOME: dir, ELANOUS_GATE_RUNS_DIR: join(dir, 'runs'),
        PERL5LIB: join(root, 'clock-lib'), SIM_CLOCK: clock, SIM_DIR: dir }, stdio: ['ignore', 'ignore', 'pipe'], timeout: 10000 });
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk; });
      const exit = new Promise<number | null>((resolve, reject) => child.once('exit', resolve).once('error', reject));
      await waitFor(join(dir, 'paused'));
      writeFileSync(clock, String(ms));
      writeFileSync(join(dir, 'go'), '');
      const rc = await exit;
      const runDir = join(dir, 'runs', id);
      if (ms < 90_000) {
        assert.equal(rc, 0, `launch before deadline must start: ${stderr}`);
        await waitFor(join(runDir, 'receipt'));
      } else {
        assert.notEqual(rc, 0, 'launch at or after deadline must be refused');
        assert.equal(existsSync(runDir), false, `launch at ${ms}ms must not create its remote directory`);
      }
      ctx.recorder.event('launch-deadline', { ms, rc, created: existsSync(runDir) });
    }
    } catch (error) {
      return { ok: false, reason: 'remote launch deadline boundary', diff: String(error) };
    }
    let resumed!: Promise<number | null>;
    const runner: GateRemoteRunner = {
      local: (_, args) => ({ rc: 0, stdout: args[0] === 'cat-file' ? 'commit' : head, stderr: '' }),
      ssh(host, script, timeout) {
        if (script.includes('cat > run <<')) {
          // Substitute only the expensive workload. Keep the real lease, fork and receipt.
          script = script.replace(/(<<'END_[a-f0-9]+' .+\n)[\s\S]*?(\nEND_[a-f0-9]+\n)/u,
            (_, before, after) => before + `echo ${host} >> "$HOME/starts"` + after);
          assert.ok(script.includes('>> "$HOME/starts"'));
          if (host === 'original') {
            const child = spawn('sh', ['-c', `mkdir() {
  touch "$HOME/paused"
  while [ ! -e "$HOME/go" ]; do sleep 0.01; done
  command mkdir "$@"
}
${script}`], { env, stdio: 'ignore', timeout: 10000 });
            resumed = new Promise((resolve, reject) => child.once('exit', resolve).once('error', reject));
            return { rc: null, error: 'ETIMEDOUT', stdout: '', stderr: '' };
          }
        }
        const r = spawnSync('sh', ['-s'], { input: script, env, timeout, encoding: 'utf8' });
        return { rc: r.status, stdout: r.stdout, stderr: r.stderr };
      },
    };
    const run = () => runJobOnce(root, job.key, () => now, { pregateBoundary: { runner, seatState: root } })!;
    const receipt = (id: string) => join(root, '.elanous/gate-runs', id, 'receipt');
    try {
      assign('original');
      const first = run().remoteRun!;
      await waitFor(join(root, 'paused'));
      assert.equal(first.launchingUntilMs, start + 90_000);
      now = start + 89_999;
      assert.equal(run().status, 'running');
      now = start + 91_000;
      assert.equal(run().result?.why, 'infra remote run missing');
      assert.equal(liveDispatch(root, now, { room: () => [], launch: () => process.pid }).infraRequeued?.length, 1);
      assign('retry');
      const retry = run().remoteRun!;
      await waitFor(receipt(retry.id));
      writeFileSync(join(root, 'go'), '');
      const rc = await resumed;
      if (rc === 0) await waitFor(receipt(first.id));
      const starts = readFileSync(join(root, 'starts'), 'utf8').trim().split('\n');
      ctx.recorder.event('worker-starts', { starts, rc });
      assert.deepEqual(starts, ['retry'], `worker starts: ${starts.join(', ')}`);
      assert.equal(existsSync(receipt(first.id)), false);
      assert.ok(rc !== null && rc !== 0);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'late detached launch', diff: String(error) };
    } finally {
      writeFileSync(join(root, 'go'), '');
    }
  },
}];
