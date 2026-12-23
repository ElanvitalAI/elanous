// WIN-DOCTOR-FIX-ROW-ISOLATION — test universe: a clean Windows user (arm64) whose Python fix line meets a locked
// `.venv-staging-*` folder (12-18 mbpo Win11 arm64 · #47716: rmSync EPERM in windows-uv's finally stopped the whole `--fix` before the
// pwsh-runtime line). Drives the REAL `doctor --onboarding --fix --yes` loop (settleOnboardingFixes ⊕ applyOnboardingFixes ⊕
// liveOnboardingFixRunner) — no row function is called directly. The Python line runs the REAL windowsPython().repair() against a home
// inside ctx.universeRoot (uv / python are fakes · the folder lock is an injected remover); every other line goes to a fake `cmd`
// backend and the pwsh-runtime line unpacks a fixture ZIP inside ctx.universeRoot. No Windows path is written; nothing runs in the
// Mac's home. No shadow mode — the same loop the CLI runs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Command } from 'commander';
import { parse } from 'yaml';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { settleOnboardingFixes, liveOnboardingFixRunner, type OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import { pwshRuntimeDoctor, pwshRuntimeLock, PWSH_RUNTIME_FIX_LINE, type PwshRuntimeDeps } from '../../../platform/win-pwsh-runtime.js';
import { lockStage } from '../../../platform/windows-uv-lock.js';
import { windowsPython, type WindowsPythonRun } from '../../../platform/windows-uv.js';
import { elanousVenvDir } from '../../../python/resolve-python.js';
import type { SimWorldScenario } from '../types.js';

const MS = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
const LOCAL = 'C:\\Users\\elan\\AppData\\Local';
const STAGING = '.venv-staging-';

/** One clean arm64 user. `lock` = a scanner holds every staging folder · `venvFails` = uv leaves a half-made venv (as on 12-18). */
export function machine(root: string, seed: number, onVenv?: (stage: string) => void) {
  const zip = Buffer.from(`official PowerShell ZIP fixture · seed ${seed}`);
  const raw = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/win-pwsh-runtime.lock.yaml'), 'utf8'));
  const digest = createHash('sha256').update(zip).digest('hex');
  const lock = pwshRuntimeLock({ ...raw, arch: { x64: { ...raw.arch.x64, sha256: digest }, arm64: { ...raw.arch.arm64, sha256: digest } } });
  const state = { lock: true, venvFails: true, throwRaw: false, uvPresent: true, lockDownload: false, lines: [] as string[], pythonRepairs: 0 };
  const env = { NODE_ENV: 'test' as const, SystemRoot: 'C:\\Windows', PROCESSOR_ARCHITECTURE: 'ARM64', LANG: 'en_US.UTF-8', LOCALAPPDATA: LOCAL };
  const runtimeRoot = join(root, 'pwsh');
  const runtimeDeps: PwshRuntimeDeps = {
    root: runtimeRoot, arch: 'arm64', lock, now: () => new Date('2026-12-18T00:00:00Z'),
    baseline: () => ({ ok: true }),
    download: (_url, file) => { writeFileSync(file, zip); return true; },
    extract: (_zip, dir) => {
      for (const f of lock.coreFiles) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), `${f} · seed ${seed}`); }
      return true;
    },
    signatures: files => files.map(() => ({ status: 'Valid', subject: MS })),
  };

  // The Python host: a posix home inside the universe, fake uv / python, and a remover that fails on staging folders while locked.
  const home = join(root, 'home');
  const pyEnv: NodeJS.ProcessEnv = { NODE_ENV: 'test', LANG: 'en_US.UTF-8', PATH: '' };
  const venv = elanousVenvDir(pyEnv, home, 'darwin');
  mkdirSync(dirname(venv), { recursive: true });
  const isUv = (cmd: string) => cmd.endsWith('uv.exe');
  const run: WindowsPythonRun = (cmd, args) => {
    if (cmd === 'curl.exe') { writeFileSync(args[args.indexOf('-o') + 1]!, 'not the pinned zip'); return { code: 0, stdout: '' }; }
    if (isUv(cmd)) {
      if (args[0] === '--version') return { code: 0, stdout: `uv ${parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/desktop-win-native-fallback.yaml'), 'utf8')).desktop_win_native_fallback.uv.version}` };
      if (args[0] === 'venv') {
        const scripts = join(args.at(-2)!, 'Scripts');
        mkdirSync(scripts, { recursive: true });
        onVenv?.(args.at(-2)!);
        if (state.venvFails) return { code: 1, stdout: '' };
        writeFileSync(join(scripts, 'python.exe'), 'new');
      }
      return { code: 0, stdout: '' };
    }
    if (args[0] === '--version') return { code: 0, stdout: `Python ${readFileSync(join(import.meta.dir, '../../../../.python-version'), 'utf8').trim()}` };
    return { code: 0, stdout: join(dirname(venv), 'cpython') };
  };
  const removeStaging = ((dir: Parameters<typeof rmSync>[0], opts?: Parameters<typeof rmSync>[1]) => {
    if ((state.lock && String(dir).includes(STAGING)) || (state.lockDownload && String(dir).includes('.download-'))) {
      throw Object.assign(new Error(`EPERM: operation not permitted, rm '${String(dir)}'`), { code: 'EPERM', syscall: 'rm' });
    }
    rmSync(dir, opts);
  }) as typeof rmSync;
  const newPython = () => windowsPython({ home, env: pyEnv, exists: p => (state.uvPresent && isUv(p)) || existsSync(p), run, removeStaging });
  const python = () => {
    state.pythonRepairs++;
    const real = newPython();
    // The pre-fix shape (throwRaw): the same EPERM escapes the repair — the runner must still isolate it.
    return state.throwRaw ? { repair: () => removeStaging(join(dirname(venv), `${STAGING}raw`)) as never } : real;
  };

  const deps: OnboardingDeps = {
    platform: 'win32', env, home: 'C:\\Users\\elan', exists: () => false,
    run(file, args) { return file === 'where' && args[0] === 'winget' ? { code: 0, stdout: 'C:\\winget.exe' } : null; },
    pwshRuntime: () => pwshRuntimeDoctor(env, { root: runtimeRoot, arch: 'arm64', lock, baseline: runtimeDeps.baseline }),
  };
  const runner = liveOnboardingFixRunner('win32', env, (file, args) => {
    if (file !== 'cmd') return { status: null };
    state.lines.push(args[3]!);
    return { status: 0 };
  }, () => runtimeDeps, python);
  const staging = () => readdirSync(dirname(venv), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith(STAGING)).map(entry => entry.name).sort();
  /** A same-name folder this run did not make (another worker's · the person's). */
  const plant = (name: string) => {
    const dir = join(dirname(venv), name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'keep.bin'), name);
    return dir;
  };
  return { deps, runner, state, staging, venv, runtimeRoot, plant };
}

const fix = (m: ReturnType<typeof machine>) => settleOnboardingFixes(m.deps, m.runner, { adminUnavailable: 'sim' });
/** The real CLI entry: `doctor --onboarding --fix --yes` in text mode — what the person sees and the exit code the shell gets. */
export async function cli(m: ReturnType<typeof machine>): Promise<{ code: number; text: string }> {
  const out: string[] = [];
  let code = 0;
  const program = new Command().exitOverride();
  registerDoctorCommand(program, { out: { log: async (v: string) => { out.push(v); } }, err: { error: (v: string) => { out.push(v); } },
    setExitCode: (c: number) => { code = c; }, onboardingDeps: m.deps, onboardingFixRunner: m.runner, onboardingAdminRunner: null } as never);
  await program.parseAsync(['node', 'eln', 'doctor', '--onboarding', '--fix', '--yes']);
  return { code, text: out.join('\n') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOCTOR-FIX-ROW-ISOLATION',
  title: 'doctor --onboarding --fix: one line\'s exception (python staging EPERM) fails that line only — pwsh-runtime still runs',
  async run(ctx) {
    const base = ctx.universeRoot || mkdtempSync(join(tmpdir(), 'win-doctor-row-iso-'));
    try {
      // Another worker is paused inside a real repair, after creating its own staging folder.
      // A second command must preserve that folder until the worker finishes.
      {
        const root = join(base, 'worker-overlap');
        const signal = new Int32Array(new SharedArrayBuffer(4));
        const worker = new Worker(new URL('./win-doctor-row-worker.ts', import.meta.url));
        let stageResolve!: (stage: string) => void;
        let finishResolve!: (code: number) => void;
        let rejectWorker!: (reason: Error) => void;
        let rejectFinish!: (reason: Error) => void;
        const staged = new Promise<string>((resolve, reject) => { stageResolve = resolve; rejectWorker = reject; });
        const finished = new Promise<number>((resolve, reject) => { finishResolve = resolve; rejectFinish = reject; });
        worker.onmessage = event => {
          if (event.data.kind === 'staged') stageResolve(event.data.stage);
          if (event.data.kind === 'finished') finishResolve(event.data.code);
        };
        worker.onerror = event => { const error = new Error(event.message); rejectWorker(error); rejectFinish(error); };
        worker.postMessage({ root, seed: ctx.seed, signal: signal.buffer });
        try {
          const stage = await staged;
          const other = machine(root, ctx.seed);
          other.state.lock = false;
          const result = await cli(other);
          assert.equal(result.code, 1, 'the second Python repair fails at uv venv');
          assert.ok(existsSync(join(stage, 'active.bin')), 'another worker’s active staging survives the sweep');
          assert.equal(readFileSync(join(stage, 'active.bin'), 'utf8'), 'active');
          assert.ok(result.text.includes('Skipped locked previous staging residue'), 'the command reports the active staging');
        } finally {
          Atomics.store(signal, 0, 1);
          Atomics.notify(signal, 0);
          try { assert.equal(await finished, 1, 'the first repair finishes with its own failure'); }
          finally { worker.terminate(); }
        }
      }

      // 1) runner isolation: the Python line throws EPERM (the 12-18 shape) → pwsh-runtime still unpacks · python = failed(EPERM) · rc 1.
      {
        const m = machine(join(base, 'raw-throw'), ctx.seed);
        m.state.throwRaw = true;
        let result: ReturnType<typeof fix>;
        try { result = fix(m); } catch (e) { assert.fail(`the Python line's exception stopped --fix: ${(e as Error).message}`); }
        const py = result.ran.filter(r => r.id === 'python');
        const rt = result.ran.find(r => r.id === 'pwsh-runtime');
        assert.equal(m.state.pythonRepairs, 1, 'the failed line ran once (no retry in the same run)');
        assert.equal(py.length, 1);
        assert.ok(rt && result.ran.indexOf(py[0]!) < result.ran.indexOf(rt), 'Python ran before pwsh-runtime');
        assert.equal(py[0]!.code, 1);
        assert.match(py[0]!.error ?? '', /^EPERM: operation not permitted, rm '.*\.venv-staging-raw'$/, 'python row names the cause');
        assert.equal(rt?.code, 0, 'pwsh-runtime ran after the failed line');
        assert.equal(result.report.env.find(e => e.id === 'pwsh-runtime')?.status, 'ok');
        assert.equal(result.exitCode, 1, 'a failed line → rc 1');
        ctx.recorder.event('doctor.fix.row-isolated', { python: 'failed:EPERM', pwshRuntime: 'ok', exitCode: result.exitCode });
      }

      // 2) windows-uv: the same lock inside the real repair → the true step (uv venv) is the result, the lock is a warning · pwsh-runtime ok.
      const m = machine(join(base, 'staging-lock'), ctx.seed);
      {
        const result = fix(m);
        const py = result.ran.filter(r => r.id === 'python');
        assert.equal(py.length, 1);
        assert.equal(py[0]!.code, 1, 'uv venv failed — the real result');
        assert.match(py[0]!.error ?? '', /^uv venv · /, 'cleanup did not mask the failed step');
        assert.match(py[0]!.warning ?? '', /\.venv-staging-\S+ \(EPERM\).*delete it by hand later/, 'the leftover is a warning');
        assert.ok(py[0]!.warning!.includes(`${join(dirname(m.venv), STAGING)}`), 'the warning names the full path');
        assert.equal(result.ran.find(r => r.id === 'pwsh-runtime')?.code, 0);
        assert.ok(result.ran.some(r => r.line === PWSH_RUNTIME_FIX_LINE));
        assert.equal(result.exitCode, 1);
        assert.equal(m.staging().length, 1, 'one staging folder left behind');
        ctx.recorder.event('doctor.fix.staging-warning', { python: 'failed:uv venv', warning: 'EPERM', leftover: m.staging().length });
      }
      // 3) The next run can reclaim the released stage with its lock marker. An unmarked sibling is never ours.
      {
        const earlier = join(dirname(m.venv), m.staging()[0]!);
        assert.ok(existsSync(earlier + '.lock'));
        const other = m.plant(`${STAGING}other`);
        m.state.lock = false;
        m.state.venvFails = false;
        const result = fix(m);
        const py = result.ran.find(r => r.id === 'python');
        assert.equal(py?.code, 0);
        assert.equal(py?.warning, undefined, 'own staging removed cleanly');
        assert.deepEqual(m.staging(), [basename(other)], 'only the unmarked folder remains');
        assert.ok(!existsSync(earlier + '.lock'), 'released lock marker removed with the stage');
        assert.equal(readFileSync(join(other, 'keep.bin'), 'utf8'), basename(other), 'unmarked folder kept byte for byte');
        assert.ok(existsSync(join(m.venv, '.elanous-managed')));
        assert.ok(!result.ran.some(r => r.id === 'pwsh-runtime'), 'pwsh-runtime already ok — not rerun');
        assert.equal(result.exitCode, 0);
        ctx.recorder.event('doctor.fix.staging-untouched', { python: 'ok', kept: m.staging().length });
      }
      // 3b) Another worker's active staging folder (with an exclusive `.lock` held) must be preserved by sweep(), not deleted.
      {
        const w = machine(join(base, 'active-worker'), ctx.seed);
        w.state.lock = false;
        w.state.venvFails = false;
        const active = w.plant(`${STAGING}worker`);
        const releaseActive = lockStage(active, true);
        assert.ok(releaseActive, 'active worker holds exclusive staging lock');
        try {
          const result = fix(w);
          const py = result.ran.find(r => r.id === 'python');
          assert.equal(py?.code, 0, 'current repair succeeds while another worker is active');
          assert.ok(existsSync(active), 'active worker staging folder is preserved');
          assert.ok(existsSync(`${active}.lock`), 'active worker lock file is preserved');
          assert.equal(readFileSync(join(active, 'keep.bin'), 'utf8'), basename(active), 'active worker staging kept byte for byte');
          assert.match(py?.warning ?? '', /Skipped locked previous staging residue:/, 'sweep reports skipped active staging');
          assert.ok(py?.warning?.includes(active), 'warning names the full path of the active staging folder');
          ctx.recorder.event('doctor.fix.active-worker-preserved', { python: 'ok', preserved: true });
        } finally {
          releaseActive();
        }
      }
      // 4) the uv download folder: a lock on it keeps the real result (SHA mismatch) and names the folder in the warning.
      {
        const d = machine(join(base, 'download-lock'), ctx.seed);
        d.state.uvPresent = false;
        d.state.lock = false;
        d.state.lockDownload = true;
        const py = fix(d).ran.find(r => r.id === 'python');
        assert.equal(py?.code, 1);
        assert.match(py?.error ?? '', /^uv\.zip SHA-256 · /);
        assert.match(py?.warning ?? '', /download folder \S+\.download-\S+ \(EPERM\)/, 'download leftover named with its cause');
        assert.ok(py?.warning?.includes(`download folder ${join(dirname(d.venv), 'uv')}`), 'download leftover named by full path');
        ctx.recorder.event('doctor.fix.download-warning', { warning: 'EPERM' });
      }
      // 5) A successful repair stays successful even if the staging cleanup reports EPERM.
      {
        const success = machine(join(base, 'warning-only'), ctx.seed);
        success.state.venvFails = false;
        const result = fix(success);
        const py = result.ran.find(r => r.id === 'python');
        assert.equal(py?.code, 0);
        assert.equal(py?.error, undefined);
        assert.match(py?.warning ?? '', /\.venv-staging-\S+ \(EPERM\)/);
        assert.equal(result.exitCode, 0);
      }
      // 6) the CLI entry (follow-up): a failed line → the shell gets rc 1, and text mode prints the cause / leftover under its fix line
      //    (12-18 x64: they were only in --events / --json). pwsh-runtime still ran.
      {
        const w = machine(join(base, 'cli-warning'), ctx.seed);
        const res = await cli(w);
        assert.equal(res.code, 1, 'a failed fix line → rc 1 from the CLI');
        assert.match(res.text, /^fix python: exit 1 — .*\n  reason: uv venv · .*\n  warning: .*\.venv-staging-\S+ \(EPERM\)/m, 'text mode: the leftover warning under the python line');
        assert.match(res.text, /^fix pwsh-runtime: ok — /m, 'pwsh-runtime ran');
        const r = machine(join(base, 'cli-reason'), ctx.seed);
        r.state.throwRaw = true;
        const thrown = await cli(r);
        assert.equal(thrown.code, 1);
        assert.match(thrown.text, /^fix python: exit 1 — .*\n  reason: EPERM: operation not permitted, rm '.*\.venv-staging-raw'$/m, 'text mode: the cause under the python line');
        r.state.throwRaw = false;
        r.state.lock = false;
        r.state.venvFails = false;
        const clean = await cli(r);
        assert.equal(clean.code, 0, 'every line ok → rc 0');
        assert.doesNotMatch(clean.text, /^ {2}(reason|warning): /m);
        ctx.recorder.event('doctor.fix.cli-rc-text', { rc: res.code, warning: true, reason: true, clean: clean.code });
      }
      // 7) nothing outside the universe: the venv and the runtime live under it; the Windows-looking lines were only recorded.
      for (const p of [m.venv, m.runtimeRoot]) assert.ok(p.startsWith(base), `${p} inside the universe`);
      assert.ok(m.state.lines.every(l => typeof l === 'string'));
      return { ok: true };
    } finally {
      if (!ctx.universeRoot) rmSync(base, { recursive: true, force: true });
    }
  },
}];
