// A-NOTICE-LONG-PAST-STOPS-NOTHING: the real supervisor script runs a short check on a played home folder (see the scene beside it).
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { NOTICE_PAST, noticePastHost, remoteSupervisorScript } from '../../../self-implement/gate-remote.js';

const policy = parse(readFileSync(join(import.meta.dir, '../../../self-implement/gate-remote-supervise.policy.yaml'), 'utf8')) as {
  production: { notice_past_seconds: number };
  test: { wall_limit_seconds: number; ready_attempts: number; ready_interval_seconds: number; poll_interval_seconds: number; term_grace_seconds: number; cleanup_margin_seconds: number; watchdog_ms: number };
};
const timing = { readyAttempts: policy.test.ready_attempts, readyIntervalSeconds: policy.test.ready_interval_seconds, pollIntervalSeconds: policy.test.poll_interval_seconds, termGraceSeconds: policy.test.term_grace_seconds, cleanupMarginSeconds: policy.test.cleanup_margin_seconds };
const past = policy.production.notice_past_seconds;
const realPerl = spawnSync('sh', ['-c', 'command -v perl'], { encoding: 'utf8' }).stdout.trim();
const iso = (secondsFromNow: number) => new Date(Date.now() + secondsFromNow * 1000).toISOString();
const park = (secondsFromNow: number) => JSON.stringify({ schema: 1, provider: 'park', noticeAt: iso(secondsFromNow - 300), goneBy: iso(secondsFromNow) });

/** `brokenReader` = what the perl that reads the notice's time does on this played server (the rest of the supervisor keeps its perl). */
function run(notice: string | null, brokenReader?: string) {
  const w = mkdtempSync(join(tmpdir(), 'notice-past-')), home = join(w, 'home'), bin = join(w, 'bin');
  try {
    mkdirSync(join(home, '.elanous', 'spot'), { recursive: true }); mkdirSync(bin);
    if (notice !== null) writeFileSync(join(home, '.elanous', 'spot', 'notice.json'), notice);
    if (brokenReader) { writeFileSync(join(bin, 'perl'), `#!/bin/sh\ncase " $* " in *" -MTime::Local "*) ${brokenReader};; esac\nexec ${realPerl} "$@"\n`); chmodSync(join(bin, 'perl'), 0o755); }
    // a check that takes a few seconds and ends well: long enough that the supervisor looks at it while it runs
    writeFileSync(join(w, 'run.sh'), 'sleep 3\necho measured > "$W/answer"\nexit 0\n');
    const r = spawnSync('sh', ['-s'], { input: remoteSupervisorScript(policy.test.wall_limit_seconds, timing), encoding: 'utf8', timeout: policy.test.watchdog_ms,
      env: { ...process.env, W: w, HOME: home, PATH: `${bin}:${process.env.PATH}`, GATE_REMOTE_SSH_SHELL: String(process.pid) } });
    return { status: r.status, said: (r.stderr.match(new RegExp(`^${NOTICE_PAST}`, 'gmu')) ?? []).length, host: noticePastHost(r.stderr),
      interrupted: existsSync(join(w, 'infra_interrupted')), answered: existsSync(join(w, 'answer')), looked: r.stderr.includes('__GATE_REMOTE_HEARTBEAT=') };
  } finally { rmSync(w, { recursive: true, force: true }); }
}
const stopped = { status: 125, said: 0, host: null, interrupted: true, answered: false, looked: false };

test('the policy\'s time is longer than a real leaving takes', () => {
  expect(past).toBeGreaterThanOrEqual(600); // source: A-NOTICE-LONG-PAST-STOPS-NOTHING (a spot is gone within two minutes of its «gone by»; ten minutes is the least that tells the two apart)
});

test('msb1\'s case: a notice 20 hours past stops nothing, and the run says once that it lies there', () => {
  const r = run(park(-20 * 3600));
  expect(r).toMatchObject({ status: 0, said: 1, interrupted: false, answered: true, looked: true });
  expect(r.host).toBeTruthy();
}, policy.test.watchdog_ms + 1000);

test('a notice that holds stops the run as before: its time is to come, or only minutes past, or inside the policy\'s time', () => {
  for (const secondsFromNow of [120, -300, -(past - 120)]) expect(run(park(secondsFromNow))).toEqual(stopped);
}, 3 * policy.test.watchdog_ms + 1000);

test('just outside the policy\'s time the run goes on', () => {
  expect(run(park(-(past + 120)))).toMatchObject({ status: 0, said: 1, interrupted: false, answered: true });
}, policy.test.watchdog_ms + 1000);

test('a notice whose time cannot be read is taken at its word', () => {
  expect(run('{"schema":1,"provider":"gcp"}')).toEqual(stopped);
  expect(run('not json at all')).toEqual(stopped);
}, 2 * policy.test.watchdog_ms + 1000);

test('a reader that fails never lets a notice pass: no perl, no Time::Local, any other failure', () => {
  // even for a notice that IS 20 hours past: without a working reader nobody knows that, so it stands
  expect(run(park(-20 * 3600), 'exit 127')).toEqual(stopped);
  expect(run(park(-20 * 3600), 'echo "Can\'t locate Time/Local.pm in @INC" >&2; exit 2')).toEqual(stopped);
  expect(run(park(-20 * 3600), 'exit 1')).toEqual(stopped);
  // and a real one that holds stands with a broken reader too
  expect(run(park(120), 'exit 127')).toEqual(stopped);
}, 4 * policy.test.watchdog_ms + 1000);

test('no notice: nothing is said', () => {
  expect(run(null)).toEqual({ status: 0, said: 0, host: null, interrupted: false, answered: true, looked: true });
}, policy.test.watchdog_ms + 1000);
