import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { remoteSupervisorScript } from '../../../self-implement/gate-remote.js';

const policy = (parse(readFileSync(join(import.meta.dir, '../../../self-implement/gate-remote-supervise.policy.yaml'), 'utf8')) as { test: { wall_limit_seconds: number; timeout_seconds: number; ready_attempts: number; ready_interval_seconds: number; poll_interval_seconds: number; term_grace_seconds: number; cleanup_margin_seconds: number; fake_ps_delay_seconds: number; watchdog_ms: number } }).test;
const timing = { readyAttempts: policy.ready_attempts, readyIntervalSeconds: policy.ready_interval_seconds, pollIntervalSeconds: policy.poll_interval_seconds, termGraceSeconds: policy.term_grace_seconds, cleanupMarginSeconds: policy.cleanup_margin_seconds };

test('preparation failure preserves its stage when process inspection fails', () => {
  const w = mkdtempSync(join(tmpdir(), 'gate-supervise-test-'));
  try {
    writeFileSync(join(w, 'ps'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(w, 'run.sh'), 'echo "__GATE_REMOTE_INFRA=clone" >&2\nexit 97\n');
    const started = Date.now();
    const result = spawnSync('sh', ['-s'], {
      input: remoteSupervisorScript(policy.wall_limit_seconds, timing),
      encoding: 'utf8', timeout: policy.watchdog_ms,
      env: { ...process.env, W: w, PATH: `${w}:${process.env.PATH}`, GATE_REMOTE_SSH_SHELL: String(process.pid) },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(97);
    expect(result.stderr).toContain('__GATE_REMOTE_INFRA=clone\n');
    expect(existsSync(join(w, 'supervisor-infra'))).toBe(false);
    expect(existsSync(join(w, 'supervisor-timeout'))).toBe(false);
    expect(Date.now() - started).toBeLessThan(policy.wall_limit_seconds * 1000);
  } finally { rmSync(w, { recursive: true, force: true }); }
}, policy.watchdog_ms + 1000);

test('ready=0 reaps TERM-resistant process group within policy bound and records supervisor-infra with rc 125', () => {
  const w = mkdtempSync(join(tmpdir(), 'gate-supervise-test-'));
  try {
    writeFileSync(join(w, 'ps'), `#!/bin/sh\necho x >> "$W/ps-calls"\nsleep ${policy.fake_ps_delay_seconds}\nexit 1\n`);
    chmodSync(join(w, 'ps'), 0o755);
    writeFileSync(join(w, 'run.sh'), 'echo $$ > "$W/worker.pid"\n/bin/ps -p $$ -o pgid= > "$W/group.pid"\ntrap "" TERM\nexec perl -e \'$SIG{TERM}="IGNORE"; while (1) { sleep 1 }\'\n');
    const started = Date.now();
    const result = spawnSync('sh', ['-s'], { input: remoteSupervisorScript(policy.wall_limit_seconds, timing), encoding: 'utf8', timeout: policy.watchdog_ms, env: { ...process.env, W: w, PATH: `${w}:${process.env.PATH}`, GATE_REMOTE_SSH_SHELL: String(process.pid) } });
    const elapsed = Date.now() - started;
    const pid = existsSync(join(w, 'group.pid')) ? Number(readFileSync(join(w, 'group.pid'), 'utf8')) : 0;
    try {
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(125);
      expect(elapsed).toBeLessThan(policy.wall_limit_seconds * 1000);
      expect(readFileSync(join(w, 'ps-calls'), 'utf8').trim().split('\n')).toHaveLength(policy.ready_attempts);
      expect(existsSync(join(w, 'supervisor-infra'))).toBe(true);
      expect(pid).toBeGreaterThan(1);
      expect(() => process.kill(-pid, 0)).toThrow();
    } finally {
      if (pid > 1) { try { process.kill(-pid, 'SIGKILL'); } catch {} }
    }
  } finally { rmSync(w, { recursive: true, force: true }); }
}, policy.watchdog_ms + 1000);

test('slow ps is bounded and records timeout', () => {
  const w = mkdtempSync(join(tmpdir(), 'gate-supervise-test-'));
  try {
    writeFileSync(join(w, 'ps'), '#!/bin/sh\nexec /bin/sleep 30\n');
    chmodSync(join(w, 'ps'), 0o755);
    writeFileSync(join(w, 'run.sh'), 'echo $$ > "$W/worker.pid"\n/bin/ps -p $$ -o pgid= > "$W/group.pid"\ntrap "" TERM\nexec perl -e \'$SIG{TERM}="IGNORE"; while (1) { sleep 1 }\'\n');
    const started = Date.now();
    const result = spawnSync('sh', ['-s'], { input: remoteSupervisorScript(policy.timeout_seconds, timing), encoding: 'utf8', timeout: policy.watchdog_ms, env: { ...process.env, W: w, PATH: `${w}:${process.env.PATH}`, GATE_REMOTE_SSH_SHELL: String(process.pid) } });
    const elapsed = Date.now() - started;
    const pid = existsSync(join(w, 'group.pid')) ? Number(readFileSync(join(w, 'group.pid'), 'utf8')) : 0;
    try {
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(124);
      expect(result.stderr).not.toContain('Unrecognized switch');
      expect(elapsed).toBeLessThan(policy.timeout_seconds * 1000);
      expect(existsSync(join(w, 'supervisor-timeout'))).toBe(true);
      expect(pid).toBeGreaterThan(1);
      expect(() => process.kill(-pid, 0)).toThrow();
    } finally { if (pid > 1) { try { process.kill(-pid, 'SIGKILL'); } catch {} } }
  } finally { rmSync(w, { recursive: true, force: true }); }
}, policy.watchdog_ms + 1000);

test('normal exit code survives and a background descendant is terminated', () => {
  const w = mkdtempSync(join(tmpdir(), 'gate-supervise-test-'));
  let pid = 0;
  try {
    writeFileSync(join(w, 'run.sh'), 'perl -e \'$SIG{TERM}="IGNORE"; while (1) { sleep 1 }\' &\necho $! > "$W/descendant.pid"\nexit 37\n');
    const result = spawnSync('sh', ['-s'], { input: remoteSupervisorScript(policy.wall_limit_seconds, timing), encoding: 'utf8', timeout: policy.watchdog_ms, env: { ...process.env, W: w, GATE_REMOTE_SSH_SHELL: String(process.pid) } });
    pid = existsSync(join(w, 'descendant.pid')) ? Number(readFileSync(join(w, 'descendant.pid'), 'utf8')) : 0;
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(37);
    expect(existsSync(join(w, 'supervisor-infra'))).toBe(false);
    expect(existsSync(join(w, 'supervisor-timeout'))).toBe(false);
    expect(pid).toBeGreaterThan(1);
    const ps = spawnSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' });
    expect(ps.status !== 0 || ps.stdout.trim().startsWith('Z')).toBe(true);
  } finally {
    if (pid > 1) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    rmSync(w, { recursive: true, force: true });
  }
});

test('orphaned remote shell reaches ppid 1 and still times out its worker group', async () => {
  const w = mkdtempSync(join(tmpdir(), 'gate-supervise-test-'));
  let remote = 0, group = 0;
  try {
    writeFileSync(join(w, 'run.sh'), 'echo $$ > "$W/worker.pid"\n/bin/ps -p $$ -o pgid= > "$W/group.pid"\ntrap "" TERM\nexec perl -e \'$SIG{TERM}="IGNORE"; while (1) { sleep 1 }\'\n');
    writeFileSync(join(w, 'supervise.sh'), remoteSupervisorScript(policy.timeout_seconds, timing));
    writeFileSync(join(w, 'remote.sh'), 'while :; do p=$(/bin/ps -p $$ -o ppid= | tr -d " "); [ "$p" = 1 ] && break; sleep 0.02; done\necho "$p" > "$W/observed-ppid"\nGATE_REMOTE_SSH_SHELL=$$; export GATE_REMOTE_SSH_SHELL\nsh "$W/supervise.sh"\necho $? > "$W/remote-rc"\n');
    const launcher = spawnSync('sh', ['-c', 'sh "$W/remote.sh" > "$W/remote.log" 2>&1 < /dev/null & echo $! > "$W/remote.pid"'], { env: { ...process.env, W: w }, timeout: policy.watchdog_ms });
    expect(launcher.status).toBe(0);
    remote = Number(readFileSync(join(w, 'remote.pid'), 'utf8'));
    const deadline = Date.now() + policy.watchdog_ms;
    while (!existsSync(join(w, 'remote-rc')) && Date.now() < deadline) {
      if (existsSync(join(w, 'group.pid'))) group = Number(readFileSync(join(w, 'group.pid'), 'utf8'));
      await Bun.sleep(20);
    }
    if (existsSync(join(w, 'group.pid'))) group = Number(readFileSync(join(w, 'group.pid'), 'utf8'));
    expect(readFileSync(join(w, 'observed-ppid'), 'utf8').trim()).toBe('1');
    expect(readFileSync(join(w, 'remote-rc'), 'utf8').trim()).toBe('124');
    expect(existsSync(join(w, 'supervisor-timeout'))).toBe(true);
    expect(group).toBeGreaterThan(1);
    expect(() => process.kill(-group, 0)).toThrow();
  } finally {
    if (group > 1) { try { process.kill(-group, 'SIGKILL'); } catch {} }
    if (remote > 1) { try { process.kill(remote, 'SIGKILL'); } catch {} }
    rmSync(w, { recursive: true, force: true });
  }
}, 10000);

test('poll interval cannot overshoot the supervisor wall limit', () => {
  const w = mkdtempSync(join(tmpdir(), 'gate-supervise-test-'));
  let group = 0;
  try {
    writeFileSync(join(w, 'run.sh'), 'echo $$ > "$W/worker.pid"\n/bin/ps -p $$ -o pgid= > "$W/group.pid"\ntrap "" TERM\nexec perl -e \'$SIG{TERM}="IGNORE"; while (1) { sleep 1 }\'\n');
    const started = Date.now();
    const result = spawnSync('sh', ['-s'], { input: remoteSupervisorScript(policy.timeout_seconds, { termGraceSeconds: policy.term_grace_seconds, cleanupMarginSeconds: policy.cleanup_margin_seconds }), encoding: 'utf8', timeout: policy.watchdog_ms, env: { ...process.env, W: w, GATE_REMOTE_SSH_SHELL: String(process.pid) } });
    const elapsed = Date.now() - started;
    if (existsSync(join(w, 'group.pid'))) group = Number(readFileSync(join(w, 'group.pid'), 'utf8'));
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(124);
    expect(elapsed).toBeLessThan(policy.timeout_seconds * 1000);
    expect(existsSync(join(w, 'supervisor-timeout'))).toBe(true);
    expect(group).toBeGreaterThan(1);
    expect(() => process.kill(-group, 0)).toThrow();
  } finally {
    if (group > 1) { try { process.kill(-group, 'SIGKILL'); } catch {} }
    rmSync(w, { recursive: true, force: true });
  }
});

test('TERM to the supervisor records infrastructure failure and reaps the group', async () => {
  const w = mkdtempSync(join(tmpdir(), 'gate-supervise-test-'));
  let group = 0;
  const supervisor = spawn('sh', ['-s'], { env: { ...process.env, W: w, GATE_REMOTE_SSH_SHELL: String(process.pid) }, stdio: ['pipe', 'ignore', 'ignore'] });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    supervisor.once('error', reject);
    supervisor.once('exit', (code, signal) => resolve({ code, signal }));
  });
  try {
    writeFileSync(join(w, 'run.sh'), 'echo $$ > "$W/worker.pid"\n/bin/ps -p $$ -o pgid= > "$W/group.pid"\ntrap "" TERM\nexec perl -e \'$SIG{TERM}="IGNORE"; while (1) { sleep 1 }\'\n');
    supervisor.stdin.end(remoteSupervisorScript(policy.wall_limit_seconds, timing));
    const deadline = Date.now() + policy.watchdog_ms;
    while (group <= 1 && Date.now() < deadline) {
      if (existsSync(join(w, 'group.pid'))) group = Number(readFileSync(join(w, 'group.pid'), 'utf8'));
      if (group <= 1) await Bun.sleep(20);
    }
    expect(group).toBeGreaterThan(1);
    supervisor.kill('SIGTERM');
    const watchdog = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('supervisor watchdog expired')), policy.watchdog_ms);
      exited.finally(() => clearTimeout(timer)).catch(() => {});
    });
    const result = await Promise.race([exited, watchdog]);
    expect(result).toEqual({ code: 125, signal: null });
    expect(existsSync(join(w, 'supervisor-infra'))).toBe(true);
    expect(() => process.kill(-group, 0)).toThrow();
  } finally {
    if (supervisor.exitCode === null && supervisor.signalCode === null) supervisor.kill('SIGKILL');
    if (group <= 1) {
      const marker = readdirSync(w).find(name => /^group-\d+$/.test(name));
      if (marker) group = Number(marker.slice('group-'.length));
    }
    if (group > 1) { try { process.kill(-group, 'SIGKILL'); } catch {} }
    rmSync(w, { recursive: true, force: true });
  }
}, 10000);

test('leader SIGKILL reaps resistant descendants and closes the output pipe', async () => {
  const w = mkdtempSync(join(tmpdir(), 'gate-supervise-test-'));
  let descendant = 0;
  const supervisor = spawn('sh', ['-s'], { env: { ...process.env, W: w, GATE_REMOTE_SSH_SHELL: String(process.pid) }, stdio: ['pipe', 'pipe', 'pipe'] });
  supervisor.stdout.resume(); supervisor.stderr.resume();
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    supervisor.once('error', reject);
    supervisor.once('close', (code, signal) => resolve({ code, signal }));
  });
  try {
    writeFileSync(join(w, 'run.sh'), 'perl -e \'$SIG{TERM}="IGNORE"; open(F, ">", "$ENV{W}/descendant.pid") or die $!; print F "$$"; close F; while (1) { sleep 1 }\' &\nwhile [ ! -s "$W/descendant.pid" ]; do sleep 0.01; done\nkill -KILL "$PPID"\nwait\n');
    const started = Date.now();
    supervisor.stdin.end(remoteSupervisorScript(policy.wall_limit_seconds, timing));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([closed, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('output pipe did not close within policy bound')), policy.wall_limit_seconds * 1000); })]);
      expect(result).toEqual({ code: 125, signal: null });
      expect(Date.now() - started).toBeLessThan(policy.wall_limit_seconds * 1000);
      expect(existsSync(join(w, 'supervisor-infra'))).toBe(true);
      descendant = Number(readFileSync(join(w, 'descendant.pid'), 'utf8'));
      const ps = spawnSync('/bin/ps', ['-p', String(descendant), '-o', 'stat='], { encoding: 'utf8' });
      expect(ps.status !== 0 || ps.stdout.trim().startsWith('Z')).toBe(true);
    } finally { if (timer) clearTimeout(timer); }
  } finally {
    if (!descendant && existsSync(join(w, 'descendant.pid'))) descendant = Number(readFileSync(join(w, 'descendant.pid'), 'utf8'));
    if (descendant > 1) { try { process.kill(descendant, 'SIGKILL'); } catch {} }
    if (supervisor.exitCode === null && supervisor.signalCode === null) supervisor.kill('SIGKILL');
    rmSync(w, { recursive: true, force: true });
  }
}, policy.watchdog_ms + 1000);
