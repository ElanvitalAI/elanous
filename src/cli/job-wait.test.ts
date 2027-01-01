import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { registerJobCommands } from '../kit/gate-desk/cli.js';
import { waitForJobs } from './job-wait.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'job-wait-')); dirs.push(root);
  const dir = join(root, 'jobs'); mkdirSync(dir);
  const write = (key: string, status: string) => {
    const tmp = join(dir, `${key}.tmp`);
    writeFileSync(tmp, JSON.stringify({ key, status })); renameSync(tmp, join(dir, `${key}.json`));
  };
  return { root, dir, write };
}

test('three jobs wake on atomic updates and both independent waiters return', async () => {
  const f = fixture();
  for (const key of ['a', 'b', 'c']) f.write(key, 'running');
  const first = waitForJobs(f.root, ['a', 'b', 'c'], 2000);
  const second = waitForJobs(f.root, ['a', 'b', 'c'], 2000);
  f.write('a', 'done'); f.write('b', 'failed'); f.write('c', 'cancelled');
  const at = performance.now();
  const [one, two] = await Promise.all([first, second]);
  expect(performance.now() - at).toBeLessThan(1000);
  expect(one?.map(x => x.status)).toEqual(['done', 'failed', 'cancelled']);
  expect(two?.map(x => x.status)).toEqual(['done', 'failed', 'cancelled']);
  expect((await waitForJobs(f.root, ['a', 'b', 'c'], 100))?.length).toBe(3);
});

test('CLI timeout returns 75 without changing the ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-wait-cli-')); dirs.push(root);
  const dir = join(root, 'gate-desk', 'jobs'); mkdirSync(dir, { recursive: true });
  const path = join(dir, 'a.json'); const content = JSON.stringify({ key: 'a', status: 'running' }); writeFileSync(path, content);
  const old = process.env.ELANOUS_STATE_DIR; const oldCode = process.exitCode;
  process.env.ELANOUS_STATE_DIR = root; process.exitCode = 0;
  try {
    const p = new Command(); registerJobCommands(p);
    await p.parseAsync(['node', 'eln', 'job', 'wait', 'a', '--timeout', '0.02']);
    expect(process.exitCode).toBe(75);
    expect(await Bun.file(path).text()).toBe(content);
  } finally { if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; process.exitCode = oldCode ?? 0; }
});

test.skipIf(process.platform !== 'linux')('real CLI sleeps without children and responds to three atomic updates', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-wait-real-')); dirs.push(root);
  const dir = join(root, 'gate-desk', 'jobs'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'config.json'), '{}');
  const write = (key: string, status: string) => {
    const tmp = join(dir, `${key}.tmp`); writeFileSync(tmp, JSON.stringify({ key, status, kind: 'test', attempt: 1, by: 'test', ...(status === 'done' ? { result: { rc: 0 } } : {}) }));
    renameSync(tmp, join(dir, `${key}.json`));
  };
  for (const key of ['a', 'b', 'c']) write(key, 'running');
  const ticksPerSecond = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim());
  if (!Number.isFinite(ticksPerSecond) || ticksPerSecond <= 0) throw new Error('cannot determine CPU tick rate');
  const controller = new AbortController();
  let reportPid!: (pid: number) => void;
  const pidReady = new Promise<number>(resolve => { reportPid = resolve; });
  const run = simCli(['--config-dir', root, 'job', 'wait', 'a', 'b', 'c', '--timeout', '80', '--json'], { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['job', 'wait']], timeoutMs: 90000, signal: controller.signal, onSpawn: reportPid });
  const pid = await Promise.race([pidReady, run.then(() => { throw new Error('CLI exited before spawn'); })]);
  const inode = statSync(dir, { bigint: true }).ino;
  const hasWatch = () => { try { return readdirSync(`/proc/${pid}/fd`).some(fd => { try { return readlinkSync(`/proc/${pid}/fd/${fd}`).includes('inotify') && readFileSync(`/proc/${pid}/fdinfo/${fd}`, 'utf8').split('\n').some(line => { const match = /\bino:([0-9a-f]+)/.exec(line); return match !== null && BigInt(`0x${match[1]}`) === inode; }); } catch { return false; } }); } catch { return false; } };
  const cpu = () => { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' '); return Number(stat[11]) + Number(stat[12]); };
  try {
    const deadline = Date.now() + 15000;
    while (!hasWatch() && Date.now() < deadline) await Bun.sleep(20);
    if (!hasWatch()) throw new Error('CLI did not install the ledger watch');
    await Bun.sleep(10000); // allow CLI startup and deferred initialization to settle
    const before = cpu(); const start = performance.now();
    let childrenSeen = false;
    while (performance.now() - start < 20000) {
      childrenSeen ||= readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim() !== '';
      await Bun.sleep(100);
    }
    const elapsed = performance.now() - start;
    const ticks = cpu() - before;
    expect(ticks / ticksPerSecond / (elapsed / 1000)).toBeLessThan(0.01);
    expect(childrenSeen).toBe(false);
    const changed = performance.now();
    write('a', 'done'); write('b', 'done'); write('c', 'done');
    const result = await run;
    expect(performance.now() - changed).toBeLessThan(1000);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout).map((row: { status: string }) => row.status)).toEqual(['done', 'done', 'done']);
  } finally { controller.abort(); await run; }
}, 60000);

test.skipIf(process.platform !== 'linux')('separate CLI waiters survive interruption and a restarted waiter sees the same update', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-wait-restart-')); dirs.push(root);
  const dir = join(root, 'gate-desk', 'jobs'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'config.json'), '{}');
  const path = join(dir, 'a.json');
  const running = JSON.stringify({ key: 'a', status: 'running' });
  writeFileSync(path, running);
  const inode = statSync(dir, { bigint: true }).ino;
  const controllers: AbortController[] = [];
  const runs: ReturnType<typeof simCli>[] = [];
  function start() {
    const controller = new AbortController(); controllers.push(controller);
    let reportPid!: (pid: number) => void;
    const pid = new Promise<number>(resolve => { reportPid = resolve; });
    const run = simCli(['--config-dir', root, 'job', 'wait', 'a', '--timeout', '45', '--json'], {
      mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['job', 'wait']], timeoutMs: 50000,
      signal: controller.signal, onSpawn: reportPid,
    });
    runs.push(run);
    return { controller, pid, run };
  }
  async function watchReady(pid: number) {
    const watching = () => { try { return readdirSync(`/proc/${pid}/fd`).some(fd => { try {
      return readlinkSync(`/proc/${pid}/fd/${fd}`).includes('inotify') && readFileSync(`/proc/${pid}/fdinfo/${fd}`, 'utf8').split('\n').some(line => {
        const match = /\bino:([0-9a-f]+)/.exec(line); return match !== null && BigInt(`0x${match[1]}`) === inode;
      });
    } catch { return false; } }); } catch { return false; } };
    const deadline = Date.now() + 20000;
    while (!watching() && Date.now() < deadline) await Bun.sleep(20);
    expect(watching()).toBe(true);
  }
  try {
    const first = start(); const second = start();
    await Promise.all([first.pid.then(watchReady), second.pid.then(watchReady)]);
    first.controller.abort();
    const interrupted = await first.run;
    expect(interrupted.exitCode).not.toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(running);
    const restarted = start(); await restarted.pid.then(watchReady);
    const complete = JSON.stringify({ key: 'a', status: 'done', result: { rc: 0 } });
    const tmp = join(dir, 'a.tmp'); writeFileSync(tmp, complete); renameSync(tmp, path);
    const results = await Promise.all([second.run, restarted.run]);
    for (const result of results) {
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout).map((row: { status: string }) => row.status)).toEqual(['done']);
    }
    expect(readFileSync(path, 'utf8')).toBe(complete);
  } finally {
    controllers.forEach(controller => controller.abort());
    await Promise.all(runs);
  }
}, 60000);

test('real CLI exits 75 on timeout and leaves the ledger intact', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-wait-timeout-')); dirs.push(root);
  const dir = join(root, 'gate-desk', 'jobs'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'config.json'), '{}');
  const path = join(dir, 'a.json'); const row = JSON.stringify({ key: 'a', status: 'running' }); writeFileSync(path, row);
  const result = await simCli(['--config-dir', root, 'job', 'wait', 'a', '--timeout', '0.05'], { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['job', 'wait']], timeoutMs: 30000 });
  expect(result.exitCode).toBe(75);
  expect(result.stderr).toContain('job wait: timeout');
  expect(readFileSync(path, 'utf8')).toBe(row);
}, 30000);

test('real CLI refuses a broken ledger with one reason and no state change', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-wait-broken-')); dirs.push(root);
  const dir = join(root, 'gate-desk', 'jobs'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'config.json'), '{}');
  const path = join(dir, 'a.json'); const row = '{\n"key": "a",\ninvalid\n}'; writeFileSync(path, row);
  const result = await simCli(['--config-dir', root, 'job', 'wait', 'a', '--timeout', '0.05'], { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['job', 'wait']], timeoutMs: 30000 });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toMatch(/^job wait: [^\r\n]+\n$/);
  expect(readFileSync(path, 'utf8')).toBe(row);
  expect(readdirSync(dir)).toEqual(['a.json']);
  const missing = await simCli(['--config-dir', root, 'job', 'wait', 'missing', '--timeout', '0.05'], { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['job', 'wait']], timeoutMs: 30000 });
  expect(missing.exitCode).toBe(1);
  expect(missing.stdout).toBe('');
  expect(missing.stderr).toMatch(/^job wait: [^\r\n]+\n$/);
  expect(readdirSync(dir)).toEqual(['a.json']);
}, 30000);

test('a newline in the ledger path cannot split a refusal into multiple lines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-wait-\n')); dirs.push(root);
  mkdirSync(join(root, 'gate-desk', 'jobs'), { recursive: true });
  const old = process.env.ELANOUS_STATE_DIR; const oldCode = process.exitCode;
  const oldWrite = process.stderr.write;
  let stderr = '';
  process.env.ELANOUS_STATE_DIR = root; process.exitCode = 0;
  try {
    process.stderr.write = ((chunk: string | Uint8Array) => { stderr += String(chunk); return true; }) as typeof process.stderr.write;
    const p = new Command(); registerJobCommands(p);
    await p.parseAsync(['node', 'eln', 'job', 'wait', 'missing', '--timeout', '0.05']);
    expect(process.exitCode).toBe(1);
    expect(stderr).toMatch(/^job wait: [^\r\n]+\n$/);
    expect(readdirSync(join(root, 'gate-desk', 'jobs'))).toEqual([]);
  } finally { process.stderr.write = oldWrite; if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; process.exitCode = oldCode ?? 0; }
});

test('CLI does not report unsuccessful or unmeasured done jobs as success', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-wait-result-')); dirs.push(root);
  const dir = join(root, 'gate-desk', 'jobs'); mkdirSync(dir, { recursive: true });
  const old = process.env.ELANOUS_STATE_DIR; const oldCode = process.exitCode;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    for (const [rc, expected] of [[2, 1], [null, 1], [0, 0]] as const) {
      writeFileSync(join(dir, 'a.json'), JSON.stringify({ key: 'a', status: 'done', kind: 'test', attempt: 1, by: 'test', result: { rc } }));
      process.exitCode = 0;
      const p = new Command(); registerJobCommands(p);
      await p.parseAsync(['node', 'eln', 'job', 'wait', 'a', '--timeout', '1', '--json']);
      expect(process.exitCode).toBe(expected);
    }
  } finally { if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; process.exitCode = oldCode ?? 0; }
});

test('missing, malformed and unknown records reject instead of succeeding', async () => {
  const f = fixture();
  expect(() => waitForJobs(f.root, [], 10)).toThrow();
  await expect(waitForJobs(f.root, ['missing'], 10)).rejects.toThrow();
  writeFileSync(join(f.dir, 'bad.json'), '{');
  await expect(waitForJobs(f.root, ['bad'], 10)).rejects.toThrow();
  f.write('bad', 'unknown');
  await expect(waitForJobs(f.root, ['bad'], 10)).rejects.toThrow();
});
