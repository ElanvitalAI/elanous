// MAC-ONBOARD-CLEAN-USER (OP 12-10) — scene from a fresh standard macOS user on minih (evidence seat-state/OP/evidence/20261210/classroom/minih-clean-*):
//   1. Windows-only notes («untrusted mount point» junction · «sandbox only under WSL2») printed on macOS rows
//   2. after `--fix --yes` installed Claude Code into ~/.local/bin, the doctor said «on PATH» — a new terminal said «command not found»
//      (the doctor read the PATH ensure-bin-path had widened for elanous itself, not the person's)
//   3. the PATH fix line appended to ~/.profile, which macOS zsh never reads
import { describe, expect, test } from 'bun:test';
import { buildOnboardingReport, formatOnboardingReport, liveOnboardingDeps, loadOnboardingPolicy, settleOnboardingFixes, shellProfile, shellProfiles, type OnboardingDeps } from './doctor-onboarding.js';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SHELL_PATH_AT_START } from '../shell-path.js';
import { CANDIDATE_BIN_DIRS } from '../ensure-bin-path.js';

const policy = loadOnboardingPolicy();
const H = '/Users/eln-clean';

function macDeps(files: string[], path: string, onPath: Record<string, string> = {}, shell = '/bin/zsh'): OnboardingDeps {
  return {
    platform: 'darwin', env: { PATH: path, SHELL: shell }, home: H, exists: (p) => files.includes(p),
    run: (cmd, args) => {
      if (cmd === 'sh') { const name = args[1]!.replace('command -v ', ''); return onPath[name] ? { code: 0, stdout: `${onPath[name]}\n` } : { code: 1, stdout: '' }; }
      if (cmd.endsWith('brew') || args[0] === '--version') return { code: 0, stdout: '2.1.341 (Claude Code)\n' };
      return null;
    },
  };
}

describe('macOS clean user — onboarding doctor scene (minih 12-10)', () => {
  test('Windows-only notes are not printed on macOS rows · still shown on Windows', () => {
    const r = buildOnboardingReport(macDeps([], '/usr/bin:/bin'), policy);
    for (const id of ['codex-cli', 'claude-code']) {
      const notes = r.tools.find((t) => t.tool === id)!.notes ?? [];
      expect(notes.join(' ')).not.toMatch(/junction|WSL2/);
    }
    const codex = policy.tools.find((t) => t.id === 'codex-cli')!;
    expect(Array.isArray(codex.notes)).toBe(false);
    expect((codex.notes as Record<string, string[]>).win32!.join(' ')).toContain('junction');
  });

  test('Claude Code installed in ~/.local/bin but the shell PATH lacks it → off PATH · fix line goes to ~/.zshrc (zsh), not ~/.profile', () => {
    const claude = `${H}/.local/bin/claude`;
    const r = buildOnboardingReport(macDeps([claude, `${H}/.local/bin`], `${H}/.local/share/elanous/bin:/usr/bin:/bin`), policy);
    const row = r.tools.find((t) => t.tool === 'claude-code')!;
    expect(row).toMatchObject({ installed: true, onPath: false, status: 'fixable' });
    const exp = `export PATH="${H}/.local/bin:$PATH"`;
    expect(row.fix).toBe(`{ grep -qsF '${exp}' ~/.zshenv || echo '${exp}' >> ~/.zshenv; } && { grep -qsF '${exp}' ~/.zshrc || echo '${exp}' >> ~/.zshrc; }`);
    expect(row.pathDirs).toEqual([`${H}/.local/bin`]);
    const env = r.env.find((e) => e.id === 'path')!;
    expect(env.status).toBe('fixable');
    expect(env.fix).toContain('>> ~/.zshrc');
    expect(env.fix).toContain('>> ~/.zshenv');
  });

  test('shell profile follows the login shell: zsh → ~/.zshrc · macOS bash → ~/.bash_profile · Linux bash → ~/.profile', () => {
    expect(shellProfile({ platform: 'darwin', env: { SHELL: '/bin/zsh' } })).toBe('~/.zshrc');
    expect(shellProfile({ platform: 'darwin', env: {} })).toBe('~/.zshrc');
    expect(shellProfile({ platform: 'darwin', env: { SHELL: '/bin/bash' } })).toBe('~/.bash_profile');
    expect(shellProfile({ platform: 'linux', env: { SHELL: '/bin/bash' } })).toBe('~/.profile');
  });

  test('live deps judge PATH as the process started with it — not the dirs ensure-bin-path appended', () => {
    if (process.platform === 'win32') return;
    const deps = liveOnboardingDeps();
    expect(deps.env.PATH).toBe(SHELL_PATH_AT_START);
    // ensure-bin-path appended its candidates to process.env.PATH; the onboarding view must not have gained any it lacked at start
    const start = new Set((SHELL_PATH_AT_START ?? '').split(':'));
    const view = (deps.env.PATH ?? '').split(':');
    for (const d of CANDIDATE_BIN_DIRS) if (!start.has(d)) expect(view).not.toContain(d);
  });

  // MAC-ONBOARD-FIX-CONVERGE (12-10 21:3x · minih elnmac1210: `--fix --yes` installed Claude Code, then the to-do went 4 → 5)
  test('one `--fix --yes` finishes: Claude Code install → its ~/.local/bin PATH line runs in the same run → to-do down, not up', () => {
    const files: string[] = [];
    const deps = macDeps(files, `${H}/.local/share/elanous/bin:/usr/bin:/bin`);
    const lines: string[] = [];
    const out = settleOnboardingFixes(deps, (line) => {
      lines.push(line);
      if (line.includes('claude.ai/install.sh')) files.push(`${H}/.local/bin/claude`, `${H}/.local/bin`); // the installer puts it off PATH
      return { code: 0, output: '' };
    }, { policy });
    expect(lines.some((l) => l.includes('claude.ai/install.sh'))).toBe(true);
    expect(lines.some((l) => l.includes(`export PATH="${H}/.local/bin:$PATH"`))).toBe(true);
    expect(out.passes).toBe(2);
    const claude = out.report.tools.find((t) => t.tool === 'claude-code')!;
    expect(claude).toMatchObject({ installed: true, onPath: true });
    expect(claude.status).not.toBe('fixable');
    expect(out.report.env.find((e) => e.id === 'path')!.status).toBe('ok');
    expect(out.report.tools.filter((t) => t.status === 'fixable' && !lines.includes(t.fix!))).toEqual([]); // nothing left un-run
    expect(new Set(lines).size).toBe(lines.length); // each line once
  });

  test('zsh PATH line goes to ~/.zshenv and ~/.zshrc · idempotent — a non-interactive zsh sees it · a second run adds nothing', () => {
    expect(shellProfiles({ platform: 'darwin', env: { SHELL: '/bin/zsh' } })).toEqual(['~/.zshenv', '~/.zshrc']);
    expect(shellProfiles({ platform: 'linux', env: { SHELL: '/bin/bash' } })).toEqual(['~/.profile']);
    if (process.platform === 'win32' || spawnSync('sh', ['-c', 'command -v zsh']).status !== 0) return;
    const home = mkdtempSync(join(tmpdir(), 'eln-zshenv-'));
    try {
      const r = buildOnboardingReport({ ...macDeps([`${home}/.local/bin/claude`, `${home}/.local/bin`], '/usr/bin:/bin'), home }, policy);
      const fix = r.tools.find((t) => t.tool === 'claude-code')!.fix!;
      expect(fix).toStartWith(`{ grep -qsF 'export PATH="${home}/.local/bin:$PATH"'`); // only the PATH line runs here — never an installer
      for (let i = 0; i < 2; i++) {
        const res = spawnSync('/bin/sh', ['-c', fix], { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 10_000 });
        expect({ status: res.status, err: res.error?.message ?? '', stderr: res.stderr }).toEqual({ status: 0, err: '', stderr: '' });
      }
      expect(readFileSync(join(home, '.zshenv'), 'utf8').match(/export PATH=/g)).toHaveLength(1);
      expect(readFileSync(join(home, '.zshrc'), 'utf8').match(/export PATH=/g)).toHaveLength(1);
      const seen = spawnSync('zsh', ['-c', 'echo $PATH'], { env: { HOME: home, ZDOTDIR: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 10_000 });
      expect(seen.stdout).toContain(`${home}/.local/bin`);
    } finally { rmSync(home, { recursive: true, force: true }); }
  }, 30_000);

  test('Antigravity app not installed (no install line) → «✗ you» with the download step, like every other person row', () => {
    const r = buildOnboardingReport(macDeps([], '/usr/bin:/bin'), policy);
    const app = r.tools.find((t) => t.tool === 'antigravity-app')!;
    expect(app.status).toBe('human');
    expect(formatOnboardingReport(r).find((l) => l.includes('Antigravity app'))).toContain('✗ you Antigravity app');
  });
});

test('darwin doctor omits Windows WSL, Build Tools and Store Codex rows', () => {
  const deps = macDeps([], '/usr/bin:/bin');
  const probes: string[] = [];
  const report = buildOnboardingReport({ ...deps, run(cmd, args, ...rest) {
    probes.push([cmd, ...args].join(' '));
    return deps.run(cmd, args, ...rest);
  } }, policy);
  expect(probes.join('\n')).not.toMatch(/Get-AppxPackage|vswhere|wsl\.exe/i);
  expect([...report.env.map(row => row.id), ...report.tools.map(row => row.tool)]
    .filter(id => /wsl|build[-_ ]?tools|store.*codex|codex.*store/i.test(id))).toEqual([]);
  expect(formatOnboardingReport(report).join('\n')).not.toMatch(/WSL|Build Tools|Store Codex|Codex Store/i);
});
