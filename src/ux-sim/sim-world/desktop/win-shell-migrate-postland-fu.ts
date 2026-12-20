import assert from 'node:assert/strict';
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
    for (const env of [{ PATH: '' }, { PATH: root }, { PATH: '', [bundle.root]: root }]) {
      const result = await runNodeInstall(command, { ...deps, env });
      if (calls.length) return simWorldFailure(`unverified install spawn ${JSON.stringify(calls)}`);
      if (!result || typeof result !== 'object' || result.reason !== 'needs-sh') return simWorldFailure('expected needs-sh');
    }
    files.add(git);
    const env = { ProgramFiles: root, PATH: root };
    assert.equal(windowsInstallShell({ ...deps, env })?.found, true);
    assert.equal(await runNodeInstall(command, { ...deps, env }), 0);
    assert.deepEqual(calls, [[git, '-c', command]]);
    for (const shell of [newShellCommand, sideShellCommand, popupShellCommand]) {
      assert.deepEqual(shell({ ...deps, env }), [pwsh, '-NoLogo']);
    }
    const source = readFileSync(new URL('../../../els/cli-args.ts', import.meta.url), 'utf8');
    if (/\.platform\b|['"]win32['"]/.test(source)) return simWorldFailure('els still branches on platform');
    ctx.recorder.event('doctor.git-bash', { calls });
    return { ok: true };
  },
}];
