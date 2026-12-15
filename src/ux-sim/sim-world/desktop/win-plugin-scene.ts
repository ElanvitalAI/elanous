import assert from 'node:assert/strict';
import type { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep, win32 } from 'node:path';
import { PassThrough } from 'node:stream';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { packDirDeterministic } from '../../../market/tgz.js';
import { handlePluginsGet } from '../../../nexus/api/plugins-market.js';
import { createShellHookHandler } from '../../../plugin-hooks/shell-hook.js';
import { installedPluginMarketFromPath } from '../../../plugins/core/host.js';
import { loadPluginManifestFromDir } from '../../../plugins/core/manifest.js';
import { enabledPluginHooks } from '../../../plugins/core/trust-store.js';
import { installPlugin, removePlugin, type InstalledPlugin } from '../../../plugins/install/plugin-install.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

function marketFixture(base: string) {
  const source = join(base, 'source');
  const market = join(base, 'markets', 'fixture');
  mkdirSync(source);
  mkdirSync(market, { recursive: true });
  writeFileSync(join(source, 'plugin.json'), JSON.stringify({
    id: 'turn-demo', name: 'turn-demo', version: '1.0.0', main: './plugin.ts', capabilities: [],
    contributes: { hooks: [{ id: 'hello', event: 'Turn', priority: 100, command: `echo '{"systemPromptInject":"한글"}'` }] },
  }));
  writeFileSync(join(source, 'plugin.ts'), 'export default {}');
  const asset = join(base, 'note.txt');
  writeFileSync(asset, 'installed');
  const bytes = packDirDeterministic(source, { extraDirs: [{ from: asset, as: win32.join('docs', '한글 파일.txt') }] });
  const key = '한글 패키지.tgz';
  writeFileSync(join(market, key), bytes);
  const index = Buffer.from(JSON.stringify({
    name: 'fixture', interface: { displayName: 'Fixture' }, sequence: 1,
    plugins: [{ name: 'turn-demo', version: '1.0.0', source: { source: 'local', path: 'source' },
      artifact: { key, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
      'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } } }],
  }));
  const keys = generateIndexKeyPair();
  writeFileSync(join(market, 'marketplace.json'), index);
  writeFileSync(join(market, 'index.sig'), signIndex(index, keys.privateKeyPem, keys.keyId));
  return [{ keyId: keys.keyId, publicKey: keys.publicKey }];
}

async function rows(root: string) {
  const response = handlePluginsGet(new Request('https://fixture.invalid/v1/plugins'), { noAuth: true }, root);
  assert.equal(response.status, 200);
  return await response.json() as InstalledPlugin[];
}

async function run(ctx: SimWorldScenarioContext, hasShell: boolean) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'win-plugin-')));
  try {
    const root = join(base, '한글 폴더');
    const installed = await installPlugin('turn-demo@fixture', {
      root, marketDir: join(base, 'markets'), configPath: join(base, 'config.json'),
      trustedKeys: marketFixture(base), yes: true,
      fetcher: (async () => { throw new Error('offline fixture'); }) as unknown as typeof fetch,
    });
    const path = win32.join('C:\\Users\\tester', ...relative(base, installed.path).split(sep));
    assert.equal(path, 'C:\\Users\\tester\\한글 폴더\\plugins\\fixture\\turn-demo\\1.0.0');
    assert.equal(installedPluginMarketFromPath(path, win32), 'fixture');
    assert.equal(readFileSync(join(installed.path, 'docs', '한글 파일.txt'), 'utf8'), 'installed');
    assert.deepEqual(await rows(root), [installed]);
    const { manifest } = loadPluginManifestFromDir(installed.path, { id: installed.name });
    const hooks = manifest.contributes.hooks ?? [];
    assert.equal(hooks.length, 1);
    // Installed hooks have no host approval path. Probe only the adapter with the fixture declaration.
    assert.deepEqual(enabledPluginHooks(hooks, 'installed'), []);
    const hook = hooks[0]!;
    assert.equal(hook.event, 'Turn');
    const calls: string[][] = [];
    const exits: number[] = [];
    const handler = createShellHookHandler<'Turn'>({
      ...hook, event: 'Turn', priority: hook.priority!, cwd: installed.path,
    }, {
      platform: 'win32', env: { ProgramFiles: 'C:\\Program Files', PATH: '' }, gitExecPath: () => undefined,
      existsSync: file => hasShell && file === 'C:\\Program Files\\Git\\bin\\bash.exe',
      spawn: ((file: string, args: string[]) => {
        calls.push([file, ...args]);
        const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
        queueMicrotask(() => {
          child.stdout.end('{"systemPromptInject":"한글"}\n');
          exits.push(0);
          child.emit('close', 0);
        });
        return child;
      }) as unknown as typeof spawn,
    });
    const result = await handler.invoke({ turnNumber: 1, messages: [], systemPrompt: '', tools: [] },
      { pluginId: manifest.id, abortSignal: new AbortController().signal, logger: { info() {}, warn() {}, error() {} } });
    const menu = await rows(root);
    assert.deepEqual(menu, [installed]);
    if (hasShell) {
      assert.deepEqual(calls, [['C:\\Program Files\\Git\\bin\\bash.exe', '-c', `echo '{"systemPromptInject":"한글"}'`]]);
      assert.deepEqual(exits, [0]);
      assert.deepEqual(result, { systemPromptInject: '한글' });
      ctx.recorder.event('plugin.adapter', { path, rows: menu.length, calls, exits, result });
    } else {
      assert.deepEqual(calls, []);
      assert.match(result.abort?.reason ?? '', /^needs-sh:/);
      assert.equal(removePlugin(installed.name, root), 1);
      const after = await rows(root);
      assert.deepEqual(after, []);
      ctx.recorder.event('plugin.needs-sh', { path, rows: menu.length, calls, exits, result, after });
    }
    return { ok: true } as const;
  } finally { rmSync(base, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'WIN-PLUGIN-SCENE', title: 'Signed market install, installed row and isolated Git Bash hook adapter', run: ctx => run(ctx, true) },
  { id: 'WIN-PLUGIN-SCENE-EDGES', title: 'Missing sh preserves the installed row until removal', run: ctx => run(ctx, false) },
];
