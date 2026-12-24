import { isDeepStrictEqual } from 'node:util';
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { runNodeInstall } from '../../../cli/doctor-node-lts.js';
import { newShellCommand, popupShellCommand, sideShellCommand } from '../../../els/cli-args.js';
import { windowsInstallShell } from '../../../platform/win-cli-shell.js';
import { bundledGitPolicy, loadShellProfilesPolicy } from '../../../platform/default-shell.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-SHELL-MIGRATE-POSTLAND-FU-PROOF',
  title: 'Doctor requires Git Bash on Windows and els delegates shell selection',
  async run(ctx) {
    const { profiles, gitBash } = loadShellProfilesPolicy();
    const bundle = bundledGitPolicy();
    const root = win32.join(win32.sep, String(ctx.seed));
    const bash = win32.join(root, gitBash.executable);
    const pwsh = win32.join(root, profiles.pwsh.executable);
    const git = win32.join(root, gitBash.locations[0]!.path);
    const files = new Set([bash, pwsh, win32.join(root, bundle.sh_rel)]);
    const calls: string[][] = [];
    const deps = {
      platform: 'win32' as const, gitExecPath: () => undefined,
      existsSync: (file: string) => files.has(file),
      spawn: ((file: string, args: string[]) => {
        calls.push([file, ...args]);
        const child = new EventEmitter();
        queueMicrotask(() => child.emit('close', 0));
        return child;
      }) as unknown as typeof spawn,
    };
    const command = 'node --version';
    const failures: string[] = [];
    const compare = (row: string, part: string, expected: unknown, observed: unknown) => {
      if (!isDeepStrictEqual(expected, observed)) failures.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const absentPart = 'Windows에서 runNodeInstall이 찾은 sh가 Git Bash가 아니면 POSIX 설치 명령을 실행하지 않고 spawn 0 및 needs-sh를 반환한다';
    const boundaryPart = '결함 재현 입력 경계(빈 값·중복·만료·경합) 하나';
    const presentPart = 'Windows에서 runNodeInstall이 찾은 sh가 Git Bash이면 POSIX 설치 명령을 실행한다';
    for (const env of [{ PATH: '' }, { PATH: root }, { PATH: '', [bundle.root]: root }]) {
      const result = await runNodeInstall(command, { ...deps, env });
      const observed = { spawns: calls.length, reason: result && typeof result === 'object' ? result.reason : result };
      compare('C1', absentPart, 0, observed.spawns);
      compare('C1', absentPart, 'needs-sh', observed.reason);
      compare('E1', boundaryPart, { spawns: 0, reason: 'needs-sh' }, observed);
    }
    files.add(git);
    const env = { ProgramFiles: root, PATH: root };
    compare('C1', presentPart, true, windowsInstallShell({ ...deps, env })?.found);
    compare('C1', presentPart, 0, await runNodeInstall(command, { ...deps, env }));
    compare('C1', presentPart, [[git, '-c', command]], calls);
    for (const shell of [newShellCommand, sideShellCommand, popupShellCommand]) {
      compare('C1', 'els delegates shell selection', [pwsh, '-NoLogo'], shell({ ...deps, env }));
    }
    const source = readFileSync(new URL('../../../els/cli-args.ts', import.meta.url), 'utf8');
    compare('C1', 'els delegates shell selection without platform branches', false, /\.platform\b|['"]win32['"]/.test(source));
    ctx.recorder.event('doctor.git-bash', { calls });
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
