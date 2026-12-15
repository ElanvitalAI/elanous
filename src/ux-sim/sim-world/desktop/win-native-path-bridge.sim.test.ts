import { expect, mock, spyOn, test } from 'bun:test';
import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { openFolderAsProject, pageFetchProjectsTransport } from '../../../../apps/desktop/src/open-folder-project.js';
import { DesktopProjectFoldersController } from '../../../../apps/desktop/src/project-folders.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { TEST_FAKE_LLM_TOOL_CALL_ENV } from '../../fake-llm.js';
import { handlePromptStreamPost } from '../../../nexus/api/meta-api.js';
import { handleProjectsGet, handleProjectsPost } from '../../../nexus/api/projects-route.js';
import { ProjectStore } from '../../../project/project-store.js';
import type { SimWorldScenarioContext } from '../types.js';
import { bridgeFixture, simWorldScenarios } from './win-native-path-bridge.js';

if (process.env.ELANOUS_SIM_WIN_PATH_CHILD === '1') {
  test('real project route, ledger and chat turn under the Windows OS seam', async () => {
    const root = fs.mkdtempSync(path.join(tmpdir(), 'win-path-project-'));
    const disk = { ...fs };
    const paths = { ...path };
    const windowsRoot = 'C:\\Users\\u';
    const wslRoot = '/mnt/c/Users/u';
    const raw = 'C:\\Users\\u\\proj';
    const isDrive = (value: string) => value === windowsRoot || value.startsWith(windowsRoot + '\\');
    const isWsl = (value: string) => value === wslRoot || value.startsWith(wslRoot + '/');
    const local = (value: string) => {
      if (isDrive(value)) return paths.join(root, 'windows', paths.win32.relative(windowsRoot, value));
      if (isWsl(value)) return paths.join(root, 'linux', paths.posix.relative(wslRoot, value));
      return value;
    };
    disk.mkdirSync(local(raw), { recursive: true });
    disk.mkdirSync(local('/mnt/c/Users/u/proj'), { recursive: true });
    const isAbsolute = (value: string) => isDrive(value) ? paths.win32.isAbsolute(value) : paths.isAbsolute(value);
    const relative = (from: string, to: string) => isDrive(from) && isDrive(to)
      ? paths.win32.relative(from, to)
      : paths.relative(from, to);
    mock.module('node:path', () => ({ ...paths, isAbsolute, relative }));
    mock.module('node:fs', () => ({
      ...disk,
      realpathSync: (value: string) => {
        const real = disk.realpathSync(local(value));
        return isDrive(value) || isWsl(value) ? value : real;
      },
      statSync: (value: string) => disk.statSync(local(value)),
    }));

    const userText = 'Check the project working directory';
    const command = 'pwd';
    const spawn = childProcess.spawn;
    const spawnCwds: Array<string | URL | undefined> = [];
    const observeSpawn = (...spawnArgs: [string, (readonly string[] | childProcess.SpawnOptions)?, childProcess.SpawnOptions?]) => {
      const [, args, options] = spawnArgs;
      if (!Array.isArray(args) || !args.includes(command)) return Reflect.apply(spawn, childProcess, spawnArgs);
      spawnCwds.push(options?.cwd);
      const child = new childProcess.ChildProcess();
      queueMicrotask(() => child.emit('close', 0));
      return child;
    };
    const shellSpawn = spyOn(childProcess, 'spawn').mockImplementation(observeSpawn);
    const previousLlmMode = process.env.ELANOUS_LLM_MODE;
    const previousToolCall = process.env[TEST_FAKE_LLM_TOOL_CALL_ENV];
    const previousSessionRoot = process.env.ELANOUS_SESSION_ROOT;
    try {
      setElanousConfigDir(path.join(root, 'config'));
      process.env.ELANOUS_SESSION_ROOT = path.join(root, 'sessions');
      process.env.ELANOUS_LLM_MODE = 'fake';
      process.env[TEST_FAKE_LLM_TOOL_CALL_ENV] = JSON.stringify({
        when: userText, name: 'Bash', args: { command },
      });
      const tools = toolSurface('chat');
      const { host, setNative } = bridgeFixture(root);
      const history = new DaemonSessionHistory();
      const evidence: Record<string, { folder: string; cwd: string }> = {};
      for (const [mode, expected, allowedRoot] of [
        ['native', 'C:\\Users\\u\\proj', windowsRoot],
        ['wsl', '/mnt/c/Users/u/proj', wslRoot],
      ] as const) {
        setNative(mode === 'native');
        expect(host.mode()).toBe(mode);
        const pageFetch = async (url: string, init?: RequestInit) => {
          const req = new Request(new URL(url, 'http://127.0.0.1'), init);
          switch (new URL(req.url).pathname) {
            case '/v1/projects': return req.method === 'POST' ? handleProjectsPost(req, [allowedRoot]) : handleProjectsGet();
            case '/v1/sessions': return new Response(null, { status: 405 }); // The desktop uses the first chat turn to open a session.
            default: return new Response(null, { status: 404 });
          }
        };
        const transport = pageFetchProjectsTransport(async (script) => new Function('fetch', `return ${script}`)(pageFetch));
        const controller = new DesktopProjectFoldersController({ platform: 'win32', transport, pathForDaemon: host.pathForDaemon });
        const opened = await openFolderAsProject({ pickFolder: async () => raw, controller });
        expect(opened).toMatchObject({ kind: 'opened', name: 'proj', created: true });
        if (opened.kind !== 'opened') throw new Error(JSON.stringify(opened));
        const switched = await controller.switchProject(opened.projectId);
        if (!switched.ok) throw new Error(switched.reason);
        const folder = new ProjectStore().get(opened.projectId)?.primaryFolder;
        const chat = new URL(switched.chatRoute, 'http://127.0.0.1');
        spawnCwds.length = 0;
        const turn = await handlePromptStreamPost(new Request(new URL('/v1/prompt/stream', chat), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            projectId: chat.searchParams.get('project'),
            sessionId: chat.searchParams.get('session') ?? undefined,
            userText,
          }),
        }), {
          noAuth: true,
          history,
          toolCwd: root,
          toolSurface: tools,
        });
        expect(turn.status).toBe(200);
        const stream = await turn.text();
        expect(stream).toContain('event: turn-end');
        expect(stream).toContain('"stopReason":"end_turn"');
        expect(folder).toBe(expected);
        expect(spawnCwds).toEqual([folder]);
        const [cwd] = spawnCwds;
        if (typeof cwd !== 'string') throw new Error('expected a string cwd at spawn');
        expect(switched).toMatchObject({ daemonPath: expected, displayPath: raw });
        evidence[mode] = { folder: folder!, cwd };
      }
      console.log('project-path-bridge', JSON.stringify(evidence));
    } finally {
      shellSpawn.mockRestore();
      if (previousLlmMode === undefined) delete process.env.ELANOUS_LLM_MODE;
      else process.env.ELANOUS_LLM_MODE = previousLlmMode;
      if (previousToolCall === undefined) delete process.env[TEST_FAKE_LLM_TOOL_CALL_ENV];
      else process.env[TEST_FAKE_LLM_TOOL_CALL_ENV] = previousToolCall;
      resetElanousConfigDir();
      if (previousSessionRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = previousSessionRoot;
      disk.rmSync(root, { recursive: true, force: true });
    }
  });
} else {
  for (const scenario of simWorldScenarios) {
    test(scenario.id, async () => {
      const events: string[] = [];
      const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
      expect(await scenario.run({
        world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
        device: () => { throw new Error('no device'); }, recorder,
      })).toEqual({ ok: true });
      expect(events).toHaveLength(1);
    });
  }
}
