import { afterEach, expect, test } from 'bun:test';
import { heldFirstInstall, refusedFirstInstall } from '../ux-sim/sim-world/desktop/win-arm-python-walk.js';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { buildOnboardingReport } from '../cli/doctor-onboarding.js';
import { applyDoctorFixes, planDoctorFixes } from '../cli/doctor-fix.js';
import { resolvePython } from '../python/resolve-python.js';
import { windowsPython, type WindowsPythonRun } from './windows-uv.js';
import { lockStage } from './windows-uv-lock.js';

const homes: string[] = [];
afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'student-'));
  homes.push(home);
  const root = join(home, '.local', 'share', 'elanous', 'python');
  const venv = join(root, 'venv');
  const uv = join(root, 'uv', '0.12.18', 'uv.exe');
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', LANG: 'ko', PATH: '', XDG_DATA_HOME: join(home, '.local', 'share') };
  const host = { home, env, exists: existsSync, platform: 'win32' as const };
  const row = () => buildOnboardingReport({ ...host, run: () => null }, { tools: [], pathDirs: [] }).env.find(r => r.id === 'python');
  return { host, row, venv, uv };
}

test('student venv survives doctor fix byte for byte and requires manual action', () => {
  const { host, row, venv } = fixture();
  mkdirSync(venv, { recursive: true });
  const file = join(venv, 'work.bin');
  writeFileSync(file, Buffer.from([0, 255, 10]));
  const digest = () => createHash('sha256').update(readFileSync(file)).digest('hex');
  const before = digest();
  const calls: string[] = [];
  const deps = { ...host, keyNames: [], readiness: { platform: 'win32' as const },
    runWindowsPython: (cmd: string) => { calls.push(cmd); return null; } };
  const result = planDoctorFixes(deps);
  applyDoctorFixes(deps, true, new Set(['python-managed']));
  expect(readdirSync(venv)).toEqual(['work.bin']);
  expect(digest()).toBe(before);
  expect(row()?.status).toBe('manual');
  expect(row()?.value).toContain('옮기거나');
  expect(row()?.fix).toBeUndefined();
  expect(result.manual.find(i => i.id === 'python-env')).toMatchObject({
    status: 'manual', evidence: venv, remedy: `${venv} · 기존 venv를 옮기거나 지운 뒤 다시 실행 — eln doctor --fix --yes`,
  });
  expect(result.items.some(i => i.id === 'python-managed')).toBe(false);
  expect(calls).toEqual([]);
});

test('pinned Windows falls back to system Python except for managed verification', () => {
  const path = 'C:\\Python312\\python.exe';
  const deps = { platform: 'win32' as const, home: 'C:\\student', declared: '3.12.12', env: { NODE_ENV: 'test' as const, PATH: 'C:\\Python312' },
    exists: (p: string) => p === path, readdir: () => [], probePath: () => ({ version: [3, 12, 5] as [number, number, number], missing: [] }) };
  expect(resolvePython(deps)).toEqual({ path, source: 'path' });
  expect(resolvePython({ ...deps, managedOnly: true })).toBeNull();
});

const systemPS = String.raw`D:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`;
for (const [scenario, SystemRoot, shells] of [
  ['empty uv.exe', undefined, ['powershell.exe']],
  ['wrong uv version', 'relative', ['powershell.exe']],
  ['truncated installed uv.exe', undefined, ['powershell.exe']],
  ['SHA mismatch', 'D:\\Windows', []],
  ['PowerShell missing from PATH', 'D:\\Windows', [systemPS]],
  ['partial uv.exe', 'D:\\Windows', [systemPS, 'powershell.exe']],
  ['only pwsh available', 'D:\\Windows', [systemPS, 'powershell.exe', 'pwsh.exe']],
] as const) test(scenario, () => {
  const corrupt = scenario === 'SHA mismatch';
  const { host, row, uv } = fixture();
  mkdirSync(dirname(uv), { recursive: true });
  const truncated = corrupt || scenario === 'truncated installed uv.exe';
  writeFileSync(uv, truncated ? 'partial' : scenario === 'wrong uv version' ? 'old' : '');
  let removedBeforeDownload = false;
  const calls: string[] = [];
  const destinations: string[] = [];
  let failedDirRemoved = false;
  const run: WindowsPythonRun = (cmd, args, child) => {
    calls.push(cmd === uv ? args[0]! : cmd);
    if (cmd === uv && args[0] === '--version') {
      const bytes = readFileSync(uv, 'utf8');
      if (bytes === 'partial') return { code: 1, stdout: '' };
      return bytes ? { code: 0, stdout: bytes === 'old' ? 'uv 0.12.180' : 'uv 0.12.18 (test)' } : null;
    }
    if (cmd === 'curl.exe') {
      removedBeforeDownload = !existsSync(uv);
      writeFileSync(args[args.indexOf('-o') + 1]!, corrupt ? 'bad' : 'abc');
    }
    else if (args.at(-1)?.startsWith('Expand-Archive ') && child.UV_DEST) {
      const dest = child.UV_DEST;
      const exe = join(dest, 'uv.exe');
      if (scenario === 'partial uv.exe') {
        destinations.push(dest);
        if (cmd === systemPS) {
          writeFileSync(exe, 'partial');
          return { code: 1, stdout: '' };
        }
        failedDirRemoved = !existsSync(destinations[0]!);
        if (existsSync(exe)) return { code: 1, stdout: '' };
      }
      if (cmd !== shells.at(-1)) return null;
      writeFileSync(exe, 'verified');
    }
    else return null; // stop at Python installation
    return { code: 0, stdout: '' };
  };
  const readPolicy = (file: string) => readFileSync(file, 'utf8').replace(/sha256: [a-f0-9]+/,
    'sha256: ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'); // SHA-256("abc")
  const result = applyDoctorFixes({
    ...host, env: { ...host.env, SystemRoot }, keyNames: [], readiness: { platform: 'win32' },
    runWindowsPython: run, readFile: readPolicy,
  }, true, new Set(['python-managed']));
  const item = result.items.find(i => i.id === 'python-managed');
  expect(removedBeforeDownload).toBe(true);
  expect(calls).toEqual(corrupt ? ['--version', 'curl.exe'] : ['--version', 'curl.exe', ...shells, '--version', 'python']);
  if (scenario === 'partial uv.exe') {
    expect(destinations).toEqual([join(dirname(destinations[0]!), 'x1'), join(dirname(destinations[0]!), 'x2')]);
    expect(failedDirRemoved).toBe(true);
    expect(readdirSync(dirname(uv))).toEqual(['uv.exe']);
  }
  if (corrupt) {
    expect(item).toMatchObject({ result: 'failed', reason: 'uv.zip SHA-256 · 네트워크 확인 후 다시 실행 — eln doctor --fix --yes' });
    expect(readdirSync(dirname(uv))).toEqual([]);
    expect(row()?.status).toBe('fixable');
  } else expect(readFileSync(uv, 'utf8')).toBe('verified');
});

for (const outcome of ['pip failure', 'inspect failure', 'success'] as const) {
  test(`managed venv replacement: ${outcome}`, () => {
    const { host, venv, uv } = fixture();
    const parent = dirname(venv);
    const packages = join(venv, 'Lib', 'site-packages', 'student');
    mkdirSync(packages, { recursive: true });
    mkdirSync(dirname(uv), { recursive: true });
    writeFileSync(uv, 'uv');
    writeFileSync(join(venv, '.elanous-managed'), '3.11.0');
    writeFileSync(join(venv, 'work.bin'), 'original');
    writeFileSync(join(packages, '__init__.py'), 'original package');
    const backups = () => readdirSync(parent).filter(name => name.startsWith('.venv-backup-'));
    let pipRan = false;
    let backupDuringProbe = false;
    const run: WindowsPythonRun = (cmd, args) => {
      if (cmd === uv) {
        if (args[0] === '--version') return { code: 0, stdout: 'uv 0.12.18' };
        if (args[0] === 'venv') {
          const scripts = join(args.at(-2)!, 'Scripts');
          mkdirSync(scripts);
          writeFileSync(join(scripts, 'python.exe'), 'new');
        }
        if (args[0] === 'pip') {
          pipRan = true;
          if (outcome === 'pip failure') return { code: 1, stdout: '' };
        }
        return { code: 0, stdout: '' };
      }
      if (args[0] === '--version') return { code: 0, stdout: 'Python 3.12.12' };
      if (pipRan) backupDuringProbe = backups().length === 1;
      return { code: pipRan && outcome === 'success' ? 0 : 1, stdout: join(parent, 'cpython') };
    };
    const state = windowsPython({ ...host, run }).repair();
    expect(pipRan).toBe(true);
    expect(backups()).toEqual([]);
    if (outcome === 'success') {
      expect(state.ok).toBe(true);
      expect(backupDuringProbe).toBe(true);
      expect(readFileSync(join(venv, '.elanous-managed'), 'utf8')).toBe('3.12.12');
    } else {
      expect(state.ok).toBe(false);
      expect(readFileSync(join(venv, '.elanous-managed'), 'utf8')).toBe('3.11.0');
      expect(readFileSync(join(venv, 'work.bin'), 'utf8')).toBe('original');
      expect(readFileSync(join(packages, '__init__.py'), 'utf8')).toBe('original package');
      expect(state.value).toContain('기존 환경을 복원했습니다');
    }
  });
}

function lockedFirstInstall() {
  const { host, venv, uv } = fixture();
  const marker = join(venv, '.elanous-managed');
  const residue = join(venv, 'locked.bin');
  mkdirSync(dirname(uv), { recursive: true });
  writeFileSync(uv, 'uv');
  let created = 0;
  let installed = false;
  const run: WindowsPythonRun = (cmd, args) => {
    if (cmd !== uv) {
      if (args[0] === '--version') return { code: 0, stdout: 'Python 3.12.12' };
      return { code: installed ? 0 : 1, stdout: join(dirname(venv), 'cpython') };
    }
    if (args[0] === '--version') return { code: 0, stdout: 'uv 0.12.18' };
    if (args[0] === 'venv') {
      created++;
      const scripts = join(args.at(-2)!, 'Scripts');
      mkdirSync(scripts);
      writeFileSync(join(scripts, 'python.exe'), 'new');
    }
    if (args[0] === 'pip') {
      if (created === 1) {
        writeFileSync(residue, 'locked');
        return { code: 1, stdout: '' };
      }
      installed = true;
    }
    return { code: 0, stdout: '' };
  };
  const first = windowsPython({ ...host, run, removeVenv(dir) {
    rmSync(join(String(dir), '.elanous-managed'));
    throw new Error('EBUSY');
  } }).repair();
  return { first, venv, marker, residue, retry: () => windowsPython({ ...host, run }).repair() };
}

test('locked first install reports the failed step and manual cleanup path', () => {
  const { first, venv, residue } = lockedFirstInstall();
  expect(existsSync(residue)).toBe(true);
  expect(first).toEqual({ ok: false, manual: true, value: `uv pip install · ${venv} 폴더를 지우고 다시 실행` });
});

test('locked first install restores ownership and rebuilds even if python.exe survived', () => {
  const { marker, residue, retry } = lockedFirstInstall();
  expect(existsSync(marker)).toBe(true);
  expect(retry().ok).toBe(true);
  expect(existsSync(residue)).toBe(false);
  expect(readFileSync(marker, 'utf8')).toBe('3.12.12');
});

test('WIN-DOCTOR-FIX-ROW-ISOLATION: a locked staging folder is a warning, not an exception, and a later repair retries cleanup', () => {
  const { host, venv, uv } = fixture();
  const parent = dirname(venv);
  mkdirSync(dirname(uv), { recursive: true });
  writeFileSync(uv, 'uv');
  let venvFails = true;
  const run: WindowsPythonRun = (cmd, args) => {
    if (cmd === uv) {
      if (args[0] === '--version') return { code: 0, stdout: 'uv 0.12.18' };
      if (args[0] === 'venv') {
        const active = args.at(-2)!;
        expect(existsSync(active + '.lock')).toBe(true);
        const competing: WindowsPythonRun = (exe, argv) => exe === uv && argv[0] === '--version'
          ? { code: 0, stdout: 'uv 0.12.18' } : null;
        windowsPython({ ...host, run: competing }).repair();
        expect(existsSync(active)).toBe(true);
        // uv leaves a half-made folder behind when it fails (12-18 arm64: Scripts\python.exe held by a scanner)
        mkdirSync(join(args.at(-2)!, 'Scripts'), { recursive: true });
        if (venvFails) return { code: 1, stdout: '' };
        writeFileSync(join(args.at(-2)!, 'Scripts', 'python.exe'), 'new');
      }
      return { code: 0, stdout: '' };
    }
    if (args[0] === '--version') return { code: 0, stdout: 'Python 3.12.12' };
    return { code: 0, stdout: join(parent, 'cpython') };
  };
  const staging = () => readdirSync(parent).filter(n => n.startsWith('.venv-staging-'));
  const locked = (dir: Parameters<typeof rmSync>[0], opts?: Parameters<typeof rmSync>[1]) => {
    if (String(dir).includes('.venv-staging-')) {
      rmSync(join(String(dir), 'Scripts'), { recursive: true, force: true });
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    }
    rmSync(dir, opts);
  };
  const first = windowsPython({ ...host, run, removeStaging: locked }).repair();
  expect(first.ok).toBe(false);
  expect(first.value).toContain('uv venv');
  expect(first.warning).toMatch(/^이번 실행의 \S+\.venv-staging-\S+ \(EPERM\) 를 지우지 못함/);
  expect(first.warning).toContain(join(parent, '.venv-staging-'));
  const leftover = staging();
  expect(leftover.length).toBe(2);
  expect(leftover).toContain(leftover.find(name => !name.endsWith('.lock')) + '.lock');
  venvFails = false;
  const second = windowsPython({ ...host, run }).repair();
  expect(second.ok).toBe(true);
  expect(second.warning).toBeUndefined();
  expect(staging()).toEqual([]);
});

test('staging sweep preserves similarly named user data with a sibling lock', () => {
  const { host, venv } = fixture();
  const userData = join(dirname(venv), '.venv-staging-userdata');
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, 'important.txt'), 'user data');
  writeFileSync(`${userData}.lock`, '');
  const impostor = join(dirname(venv), '.venv-staging-impostor');
  mkdirSync(impostor);
  writeFileSync(join(impostor, 'important.txt'), 'other user data');
  writeFileSync(`${impostor}.lock`, '');
  writeFileSync(join(dirname(impostor), `.elanous-staging-owner-${basename(impostor)}`), 'not an owner');
  const repair = windowsPython({ ...host, run: () => null });
  expect(repair.venv).toBe(venv);
  expect(existsSync(userData)).toBe(true);
  expect(existsSync(`${userData}.lock`)).toBe(true);
  expect(readFileSync(join(userData, 'important.txt'), 'utf8')).toBe('user data');
  const result = repair.repair();
  expect(result.warning).toContain(userData);
  expect(result.warning).toContain(impostor);
  expect(readFileSync(join(userData, 'important.txt'), 'utf8')).toBe('user data');
  expect(existsSync(`${userData}.lock`)).toBe(true);
  expect(readFileSync(join(impostor, 'important.txt'), 'utf8')).toBe('other user data');
});

test('staging sweep preserves a stage locked by another worker in the same process', async () => {
  const { host, venv } = fixture();
  const stage = join(dirname(venv), '.venv-staging-thread');
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(dirname(stage), `.elanous-staging-owner-${basename(stage)}`), 'elanous-windows-python-staging-v1');
  writeFileSync(join(stage, 'payload'), 'active worker');
  writeFileSync(`${stage}.lock`, '');
  const file = join(host.home, 'worker.ts');
  writeFileSync(file, `import { parentPort, workerData } from 'node:worker_threads'; import { lockStage } from ${JSON.stringify(join(import.meta.dir, 'windows-uv-lock.ts'))}; const release = lockStage(workerData, false); if (!release) throw new Error('lock failed'); parentPort!.postMessage('ready'); parentPort!.once('message', () => { release(); parentPort!.close(); });`);
  const worker = new Worker(file, { workerData: stage });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('worker lock timed out')), 5000);
      worker.once('error', reject);
      worker.once('message', message => { clearTimeout(timer); message === 'ready' ? resolve() : reject(new Error('worker lock failed')); });
    });
    windowsPython({ ...host, run: () => null }).repair();
    expect(readFileSync(join(stage, 'payload'), 'utf8')).toBe('active worker');
    const exited = new Promise<void>(resolve => worker.once('exit', () => resolve()));
    worker.postMessage('release');
    await exited;
    windowsPython({ ...host, run: () => null }).repair();
    expect(existsSync(stage)).toBe(false);
  } finally {
    await worker.terminate();
  }
});

test('staging sweep recovers after a process dies during partial removal', () => {
  const { host, venv } = fixture();
  const stage = join(dirname(venv), '.venv-staging-interrupted');
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(dirname(stage), `.elanous-staging-owner-${basename(stage)}`), 'elanous-windows-python-staging-v1');
  writeFileSync(join(stage, 'payload'), 'partial');
  writeFileSync(`${stage}.lock`, '');
  const module = join(import.meta.dir, 'windows-uv.ts');
  const script = `import { windowsPython } from ${JSON.stringify(module)}; import { existsSync, readdirSync, rmSync } from 'node:fs'; import { join } from 'node:path'; windowsPython({home:${JSON.stringify(host.home)},env:{NODE_ENV:'test',LANG:'en',PATH:''},exists:existsSync,run:()=>null,removeStaging:(dir)=>{ for (const name of readdirSync(dir)) rmSync(join(dir,name),{recursive:true,force:true}); process.exit(44); }}).repair();`;
  const child = spawnSync(process.execPath, ['-e', script], { timeout: 5000 });
  expect(child.status).toBe(44);
  expect(existsSync(stage)).toBe(true);
  windowsPython({ ...host, run: () => null }).repair();
  expect(existsSync(stage)).toBe(false);
  expect(existsSync(`${stage}.lock`)).toBe(false);
  expect(existsSync(join(dirname(stage), `.elanous-staging-owner-${basename(stage)}`))).toBe(false);
});

test('staging sweep preserves a stage locked by another process until it exits', async () => {
  const { host, venv } = fixture();
  const stage = join(dirname(venv), '.venv-staging-worker');
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(dirname(stage), `.elanous-staging-owner-${basename(stage)}`), 'elanous-windows-python-staging-v1');
  writeFileSync(join(stage, 'payload'), 'active');
  writeFileSync(`${stage}.lock`, '');
  const lockModule = join(import.meta.dir, 'windows-uv-lock.ts');
  const script = `import { lockStage } from ${JSON.stringify(lockModule)}; const release = lockStage(${JSON.stringify(stage)}, false); if (!release) process.exit(2); console.log('ready'); process.stdin.resume(); process.stdin.on('end', () => { release(); process.exit(0); });`;
  const child = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('worker lock timed out')), 5000);
      child.once('error', reject);
      child.once('exit', code => reject(new Error(`worker exited before ready: ${code}`)));
      child.stdout.once('data', data => { clearTimeout(timeout); String(data).includes('ready') ? resolve() : reject(new Error('worker did not acquire lock')); });
    });
    windowsPython({ ...host, run: () => null }).repair();
    expect(readFileSync(join(stage, 'payload'), 'utf8')).toBe('active');
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    child.kill();
    await exited;
    windowsPython({ ...host, run: () => null }).repair();
    expect(existsSync(stage)).toBe(false);
    windowsPython({ ...host, run: () => null }).repair();
    expect(existsSync(stage)).toBe(false);
  } finally {
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
});

test('WIN-DOCTOR-STAGING-SWEEP-LOCK: abandoned staging is swept but an unmarked directory is preserved', () => {
  const { host, venv } = fixture();
  const parent = dirname(venv);
  const abandoned = join(parent, '.venv-staging-abandoned');
  const unmarked = join(parent, '.venv-staging-unmarked');
  mkdirSync(abandoned, { recursive: true });
  mkdirSync(unmarked);
  writeFileSync(join(parent, `.elanous-staging-owner-${basename(abandoned)}`), 'elanous-windows-python-staging-v1');
  writeFileSync(`${abandoned}.lock`, '');
  windowsPython({ ...host, run: () => null }).repair();
  expect(existsSync(abandoned)).toBe(false);
  expect(existsSync(abandoned + '.lock')).toBe(false);
  expect(existsSync(unmarked)).toBe(true);
});

test('WIN-DOCTOR-STAGING-SWEEP-LOCK: repair() preserves staging directory and warns with full path when lockStage() fails in sweep()', () => {
  const { host, venv } = fixture();
  const parent = dirname(venv);
  const locked = join(parent, '.venv-staging-locked');
  mkdirSync(locked, { recursive: true });
  const release = lockStage(locked, true);
  expect(release).toBeDefined();
  try {
    const state = windowsPython({ ...host, run: () => null }).repair();
    expect(existsSync(locked)).toBe(true);
    expect(existsSync(`${locked}.lock`)).toBe(true);
    expect(state.warning).toBeDefined();
    expect(state.warning).toContain(locked);
  } finally {
    release?.();
  }
});

test('WIN-ARM-PYTHON-STEP-WAITS: a folder that is held for a moment after the check is moved when it is let go', heldFirstInstall);
test('WIN-ARM-PYTHON-STEP-WAITS: a refusal that is not a hold fails at once and says why', refusedFirstInstall);
