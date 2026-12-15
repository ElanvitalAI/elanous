import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { execFileSync, type spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { elanousStateRoot } from '../../../autopilot/state-paths.js';
import { createDashboardChatMainCompletionOpts } from '../../../dashboard/input/chat-main-completion-opts.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { globalHookDispatcher } from '../../../plugin-hooks/dispatcher.js';
import { PluginHost } from '../../../plugins/core/host.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';

function fixture(dir: string, id: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({
    id, name: id, version: '1.0.0', description: 'Turn fixture', main: './plugin.ts', capabilities: [],
    contributes: { hooks: [{ id: 'hello', event: 'Turn', command: 'echo turn' }] },
  }));
  writeFileSync(join(dir, 'plugin.ts'), 'export default {}');
}

async function dispatch(root: string) {
  assert.equal(elanousStateRoot(), root);
  const source = join(root, '한글 폴더');
  fixture(source, 'edge-installed');
  await installPlugin(source, { root, yes: true });
  const userDir = join(root, 'user');
  fixture(join(userDir, 'edge-user'), 'edge-user');
  const calls: string[][] = [];
  const host = new PluginHost({
    log() {}, hudSet() {}, requestRender() {}, focusPane() {},
    shellHookDeps: {
      platform: 'win32', env: { NODE_ENV: 'test', ProgramFiles: 'C:\\Program Files', PATH: '' },
      gitExecPath: () => undefined, existsSync: path => path === 'C:\\Program Files\\Git\\bin\\bash.exe',
      spawn: ((file: string, args: string[]) => {
        calls.push([file, ...args]);
        const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
        queueMicrotask(() => {
          child.stdout.end('{"systemPromptInject":"turn"}\n');
          child.emit('close', 0);
        });
        return child;
      }) as unknown as typeof spawn,
    },
  }, null, { userDir, packsDir: join(root, 'packs') });
  await host.discover();
  const completion = createDashboardChatMainCompletionOpts({
    listPlugins: () => host.list(), getVisibleSkills: () => [], listContextDrops: () => [],
  });
  const menu = (await completion.getArgSuggestions!('plugin', ['activate'], '')).filter(row => row.value === 'edge-installed');
  assert.deepEqual(menu, [{ value: 'edge-installed', description: 'Turn fixture (v1.0.0, installed)' }]);
  const turn = () => globalHookDispatcher.dispatch('Turn', { turnNumber: 1, messages: [], systemPrompt: '', tools: [] });
  await host.activate('edge-installed');
  assert.equal(host.active()?.name, 'edge-installed');
  assert.equal(host.list().find(e => e.plugin.name === 'edge-installed')?.manifest.contributes.hooks?.[0]?.event, 'Turn');
  const blocked = await turn();
  assert.deepEqual(blocked.steps, []);
  assert.deepEqual(calls, []);
  await host.deactivate('edge-installed');
  await host.activate('edge-user');
  const allowed = await turn();
  assert.deepEqual(allowed.steps.map(step => step.handlerId), ['edge-user:hello']);
  assert.deepEqual(calls, [['C:\\Program Files\\Git\\bin\\bash.exe', '-c', 'echo turn']]);
  assert.equal(allowed.output.systemPromptInject, 'turn');
  await host.deactivate('edge-user');
  return { menu, installed: 'blocked', calls };
}

// A fresh process isolates the host's global dispatcher, discovery and hook audit files.
if (import.meta.main) console.log(JSON.stringify(await dispatch(process.argv[2]!)));

async function observe() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-dispatch-')));
  try {
    const output = execFileSync(process.execPath, [import.meta.path, root], {
      encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test', HOME: root, ELANOUS_STATE_DIR: root,
        ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root) },
    });
    return JSON.parse(output.trim().split('\n').at(-1)!);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-NATIVE-EDGES-1215-PLUGIN',
  title: 'Plugin activation menu and Turn dispatch respect installed hook trust',
  async run(ctx) {
    ctx.recorder.event('windows.plugin', await observe());
    return { ok: true };
  },
}];
