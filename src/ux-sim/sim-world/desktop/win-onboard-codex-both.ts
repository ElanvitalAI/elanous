import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { OnboardingDeps, OnboardingReport } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

type Machine = {
  side?: 'native' | 'wsl' | 'linux' | 'darwin'; native?: string; posix?: string; auth?: boolean; alias?: boolean; appx?: string;
  systemRoot?: string; shell?: string; probes?: string[]; userPath?: string; winget?: boolean;
};
const current = 'codex-cli 0.175.0';
const older = 'codex-cli 0.156.1';

function machine({ side = 'native', native, posix, auth, alias, appx, systemRoot, shell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', probes, userPath, winget }: Machine): OnboardingDeps {
  const win = side === 'native';
  const home = win ? 'C:\\fixture' : '/fixture';
  const path = win ? 'C:\\bin\\codex.exe' : '/usr/bin/codex';
  const version = win ? native : posix;
  const files = new Set<string>();
  if (userPath) files.add('C:\\fixture\\.local\\bin\\claude.exe');
  if (alias) files.add('C:\\Local\\Microsoft\\WindowsApps\\ChatGPT.exe');
  if (auth) files.add(win ? 'C:\\fixture\\.codex\\auth.json' : '/fixture/.codex/auth.json');
  const result = (stdout?: string) => stdout === undefined ? { code: 1, stdout: '' } : { code: 0, stdout };
  return {
    platform: win ? 'win32' : side === 'darwin' ? 'darwin' : 'linux',
    home, env: { NODE_ENV: 'test', SystemRoot: systemRoot, USERPROFILE: home, LOCALAPPDATA: 'C:\\Local', PATH: win ? 'C:\\bin' : '/usr/bin' },
    exists: (p) => files.has(p), procVersion: () => side === 'wsl' ? 'Linux microsoft-standard-WSL2' : 'Linux',
    run(cmd, args) {
      if (args.at(-1)?.includes('Get-AppxPackage -Name OpenAI.Codex')) {
        probes?.push(cmd);
        return cmd === shell ? result(appx) : null;
      }
      if (args.at(-1)?.includes("GetEnvironmentVariable('Path','User')")) return cmd === shell ? result(userPath) : null;
      if (winget && cmd === 'where' && args[0] === 'winget') return result('C:\\bin\\winget.exe');
      if (cmd === 'wsl.exe' && args[0] === '-l') return result('NAME STATE VERSION\r\n* Ubuntu Running 2\r\n');
      if (cmd === 'wsl.exe' && args[0] === '-e' && args.at(-1)?.endsWith('codex --version')) return result(posix);
      if (cmd === 'cmd.exe' && args[2] === 'codex --version') return result(native);
      if (win ? cmd === 'where' && args[0] === 'codex' : cmd === 'sh' && args[1] === 'command -v codex')
        return result(version === undefined ? undefined : path);
      if (cmd === path && args[0] === '--version') return result(version);
      return null;
    },
  };
}

async function doctor(m: Machine, json = true, fix?: (line: string) => { code: number; output: string }) {
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerDoctorCommand(program, {
    onboardingDeps: machine(m), onboardingAdminRunner: null, onboardingFixRunner: fix,
    out: { log: async (s: string) => { lines.push(s); } }, setExitCode: () => {},
  });
  await program.parseAsync(['node', 'eln', 'doctor', '--onboarding', ...(json ? ['--json'] : []), ...(fix ? ['--fix', '--yes'] : [])]);
  return lines.join('\n');
}

async function rows(m: Machine) {
  const r: OnboardingReport = JSON.parse(await doctor(m));
  const cli = r.tools.find(t => t.tool === 'codex-cli');
  assert.ok(cli);
  assert.equal(cli.side, m.side === 'wsl' ? 'wsl' : 'native');
  return { cli, claude: r.tools.find(t => t.tool === 'claude-code'), desktop: r.tools.find(t => t.tool === 'codex-desktop') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-ONBOARD-CODEX-BOTH',
    title: 'Codex Store app, native CLI and WSL CLI have independent install, sign-in and version rows',
    async run(ctx) {
      const store = await rows({ alias: true });
      assert.equal(store.desktop?.installed, true);
      assert.equal(store.cli.installed, false);
      const native = await rows({ native: current, auth: true });
      assert.equal(native.desktop?.installed, false);
      assert.equal(native.cli.version, current);
      assert.equal(native.cli.signedIn, true);
      assert.equal(native.cli.status, 'ok');
      const wsl = await rows({ side: 'wsl', posix: older, auth: true });
      assert.equal(wsl.desktop, undefined);
      assert.equal(wsl.cli.version, older);
      assert.equal(wsl.cli.signedIn, true);
      assert.equal(wsl.cli.versionSkew, undefined);
      assert.equal((await rows({ posix: older })).cli.installed, false);
      const both = { native: current, posix: older, auth: true };
      const skew = (await rows(both)).cli;
      assert.equal(skew.notes?.at(-1), 'version differs: native 0.175.0 · wsl 0.156.1 — the wsl side is older');
      assert.equal(skew.fix, 'wsl.exe -e bash -lc "curl -fsSL https://chatgpt.com/codex/install.sh | sh"');
      assert.equal((await rows({ ...both, side: 'wsl' })).cli.versionSkew?.otherVersion, '0.175.0');
      const login = (await rows({ native: current })).cli;
      assert.equal(login.signedIn, false);
      assert.equal(login.human, 'codex login --device-auth');
      const clean = await rows({});
      assert.equal(clean.desktop?.installed, false);
      assert.equal(clean.cli.installed, false);
      assert.match(clean.cli.fix ?? '', /https:\/\/chatgpt\.com\/codex\/install\.ps1/);
      const app = await rows({ appx: '26.12.1.0' });
      assert.equal(app.desktop?.installed, true, 'Appx without an execution alias');
      assert.equal(app.desktop?.version, '26.12.1.0');
      assert.equal(app.desktop?.signedIn, null);
      assert.equal(app.cli.installed, false);
      const systemRoot = 'D:\\Windows';
      const absolute = 'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
      const probes: string[] = [];
      const noPath = await rows({ systemRoot, shell: absolute, probes, appx: '26.1209.5187.0', userPath: 'C:\\fixture\\.local\\bin' });
      assert.equal(noPath.desktop?.installed, true, 'Store app with Windows PowerShell missing from PATH');
      assert.equal(noPath.desktop?.version, '26.1209.5187.0');
      assert.equal(noPath.claude?.onPath, true);
      assert.deepEqual(probes, [absolute]);

      const failed: string[] = [];
      const unavailable = await rows({ systemRoot, shell: '', winget: true, probes: failed, userPath: 'C:\\fixture\\.local\\bin' });
      assert.deepEqual(failed, [absolute, 'powershell', 'pwsh']);
      assert.equal(unavailable.desktop?.installed, false);
      assert.equal(unavailable.desktop?.status, 'fixable');
      assert.equal(unavailable.claude?.onPath, false);
      for (const root of ['', 'relative']) {
        const fallback: string[] = [];
        const viaPwsh = await rows({ systemRoot: root, shell: 'pwsh', probes: fallback, appx: '26.1209.5187.0' });
        assert.deepEqual(fallback, ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'powershell', 'pwsh']);
        assert.equal(viaPwsh.desktop?.version, '26.1209.5187.0');
      }
      const malformed = await rows({ systemRoot, shell: absolute, appx: '26.1209.5187' });
      assert.equal(malformed.desktop?.version, null);
      assert.equal(malformed.desktop?.installed, false);
      ctx.recorder.event('codex.both', { native: native.cli.version, wsl: wsl.cli.version, older: skew.versionSkew?.older });
      return { ok: true };
    },
  },
  {
    id: 'WIN-ONBOARD-CODEX-BOTH-EDGES',
    title: 'SSH install failure gives interactive guidance, invalid versions stay private, POSIX stays unchanged',
    async run(ctx) {
      let attempted = false;
      const fix = (line: string) => {
        if (!line.includes('codex/install.ps1')) return { code: 0, output: '' };
        attempted = true;
        return { code: 1, output: 'C:\\Users\\fixtureUser path contains an untrusted mount point fixtureSecret' };
      };
      const text = await doctor({}, false, fix);
      assert.ok(attempted);
      assert.match(text, /install from an interactive session .*remote \(ssh\) session can fail with «untrusted mount point»/);
      assert.doesNotMatch(text + await doctor({}, true, fix), /fixtureUser|fixtureSecret/);
      for (const side of ['linux', 'darwin'] as const) {
        const output = await doctor({ side, posix: current, auth: true }, false);
        assert.ok(output.split('\n').includes('  ✓ Codex CLI: codex-cli 0.175.0 · signed in'));
        assert.doesNotMatch(output, /untrusted mount point/);
      }
      for (const broken of ['', 'fixtureUser 1.2.3 fixtureSecret']) {
        for (const m of [{ native: broken, posix: older }, { side: 'wsl' as const, posix: broken, native: current }]) {
          const { cli } = await rows(m);
          assert.equal(cli.installed, true);
          assert.equal(cli.version, null);
          assert.equal(cli.versionSkew, undefined);
          const human = await doctor(m, false);
          assert.match(human, /Codex CLI: (version unknown|판을 알 수 없음)/);
          assert.doesNotMatch(human + JSON.stringify(cli), /fixtureUser|fixtureSecret/);
        }
      }
      ctx.recorder.event('codex.edges', { attempted });
      return { ok: true };
    },
  },
];
