import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { spawn, spawnSync } from 'node:child_process';
import { nodeInstallResultLine, runNodeInstall } from '../../../cli/doctor-node-lts.js';
import { popupShellCommand, sideShellCommand, withNewDefaults } from '../../../els/cli-args.js';
import { runHere } from '../../../llm/brain-relay/cli.js';
import { createShellHookHandler } from '../../../plugin-hooks/shell-hook.js';
import { runMissionEvaluator } from '../../../plugin-missions/evaluator-runner.js';
import type { SimWorldScenario } from '../types.js';

function machine(platform: NodeJS.Platform, env: Record<string, string>, files: string[]) {
  const calls: string[][] = [];
  const pluginId = `shell-probe-${platform}`;
  const deps = {
    platform, env, existsSync: (file: string) => files.includes(file), gitExecPath: () => undefined,
    spawnSync: ((file: string, args: string[]) => {
      calls.push([file, ...args]);
      return { status: 0, stdout: 'ok' };
    }) as typeof spawnSync,
    spawn: ((file: string, args: string[]) => {
      calls.push([file, ...args]);
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
      queueMicrotask(() => {
        child.stdout.end(args.at(-1) === 'hook' ? '{"systemPromptInject":"ok"}' : '{"done":true}');
        child.emit('close', 0);
      });
      return child;
    }) as unknown as typeof spawn,
  };
  return {
    calls,
    window: () => withNewDefaults({ command: [] }, env, '.', deps).command,
    sideShell: () => sideShellCommand(deps),
    popup: () => popupShellCommand(deps),
    relay: () => runHere('echo ok', '.', deps),
    install: () => runNodeInstall('node --version', deps),
    hook: () => createShellHookHandler<'Turn'>({ id: pluginId, event: 'Turn', priority: 100, command: 'hook' }, deps)
      .invoke({ turnNumber: 1, messages: [], systemPrompt: '', tools: [] },
        { pluginId, abortSignal: new AbortController().signal, logger: { info() {}, warn() {}, error() {} } }),
    evaluate: () => runMissionEvaluator({
      id: 'probe', name: 'probe', goalPath: 'mission.md', sandboxPath: 'sandbox.md',
      evaluator: { command: 'evaluate', format: 'json' }, keepPolicy: 'pass_only', maxIterations: 1,
    }, { missionId: 'probe', iteration: 1, workDir: '.', goalContent: '', sandboxContent: '' },
    { shellDeps: deps, onStderr() {} }),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-SHELL-MIGRATE-CLI',
    title: 'Windows runs scripts through Git Bash and opens PowerShell 7',
    async run(ctx) {
      const git = 'C:\\Program Files\\Git\\bin\\bash.exe';
      const pc = machine('win32', { ProgramFiles: 'C:\\Program Files', PATH: 'C:\\Tools;C:\\Program Files\\Git\\bin' }, ['C:\\Tools\\pwsh.exe', git]);
      assert.deepEqual(pc.window(), ['C:\\Tools\\pwsh.exe', '-NoLogo']);
      assert.deepEqual(pc.sideShell(), ['C:\\Tools\\pwsh.exe', '-NoLogo']);
      assert.deepEqual(pc.popup(), ['C:\\Tools\\pwsh.exe', '-NoLogo']);
      assert.deepEqual(await pc.hook(), { systemPromptInject: 'ok' });
      assert.deepEqual(pc.calls, [[git, '-c', 'hook']]);
      assert.equal(await pc.install(), 0);
      assert.deepEqual(pc.relay(), { exit: 0, out: 'ok' });
      assert.deepEqual(await pc.evaluate(), { done: true });
      assert.deepEqual(pc.calls, [[git, '-c', 'hook'], [git, '-c', 'node --version'], [git, '-c', 'echo ok'], [git, '-c', 'evaluate']]);
      ctx.recorder.event('shell.cli', { calls: pc.calls, window: pc.window() });
      return { ok: true };
    },
  },
  {
    id: 'WIN-SHELL-MIGRATE-CLI-EDGES',
    title: 'Missing sh stops scripts before spawn and POSIX keeps its interpreters',
    async run(ctx) {
      for (const [lang, error] of [
        ['en', 'needs-sh: Git for Windows or bundled sh is required.'],
        ['ko', 'needs-sh: Git for Windows 또는 내장 sh가 필요합니다.'],
      ] as const) {
        const pc = machine('win32', { PATH: 'C:\\Tools', ELANOUS_LANG: lang }, ['C:\\Tools\\pwsh.exe']);
        assert.deepEqual(pc.relay(), { exit: 127, out: error });
        assert.deepEqual(await pc.hook(), { abort: { reason: error } });
        assert.deepEqual(await pc.evaluate(), { done: false, keep: false, error });
        const result = await pc.install();
        const installError = lang === 'ko' ? 'needs-sh: Git for Windows의 Git Bash가 필요합니다.' : 'needs-sh: Git Bash from Git for Windows is required.';
        assert.deepEqual(result, { exit: 127, reason: 'needs-sh', error: installError });
        assert.equal(nodeInstallResultLine('node --version', result), installError);
        assert.deepEqual(pc.calls, []);
      }
      for (const [platform, sideFallback] of [['darwin', '/bin/zsh'], ['linux', '/bin/sh']] as const) {
        const pc = machine(platform, { PATH: '/bin', SHELL: '/bin/zsh' }, ['/bin/sh', '/bin/bash', '/bin/zsh']);
        assert.deepEqual(pc.window(), ['/bin/zsh']);
        assert.deepEqual(pc.sideShell(), ['/bin/zsh']);
        assert.deepEqual(pc.popup(), ['/bin/zsh']);
        const unset = machine(platform, { PATH: '/bin' }, ['/bin/sh', '/bin/bash', '/bin/zsh']);
        assert.deepEqual(unset.window(), ['/bin/sh']);
        assert.deepEqual(unset.sideShell(), [sideFallback]);
        assert.deepEqual(unset.popup(), ['/bin/sh']);
        assert.equal(pc.relay().exit, 0);
        assert.equal(await pc.install(), 0);
        await pc.hook();
        await pc.evaluate();
        assert.deepEqual(pc.calls, [['sh', '-c', 'echo ok'], ['bash', '-c', 'node --version'],
          ['/bin/sh', '-c', 'hook'], ['/bin/sh', '-c', 'evaluate']]);
      }
      ctx.recorder.event('shell.cli.edges', { reason: 'needs-sh', platforms: ['win32', 'darwin', 'linux'] });
      return { ok: true };
    },
  },
];
