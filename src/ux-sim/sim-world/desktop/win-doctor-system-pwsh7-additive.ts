// WIN-DOCTOR-SYSTEM-PWSH7-ADDITIVE — test universe: a fake clean Windows user (winget · user PATH · system pwsh probes · the
// Elanous-owned runtime's download/unzip/signature backend) drives the REAL doctor report (buildOnboardingReport), the REAL `--fix`
// loop (settleOnboardingFixes ⊕ liveOnboardingFixRunner) and the REAL `doctor --add powershell-7` entry. No Windows process runs and
// nothing is written outside ctx.universeRoot (Windows paths are strings only).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { parse } from 'yaml';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import {
  buildOnboardingReport, liveOnboardingFixRunner, loadOnboardingPolicy, settleOnboardingFixes,
  type OnboardingDeps, type OnboardingPolicy,
} from '../../../cli/doctor-onboarding.js';
import { installPwshRuntime, pwshRuntimeDoctor, pwshRuntimeLock, PWSH_RUNTIME_FIX_LINE, type PwshRuntimeDeps } from '../../../platform/win-pwsh-runtime.js';
import { pythonFixLine } from '../../../platform/windows-uv.js';
import type { SimWorldScenario } from '../types.js';

const MS = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
const LOCAL = 'C:\\Users\\elan\\AppData\\Local';
const SYSTEM7 = `${LOCAL}\\Programs\\PowerShell\\7\\pwsh.exe`;
const LEGACY = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
/** A line that installs the system-wide PowerShell 7 (the winget MSIX or the ZIP into Programs\PowerShell\7). */
const SYSTEM7_LINE = /--id Microsoft\.PowerShell\b|Expand-Archive/;

type Runtime = 'ok' | 'missing' | 'needs-os-baseline' | 'needs-app-folder' | 'none';

/** One clean Windows user. `runtime` = the Elanous-owned PowerShell 7 state before doctor; `system7` = already installed. */
function machine(root: string, seed: number, runtime: Runtime, opts: { system7?: boolean; winget?: boolean } = {}) {
  const zip = Buffer.from(`official PowerShell ZIP fixture · seed ${seed}`);
  const raw = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/win-pwsh-runtime.lock.yaml'), 'utf8'));
  const digest = createHash('sha256').update(zip).digest('hex');
  const lock = pwshRuntimeLock({ ...raw, arch: { x64: { ...raw.arch.x64, sha256: digest }, arm64: { ...raw.arch.arm64, sha256: digest } } });
  const state = { system7: opts.system7 === true, userPath: 'C:\\Windows\\System32;%LOCALAPPDATA%\\Microsoft\\WindowsApps', lines: [] as string[] };
  const env = { NODE_ENV: 'test' as const, SystemRoot: 'C:\\Windows', PROCESSOR_ARCHITECTURE: 'AMD64', LANG: 'en_US.UTF-8',
    ...(runtime === 'needs-app-folder' ? {} : { LOCALAPPDATA: LOCAL }) };
  const runtimeRoot = join(root, 'pwsh');
  const runtimeDeps: PwshRuntimeDeps = {
    root: runtimeRoot, arch: 'x64', lock, now: () => new Date('2026-12-18T00:00:00Z'),
    baseline: () => runtime === 'needs-os-baseline' ? { ok: false, missing: '.NET Framework release 461808 < 528040 (4.8)' } : { ok: true },
    download: (_url, file) => { writeFileSync(file, zip); return true; },
    extract: (_zip, dir) => {
      for (const f of lock.coreFiles) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), `${f} · seed ${seed}`); }
      return true;
    },
    signatures: files => files.map(() => ({ status: 'Valid', subject: MS })),
  };
  if (runtime === 'ok') assert.equal(installPwshRuntime(runtimeDeps).status, 'ok');
  const deps: OnboardingDeps = {
    platform: 'win32', env, home: 'C:\\Users\\elan', exists: () => false,
    run(file, args) {
      if (file === 'where' && args[0] === 'winget') return opts.winget === false ? { code: 1, stdout: '' } : { code: 0, stdout: 'C:\\winget.exe' };
      if (file === 'where' && args[0] === 'pwsh' && state.system7) return { code: 0, stdout: SYSTEM7 };
      if (file === SYSTEM7 && state.system7) return { code: 0, stdout: '7.5.2' };
      return null;
    },
    ...(runtime === 'none' ? {} : { pwshRuntime: () => pwshRuntimeDoctor(env, {
      ...(runtime === 'needs-app-folder' ? {} : { root: runtimeRoot }), arch: 'x64', lock, baseline: runtimeDeps.baseline }) }),
  };
  // Every child goes through this backend: `cmd /c <line>` is recorded (and the system-7 lines change the machine), version probes
  // answer only for an installed system 7. The pwsh-runtime line runs in process against runtimeDeps.
  const live = liveOnboardingFixRunner('win32', env, (file, args) => {
    if (file !== 'cmd') return file === SYSTEM7 && state.system7 ? { status: 0, stdout: '7.5.2' } : { status: null };
    const line = args[3]!;
    state.lines.push(line);
    if (/winget install --id Microsoft\.PowerShell\b/.test(line)) state.system7 = true;
    if (/Expand-Archive/.test(line) && /SetEnvironmentVariable\('Path'/.test(line)) {
      state.system7 = true;
      state.userPath = `${LOCAL}\\Programs\\PowerShell\\7;${state.userPath}`;
    }
    return { status: 0 };
  }, () => runtimeDeps);
  // The Python line is repaired in process against this host's real home (windowsPython · homedir()) — not this scene's subject and
  // never run on the Mac: recorded as done.
  const runner: typeof live = (line, step) => {
    if (line !== pythonFixLine) return live(line, step);
    state.lines.push(line);
    return { code: 0, output: 'python: sim' };
  };
  return { env, deps, runner, state };
}

/** The real `doctor --onboarding --fix --yes` loop (no administrator runner — those lines wait, as over a remote session). */
function fix(m: ReturnType<typeof machine>, policy?: OnboardingPolicy) {
  return settleOnboardingFixes(m.deps, m.runner, { adminUnavailable: 'sim', ...(policy ? { policy } : {}) });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOCTOR-SYSTEM-PWSH7-ADDITIVE',
  title: 'doctor --fix leaves the system-wide PowerShell 7 to the person once the Elanous-owned runtime is there (additive)',
  async run(ctx) {
    const policy = loadOnboardingPolicy();
    assert.equal(policy.tools.find(t => t.id === 'powershell-7')?.additiveWhen, 'pwsh-runtime', 'policy: powershell-7 is additive');

    // 1) clean user · runtime missing → this --fix unpacks it in process · the system 7 is NOT installed · user PATH unchanged.
    for (const runtime of ['missing', 'ok'] as const) {
      const m = machine(join(ctx.universeRoot, `clean-${runtime}`), ctx.seed, runtime);
      const pathBefore = m.state.userPath;
      const before = buildOnboardingReport(m.deps, policy);
      const row = before.tools.find(t => t.tool === 'powershell-7')!;
      assert.equal(row.status, 'info');
      assert.equal(row.optional, true);
      assert.equal(row.fix, undefined);
      assert.match(row.human ?? '', /elanous doctor --add powershell-7/);
      const result = fix(m);
      const ids = result.ran.map(r => r.id);
      assert.ok(!ids.includes('powershell-7'), `${runtime}: powershell-7 never runs by default (${ids.join(',')})`);
      assert.deepEqual(m.state.lines.filter(l => SYSTEM7_LINE.test(l)), [], `${runtime}: no system-wide PowerShell 7 line spawned`);
      assert.equal(m.state.system7, false);
      assert.equal(m.state.userPath, pathBefore, `${runtime}: user PATH before = after`);
      assert.equal(ids.includes('pwsh-runtime'), runtime === 'missing', 'the runtime line runs only when needed');
      assert.equal(result.report.env.find(e => e.id === 'pwsh-runtime')?.status, 'ok');
      assert.equal(result.report.tools.find(t => t.tool === 'powershell-7')?.status, 'info');
      ctx.recorder.event('doctor.system-pwsh7.additive', { runtime, ran: ids, system7: false });
    }

    // 2) an installed system 7 is reported as is (ok · its path) — no line touches it.
    {
      const m = machine(join(ctx.universeRoot, 'has-system7'), ctx.seed, 'ok', { system7: true });
      const row = buildOnboardingReport(m.deps, policy).tools.find(t => t.tool === 'powershell-7')!;
      assert.equal(row.status, 'ok');
      assert.equal(row.path, SYSTEM7);
      fix(m);
      assert.deepEqual(m.state.lines.filter(l => SYSTEM7_LINE.test(l)), []);
      ctx.recorder.event('doctor.system-pwsh7.kept', { path: 'user-scope system 7' });
    }

    // 3) runtime not ok and not repairable here (below the floor · no app folder) → still no system-wide install: the runtime row is
    //    the person's step and the other fix lines run on Windows PowerShell 5.1 (full path).
    for (const runtime of ['needs-os-baseline', 'needs-app-folder'] as const) {
      const m = machine(join(ctx.universeRoot, `dead-end-${runtime}`), ctx.seed, runtime);
      const report = buildOnboardingReport(m.deps, policy);
      assert.equal(report.env.find(e => e.id === 'pwsh-runtime')?.status, 'human');
      assert.equal(report.tools.find(t => t.tool === 'powershell-7')?.status, 'info');
      const result = fix(m);
      assert.ok(!result.ran.some(r => r.id === 'powershell-7'));
      assert.deepEqual(m.state.lines.filter(l => SYSTEM7_LINE.test(l)), [], `${runtime}: no system-wide PowerShell 7 line`);
      const shells = m.state.lines.filter(l => /^""[^"]+\\(?:powershell|pwsh)\.exe"/i.test(l)).map(l => l.slice(2, l.indexOf('"', 2)));
      assert.ok(shells.length > 0 && shells.every(s => s === LEGACY), `${runtime}: other lines run on 5.1 (${shells.join(',')})`);
      ctx.recorder.event('doctor.system-pwsh7.dead-end', { runtime, shell: '5.1' });
    }

    // 4) the person chooses it: `elanous doctor --add powershell-7 --json` (real CLI entry) → the winget line, then the ZIP fallback
    //    when winget is missing — only this row runs.
    for (const winget of [true, false]) {
      const m = machine(join(ctx.universeRoot, `add-${winget ? 'winget' : 'zip'}`), ctx.seed, 'ok', { winget });
      const out: string[] = [];
      let code = 0;
      const program = new Command().exitOverride();
      registerDoctorCommand(program, { out: { log: async (v: string) => { out.push(v); } }, err: { error: (v: string) => { out.push(v); } },
        setExitCode: (c: number) => { code = c; }, onboardingDeps: m.deps, onboardingFixRunner: m.runner } as never);
      await program.parseAsync(['node', 'eln', 'doctor', '--add', 'powershell-7', '--json']);
      const res = JSON.parse(out.join('\n')) as { status: string; path: string; ran: { id: string; line: string; code: number }[] };
      assert.equal(code, 0);
      assert.equal(res.status, 'ok');
      assert.equal(res.path, SYSTEM7);
      assert.deepEqual(res.ran.map(r => r.id), ['powershell-7'], 'only the chosen row runs');
      assert.equal(m.state.lines.length, 1);
      assert.match(m.state.lines[0]!, winget ? /winget install --id Microsoft\.PowerShell/ : /Expand-Archive/);
      assert.ok(!m.state.lines.includes(PWSH_RUNTIME_FIX_LINE));
      ctx.recorder.event('doctor.system-pwsh7.chosen', { via: winget ? 'winget' : 'zip' });
    }
    {
      const out: string[] = [];
      let code = 0;
      const m = machine(join(ctx.universeRoot, 'add-mac'), ctx.seed, 'ok');
      const program = new Command().exitOverride();
      registerDoctorCommand(program, { out: { log: async (v: string) => { out.push(v); } }, err: { error: (v: string) => { out.push(v); } },
        setExitCode: (c: number) => { code = c; }, onboardingDeps: { ...m.deps, platform: 'darwin' }, onboardingFixRunner: m.runner } as never);
      await program.parseAsync(['node', 'eln', 'doctor', '--add', 'powershell-7']);
      assert.equal(code, 1);
      assert.match(out.join('\n'), /usage: elanous doctor --add powershell-7/);
      assert.deepEqual(m.state.lines, []);
    }

    // 5) the detector: the same clean machine with the old policy (no additive_when) installs the system 7 and writes the user PATH —
    //    the checks above would go RED on that behavior.
    {
      const old = { ...policy, tools: policy.tools.map(t => t.id === 'powershell-7' ? { ...t, additiveWhen: undefined } : t) };
      const m = machine(join(ctx.universeRoot, 'old-policy'), ctx.seed, 'missing', { winget: false });
      const pathBefore = m.state.userPath;
      const result = fix(m, old);
      assert.ok(result.ran.some(r => r.id === 'powershell-7'), 'old policy: powershell-7 runs');
      assert.notEqual(m.state.userPath, pathBefore, 'old policy: the user PATH changes');
      // no runtime row at all (older callers) → unchanged legacy row
      const legacy = machine(join(ctx.universeRoot, 'no-runtime-row'), ctx.seed, 'none');
      assert.equal(buildOnboardingReport(legacy.deps, policy).tools.find(t => t.tool === 'powershell-7')?.status, 'fixable');
      ctx.recorder.event('doctor.system-pwsh7.detector', { oldPolicy: 'installs', noRuntimeRow: 'fixable' });
    }
    return { ok: true };
  },
}];
