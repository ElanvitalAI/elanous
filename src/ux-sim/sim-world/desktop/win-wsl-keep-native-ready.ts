import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { OnboardingReport } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';
import { runUpgrade } from './win-wsl-upgrade-path.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-WSL-KEEP-NATIVE-READY',
  title: 'Windows tools remain ready during WSL use and return without installation',
  run: ctx => runUpgrade(ctx, undefined, async ({ home, localAppData, env, events, approvals, lines, stateDir, execute, mode }) => {
    const bin = join(home, 'bin');
    const codex = join(home, '.codex');
    mkdirSync(bin);
    mkdirSync(codex);
    env.PATH = bin + ';C:\\Windows';
    env.CODEX_HOME = codex;
    delete env.ELANOUS_PYTHON;
    const versions = new Map([['git', 'git version 2.50.1.windows.1'], ['node', 'v26.1.0'],
      ['python', 'Python 3.12.12'], ['codex', 'codex-cli 0.175.0']]);
    const exe = (name: string) => join(bin, name + '.exe');
    for (const [name, version] of versions) writeFileSync(exe(name), version);
    const auth = join(codex, 'auth.json');
    writeFileSync(auth, '{"fixture":true}\r\n');
    const snapshot = () => ({
      path: env.PATH, directory: statSync(home).ino,
      bytes: [...Array.from(versions.keys(), exe), auth, join(home, 'config.json')].map(file => readFileSync(file)),
    });
    const before = snapshot();
    async function doctor(wsl = false): Promise<OnboardingReport> {
      const program = new Command();
      let output = '';
      registerDoctorCommand(program, {
        platform: 'win32', home, env, out: { log: (line: string) => { output += line; } },
        onboardingDeps: wsl ? {
          platform: 'linux', home, env: { PATH: '' }, procVersion: () => 'Linux microsoft WSL2',
          exists: () => false, run: () => null,
        } : {
          platform: 'win32', env: { ...env, LOCALAPPDATA: localAppData, ELANOUS_LANG: 'ko' }, home,
          exists: path => existsSync(path.replaceAll('\\', '/')),
          run(cmd, args) {
            if (cmd === 'where' && versions.has(args[0]!) && existsSync(exe(args[0]!))) return { code: 0, stdout: exe(args[0]!) };
            if (win32.basename(cmd).toLowerCase() === 'powershell.exe' && args.at(-1)?.includes('Get-AppxPackage')) return { code: 0, stdout: '1.2.3.4' };
            const file = cmd.replaceAll('\\', '/');
            if (file.startsWith(bin.replaceAll('\\', '/')) && args[0] === '--version') return { code: 0, stdout: readFileSync(file, 'utf8') };
            return null;
          },
        },
      });
      await program.parseAsync(['doctor', '--onboarding', '--json'], { from: 'user' });
      return JSON.parse(output);
    }
    assert.equal(await execute('--wsl'), 0);
    assert.equal(mode(), 'wsl');
    assert.deepEqual(snapshot(), before);
    const ready = (await doctor()).env[0]!;
    assert.deepEqual(ready, { id: 'native-ready', status: 'ok', value: 'WSL 모드 · 네이티브도 준비됨 · elanous doctor --native 로 즉시 복귀' });
    const linux = await doctor(true);
    assert.equal(linux.side, 'wsl');
    assert.equal(linux.env[0]?.id, 'native-ready');
    assert.equal(linux.env[0]?.status, 'info');
    assert.match(linux.env[0]!.value, /Windows PowerShell.*elanous doctor --onboarding/);
    assert.ok(linux.tools.length > 0);
    renameSync(exe('git'), exe('away'));
    const missing = (await doctor()).env[0]!;
    assert.equal(missing.status, 'fixable');
    assert.match(missing.value, /Git 확인 필요.*--fix/);
    renameSync(exe('away'), exe('git'));
    writeFileSync(exe('node'), 'v24.0.0');
    writeFileSync(exe('python'), 'Python 3.12.11');
    const outdated = await doctor();
    assert.match(outdated.env[0]!.value, /Node 26.*Python 3.12.12/);
    assert.match(outdated.tools.find(t => t.tool === 'node')!.fix!, /winget upgrade/);
    assert.equal(outdated.tools.find(t => t.tool === 'python')!.fix, 'uv python install 3.12.12');
    writeFileSync(exe('node'), 'v26.1.0');
    writeFileSync(exe('python'), 'Python 3.12.12');
    const saved = join(stateDir, 'mode.before-wsl.json');
    const absent = join(stateDir, 'away');
    renameSync(saved, absent);
    assert.equal(await execute('--native'), 1);
    assert.match(lines.at(-1)!, /retry/);
    assert.equal(mode(), 'wsl');
    renameSync(absent, saved);
    assert.deepEqual(approvals, [false]);
    approvals.length = 0;
    events.length = 0;
    assert.equal(await execute('--native'), 0);
    assert.deepEqual(approvals, []);
    assert.deepEqual(events, ['wsl.stop', 'wsl.chats', 'native.start', 'health.win32', 'health.win32']);
    assert.equal(mode(), 'native');
    assert.deepEqual(snapshot(), before);
    assert.equal((await doctor()).env.some(row => row.id === 'native-ready'), false);
    ctx.recorder.event('windows.native.ready', { status: ready.status, mode: mode(), launches: approvals.length });
  }),
}];
