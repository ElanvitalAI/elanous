// GOAL-PREGATE-DETACHED-REMOTE-RUN-PROOF. Gate hosts are POSIX (Windows is outside this device).
import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { liveDeskStore, liveDispatch, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { launchScript } from '../../../kit/gate-desk/detached.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { remoteSupervisorScript, type GateRemoteRunner } from '../../../self-implement/gate-remote.js';

const policy = parse(readFileSync(join(import.meta.dir, '../../../self-implement/gate-remote-supervise.policy.yaml'), 'utf8')).test;
const timing = { readyIntervalSeconds: policy.ready_interval_seconds, pollIntervalSeconds: policy.poll_interval_seconds,
  termGraceSeconds: policy.term_grace_seconds, cleanupMarginSeconds: policy.cleanup_margin_seconds };

// A pull worker exports its own gate-runs path to the entire pregate process.
function remoteEnv(root: string) {
  return { ...process.env, HOME: root, ELANOUS_GATE_RUNS_DIR: join(root, '.elanous/gate-runs') };
}

for (const mode of ['hangup', 'reboot', 'timeout', 'launch failure', 'launch-before-lease', 'unreachable-past-retention']) {
  test(`supervisors/PREGATE-DETACHED-REMOTE-RUN · ${mode}`, async () => {
    // The decoder only strips heartbeats scoped to a production remote scratch directory.
    const root = mkdtempSync('/var/tmp/elanous-gate-remote-');
    try {
      const waitFor = async (path: string) => {
        const until = Date.now() + policy.watchdog_ms;
        while (!existsSync(path) && Date.now() < until) await Bun.sleep(25);
        expect(existsSync(path)).toBe(true);
      };
      const store = liveDeskStore(root);
      const head = 'a'.repeat(40);
      const host = hostname();
      const kinds = loadJobKinds();
      const job = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '1', head } }, Date.now()).job;
      const old = new Date(0).toISOString();
      store.write({ ...job, status: 'running', host, startedAt: old });
      let launches = 0, polls = 0, hungUp = false;
      const runner: GateRemoteRunner = {
        local: (_, args) => ({ rc: 0, stdout: args[0] === 'cat-file' ? 'commit' : head, stderr: '' }),
        ssh(_, script, timeout) {
          if (script.includes('cat > run <<')) {
            launches++;
            if (mode === 'launch failure') return { rc: 1, stdout: '', stderr: 'mkdir failed' };
            // Replace only the checkout workload and use the device's short supervisor clock.
            const work = mode === 'reboot' ? 'touch "$HOME/boot"; kill -KILL 0' : `W="$HOME"; export W
GATE_REMOTE_SSH_SHELL=$$; export GATE_REMOTE_SSH_SHELL
cat > "$W/run.sh" <<'WORK'
touch "$HOME/ready"
${mode === 'timeout' ? 'while :; do :; done' : 'while [ ! -e "$HOME/go" ]; do sleep 0.02; done'}
echo '__GATE_DESK_PREGATE_BEGIN__'
echo '{"head":"${head}","steps":[{"name":"diff-check","exit":0},{"name":"focused","exit":0},{"name":"changed-tsc","exit":0}]}'
echo '__GATE_DESK_PREGATE_END__'
printf '\\n__GATE_REMOTE_RC=0\\n' >&2
WORK
sh -s <<'SUPERVISE'
${remoteSupervisorScript(mode === 'timeout' ? policy.timeout_seconds : policy.wall_limit_seconds, timing)}
SUPERVISE
supervisor_rc=$?
if [ -f "$W/supervisor-timeout" ]; then echo __GATE_REMOTE_INFRA=run-timeout >&2; exit 97; fi
# Force the final supervisor heartbeat to follow the worker's RC marker.
printf '\\n__GATE_REMOTE_HEARTBEAT=%s\\n' "$W" >&2
exit "$supervisor_rc"`;
            script = script.replace(/(<<'END_[a-f0-9]+' .+\n)[\s\S]*?(\nEND_[a-f0-9]+\n)/u, (_, before, after) => before + work + after);
            if (mode === 'launch-before-lease') {
              const paused = script.replace('mkdir -p', `touch "$HOME/paused"
while [ -e "$HOME/paused" ] && [ ! -e "$HOME/go" ]; do sleep 0.02; done
mkdir -p`);
              spawn('sh', ['-c', paused], { env: remoteEnv(root), stdio: 'ignore' });
              return { rc: null, error: 'ETIMEDOUT', stdout: '', stderr: '' };
            }
            if (mode === 'unreachable-past-retention') writeFileSync(join(root, 'go'), '');
            if (mode === 'hangup') script += 'while [ ! -f "$HOME/ready" ]; do sleep 0.02; done\nkill -HUP 0\n';
          } else if ((mode === 'hangup' && ++polls <= 2) || (mode === 'unreachable-past-retention' && ++polls === 1)) return { rc: null, error: 'ETIMEDOUT', stdout: '', stderr: '' };
          const r = spawnSync('perl', ['-MPOSIX', '-e', 'POSIX::setsid() >= 0 or die; exec "sh", "-s"'], {
            input: script, timeout, env: remoteEnv(root), encoding: 'utf8',
          });
          if (r.signal === 'SIGHUP') hungUp = true;
          return { rc: r.status, stdout: r.stdout, stderr: r.stderr, ...(r.error ? { error: String(r.error) } : {}) };
        },
      };
      let elapsed = 0;
      const now = () => Date.now() + elapsed;
      const run = () => runJobOnce(root, job.key, now, { expectedAttempt: 1, pregateBoundary: { runner, seatState: root } })!;
      const boundary = { room: () => [], launch: () => process.pid };
      const tick = () => {
        expect(liveDispatch(root, now(), boundary).reaped).toEqual([]);
        expect(store.read(job.key)?.runner?.pid).toBe(process.pid);
        return run();
      };
      const first = run();
      expect(launches).toBe(1);
      if (mode === 'launch failure') {
        expect(first).toMatchObject({ status: 'failed', result: { why: 'infra remote launch failed' } });
        expect(liveDispatch(root, Date.now(), boundary).running).toBe(0);
        return;
      }
      expect(first.status).toBe('running');
      const id = first.remoteRun!.id;
      if (mode === 'reboot') {
        const until = Date.now() + policy.watchdog_ms;
        while (!existsSync(join(root, 'boot')) && Date.now() < until) await Bun.sleep(25);
        expect(existsSync(join(root, 'boot'))).toBe(true);
        expect(tick().result?.why).toBe('infra remote run missing');
        expect(liveDispatch(root, Date.now(), boundary).infraRequeued).toHaveLength(1);
        expect(liveDispatch(root, Date.now(), boundary).infraRequeued).toBeUndefined();
        expect(store.read(job.key)).toMatchObject({ status: 'queued', infraAttempts: 1 });
        expect(store.read(job.key)?.remoteRun).toBeUndefined();
        return;
      }
      if (mode === 'timeout') {
        // The SSH pipes reached EOF before the remote wall expired.
        expect(existsSync(join(root, 'supervisor-timeout'))).toBe(false);
        expect(tick().status).toBe('running');
      }
      if (mode === 'hangup') {
        expect(hungUp).toBe(true);
        for (let i = 0; i < 3; i++) {
          expect(tick()).toMatchObject({ status: 'running', attempt: 1, remoteRun: { id } });
          expect(store.list()).toHaveLength(1);
        }
        const events = readFileSync(join(store.root, 'events.jsonl'), 'utf8');
        expect(events.match(/infra poll: ETIMEDOUT/g)).toHaveLength(2);
        expect(events).toContain('infra launch acknowledgement lost');
        writeFileSync(join(root, 'go'), '');
      }
      const receipt = join(root, '.elanous/gate-runs', id, 'receipt');
      if (mode === 'launch-before-lease') {
        await waitFor(join(root, 'paused'));
        expect(existsSync(join(root, '.elanous/gate-runs', id))).toBe(false);
        const pending = tick();
        writeFileSync(join(root, 'go'), '');
        await waitFor(receipt);
        expect(pending).toMatchObject({ status: 'running', attempt: 1, remoteRun: { id } });
        expect(store.list()).toHaveLength(1);
      }
      await waitFor(receipt);
      if (mode === 'unreachable-past-retention') {
        expect(tick()).toMatchObject({ status: 'running', attempt: 1, remoteRun: { id } });
        const { detached_keep_days: days } = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/pregate-light.yaml'), 'utf8'));
        elapsed = (days + 1) * 86_400_000;
        const aged = new Date(Date.now() - elapsed);
        for (const name of ['lease', 'receipt']) utimesSync(join(receipt, '..', name), aged, aged);
        const otherId = 'b'.repeat(32);
        const cleanup = spawnSync('sh', ['-s'], {
          input: launchScript(otherId, 'exit 0', { keepDays: days, deadlineMs: Date.now() + policy.watchdog_ms }), env: remoteEnv(root),
        });
        expect(cleanup.status).toBe(0);
        const other = join(root, '.elanous/gate-runs', otherId);
        await waitFor(join(other, 'receipt'));
        // The second supervisor releases its lease only after its cleanup loop finishes.
        expect(spawnSync('perl', ['-MFcntl=:flock', '-e',
          'open my $f, "<", "lease" or die; flock($f, LOCK_EX) or die',
        ], { cwd: other, timeout: policy.watchdog_ms }).status).toBe(0);
      }
      const done = tick();
      expect(launches).toBe(1);
      if (mode === 'timeout') {
        expect(existsSync(join(root, 'supervisor-timeout'))).toBe(true);
        expect(done.result?.why).toContain('run-timeout');
      } else {
        expect(done).toMatchObject({ status: 'done', attempt: 1, result: { rc: 0 } });
        expect(done.remoteRun?.id).toBe(id);
        expect(existsSync(join(receipt, '..', 'collected'))).toBe(true);
        expect(done.infraAttempts ?? 0).toBe(0);
        expect(done.result!.receiptPath).toContain('PREGATE-GREEN');
        expect(JSON.parse(readFileSync(done.result!.receiptPath!, 'utf8')).head).toBe(head);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, policy.scene_watchdog_ms);
}

test('expired launch refuses to fork even before the first missing poll', () => {
  const root = mkdtempSync(join(tmpdir(), 'expired-launch-'));
  try {
    const id = 'c'.repeat(32);
    const result = spawnSync('sh', ['-s'], {
      input: launchScript(id, 'touch "$HOME/started"', { keepDays: 2, deadlineMs: 1 }), env: remoteEnv(root),
    });
    expect(result.status).toBe(1);
    expect(result.stdout.toString()).toBe('');
    expect(existsSync(join(root, '.elanous/gate-runs', id, 'lease'))).toBe(true);
    expect(existsSync(join(root, 'started'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
