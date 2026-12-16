import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import { buildOnboardingReport, formatOnboardingReport, type OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import { applyDoctorFixes, planDoctorFixes, type DoctorFixDeps } from '../../../cli/doctor-fix.js';
import { resolvePython } from '../../../python/resolve-python.js';
import type { WindowsPythonRun } from '../../../platform/windows-uv.js';
import type { SimWorldScenario } from '../types.js';

const store = 'C:\\Users\\실습 학생\\AppData\\Local\\Microsoft\\WindowsApps';

function machine(system: boolean, offline: boolean) {
  const home = mkdtempSync(join(tmpdir(), '실습 학생-'));
  try { return exercise(home, system, offline); }
  finally { rmSync(home, { recursive: true, force: true }); }
}

function exercise(home: string, system: boolean, offline: boolean) {
  const root = join(home, '.local', 'share', 'elanous', 'python');
  const venv = join(root, 'venv');
  const python = join(venv, 'Scripts', 'python.exe');
  const uv = join(root, 'uv', '0.12.18', 'uv.exe');
  const path = system ? 'C:\\Python311;' + store : store;
  const env = Object.freeze<OnboardingDeps['env']>({ PATH: path, LANG: system ? 'ko' : 'en' }) as NodeJS.ProcessEnv;
  const files = new Set([store + '\\python.exe']);
  if (system) files.add('C:\\Python311\\python.exe');
  const exists = (p: string) => files.has(p) || (p.startsWith(home) && existsSync(p));
  let installed = false;
  let packages = false;
  let version = '';
  const calls: string[] = [];
  const run: WindowsPythonRun = (cmd, args, child) => {
    calls.push(cmd);
    assert.equal(child.PATH, path);
    const success = { code: 0, stdout: '' };
    if (cmd.endsWith('python.exe') && exists(cmd)) {
      if (args[0] === '--version') return { code: 0, stdout: 'Python ' + version + '\r\n' };
      assert.deepEqual(args.slice(0, 4), ['-I', '-X', 'utf8', '-c']);
      assert.ok(args.includes('pip') && args.includes('pandas'));
      return { code: packages ? 0 : 1, stdout: join(root, 'cpython') + '\r\n' };
    }
    assert.equal(child.UV_PYTHON_INSTALL_DIR, join(root, 'cpython'));
    if (cmd === 'curl.exe') {
      assert.equal(args.at(-1), 'https://github.com/astral-sh/uv/releases/download/0.12.18/uv-x86_64-pc-windows-msvc.zip');
      if (offline) return { code: 1, stdout: '' };
      writeFileSync(args[args.indexOf('-o') + 1]!, 'abc');
    } else if (cmd === 'powershell.exe') {
      assert.match(args.join(' '), /Expand-Archive/);
      assert.doesNotMatch(args.join(' '), /irm|iex|wsl|runas|setx|setenvironmentvariable/i);
      assert.equal(readFileSync(child.UV_ZIP!, 'utf8'), 'abc');
      writeFileSync(join(child.UV_DEST!, 'uv.exe'), 'uv fixture');
    } else {
      assert.equal(cmd, uv);
      assert.ok(exists(uv));
      if (args[0] === '--version') return { code: 0, stdout: 'uv 0.12.18' };
      if (args[0] === 'python') {
        assert.deepEqual(args.slice(1), ['install', '3.12.12', '--no-bin', '--no-registry', '--no-config']);
        installed = true;
      } else if (args[0] === 'venv') {
        const stage = args.at(-2)!;
        assert.ok(installed && args.includes('--managed-python') && args.includes('--relocatable'));
        assert.ok(stage.startsWith(join(root, '.venv-staging-')));
        mkdirSync(join(stage, 'Scripts'), { recursive: true });
        writeFileSync(join(stage, 'Scripts', 'python.exe'), 'managed');
        version = args[args.indexOf('--python') + 1]!;
      } else {
        assert.deepEqual(args.slice(0, 5), ['pip', 'install', '--python', python, '-r']);
        assert.ok(exists(python) && args[5]?.endsWith('requirements-python.txt') && args.includes('pip', 1));
        packages = true;
      }
    }
    return success;
  };
  const probe = { platform: 'win32', home, env, exists, run: (cmd, args) =>
    cmd.toLowerCase().includes('python') ? run(cmd, args, env) : null } satisfies OnboardingDeps;
  const fixes: DoctorFixDeps = { env, home, exists, readdir: () => [], keyNames: [], runWindowsPython: run,
    // Substitute only the digest of the three-byte download at the filesystem boundary.
    readFile: file => readFileSync(file, 'utf8').replace(/sha256: [a-f0-9]+/,
      'sha256: ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'),
    readiness: { platform: 'win32', pythonEnv: system ? { status: 'fixable', evidence: 'python 3.11' } : { status: 'manual', evidence: 'no python.exe found' } } };
  const report = () => buildOnboardingReport(probe, { tools: [], pathDirs: [] });
  const row = () => {
    const rows = report().env.filter(r => r.id === 'python');
    assert.equal(rows.length, 1, 'expected one Windows Python row');
    return rows[0]!;
  };
  const plan = () => planDoctorFixes(fixes).items.filter(i => i.id.startsWith('python'));
  assert.equal(row().status, 'fixable');
  assert.equal(row().admin, false);
  assert.equal(row().fix, 'eln doctor --fix --yes');
  assert.equal(resolvePython({ ...probe, managedOnly: true, readdir: () => [], probePath: () => assert.fail('system Python probe') }), null);
  assert.deepEqual(plan().map(i => [i.id, i.status]), [['python-managed', 'fixable']]);
  assert.match(plan()[0]!.action, /3\.12\.12/);
  assert.doesNotMatch(plan()[0]!.action, /wsl|sudo|runas/i);
  assert.deepEqual(calls, []);
  if (system) {
    mkdirSync(dirname(python), { recursive: true });
    writeFileSync(join(venv, '.elanous-managed'), '3.11.9');
    writeFileSync(python, 'old');
    version = '3.11.9';
    assert.equal(row().status, 'fixable');
    assert.match(row().value, /3\.11\.9/);
  }
  const result = applyDoctorFixes(fixes, true, new Set(['python-managed']));
  const item = result.items.find(i => i.id === 'python-managed');
  assert.equal(env.PATH, path);
  if (offline) {
    assert.equal(item?.result, 'failed');
    assert.match(item?.reason ?? '', /Check your connection and retry — eln doctor --fix --yes$/);
    assert.equal(row().status, 'fixable');
    assert.deepEqual(calls, ['curl.exe']);
  } else {
    assert.equal(item?.result, 'fixed', item?.reason);
    assert.deepEqual(calls.filter(cmd => cmd !== python).slice(0, 3), ['curl.exe', 'powershell.exe', uv]);
    assert.equal(run(python, ['--version'], env)?.stdout.trim(), 'Python 3.12.12');
    assert.equal(row().status, 'ok');
    assert.match(row().value, system ? /깨끗함/ : /ready/);
    assert.equal(resolvePython(probe)?.path, python);
    assert.deepEqual(plan(), []);
    packages = false;
    assert.equal(row().status, 'fixable');
    calls.length = 0;
    const retry = applyDoctorFixes(fixes, true, new Set(['python-managed']));
    assert.equal(retry.items.find(i => i.id === 'python-managed')?.result, 'fixed');
    assert.deepEqual(calls.filter(cmd => cmd !== python), [uv, uv]);
    assert.equal(row().status, 'ok');
  }
  return formatOnboardingReport(report()).find(line => line.includes('python:'));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOCTOR-PYTHON',
  title: 'Windows native Python repair with only a Store alias or an existing Python 3.11',
  async run(ctx) {
    ctx.recorder.event('doctor.python', { store: machine(false, false), system: machine(true, false), offline: machine(false, true) });
    for (const platform of ['darwin', 'linux'] as const) {
      const path = '/home/student/.local/share/elanous/python/venv/bin/python';
      assert.equal(resolvePython({ platform, home: '/home/student', env: {} as NodeJS.ProcessEnv, exists: p => p === path })?.path, path);
    }
    return { ok: true };
  },
}];
