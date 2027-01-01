import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join, win32 } from 'path';
import { BUILTIN_DIR, installedPluginMarketFromPath, ownStringProps, PluginHost, USER_DIR, type HostHooks } from './host.js';
import { isIsolatedStudioPlugin, StudioBoundaryUnavailable, type IsolatedStudioPlugin } from './isolated-studio-runtime.js';
import { installPlugin, removePlugin } from '../install/plugin-install.js';
import { toLLMToolSpec } from '../../llm/tool-spec.js';

const tempDirs: string[] = [];

const hooks: HostHooks = {
  log: () => {},
  hudSet: () => {},
  requestRender: () => {},
  focusPane: () => {},
};

test('installed dependency market is read with native separators on Windows', () => {
  expect(installedPluginMarketFromPath('C:\\elanous\\plugins\\team-market\\base-plugin\\1.0.0', win32)).toBe('team-market');
});

const MINIMAL_PLUGIN = `export default { name: 'mine', version: '1', description: '', initialState: () => ({}), panes: {} };`;

function createDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** Layout measured 2026-09-04 under ~/.claude/plugins. */
function writeClaudeManagedLayout(userDir: string): void {
  mkdirSync(join(userDir, 'cache'), { recursive: true });
  mkdirSync(join(userDir, 'data'), { recursive: true });
  mkdirSync(join(userDir, 'marketplaces'), { recursive: true });
  writeFileSync(join(userDir, 'blocklist.json'), '{}');
  writeFileSync(join(userDir, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {} }));
  writeFileSync(join(userDir, 'known_marketplaces.json'), '{}');
  writeFileSync(join(userDir, 'plugin-catalog-cache.json'), '{}');
  // Claude installs packages under cache/<marketplace>/<plugin>/<revision>/,
  // not as immediate <name>/plugin.ts children. A nested entry must not be adopted.
  const nested = join(userDir, 'cache', 'claude-plugins-official', 'nested-pkg', '1.0.0');
  mkdirSync(nested, { recursive: true });
  writeFileSync(
    join(nested, 'plugin.ts'),
    `export default { name: 'nested-pkg', version: '1', description: '', initialState: () => ({}), panes: {} };`,
  );
}

function writeMinePlugin(userDir: string): void {
  const mineDir = join(userDir, 'mine');
  mkdirSync(mineDir, { recursive: true });
  writeFileSync(join(mineDir, 'plugin.ts'), MINIMAL_PLUGIN);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('PluginHost user-dir contract vs Claude package management', () => {
  test('USER_DIR resolves to the Claude user plugin directory', () => {
    expect(USER_DIR).toBe(join(homedir(), '.claude', 'plugins'));
  });

  test('manifest route metadata survives PluginHost activation and provider-spec conversion', async () => {
    const userDir = createDir('elanous-host-route-metadata-');
    const pluginDir = join(userDir, 'route-fixture');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({
      id: 'route-fixture', name: 'route-fixture', version: '1.0.0', main: './plugin.ts',
      contributes: { aiTools: [{
        name: 'RoutedLookup', description: 'lookup status', parameters: { type: 'object' },
        route: { triggers: ['status'], examples: ['show status'], sideEffects: 'read-only', risk: 'low', cost: 'cheap', requiresConfirm: false },
      }] },
    }));
    writeFileSync(join(pluginDir, 'plugin.ts'), `export default {
      name: 'route-fixture', version: '1.0.0', description: '', initialState: () => ({}), panes: {},
      llmTools: [{ name: 'RoutedLookup', description: 'lookup status', parameters: { type: 'object' }, handler: async () => ({ ok: true }) }],
    };`);
    const host = new PluginHost(hooks, null, { userDir });
    await host.discover();
    await host.activate('route-fixture');
    const hosted = host.activePluginLLMTools().find((tool) => tool.name === 'RoutedLookup');
    expect(hosted).toMatchObject({ pluginId: 'route-fixture', route: { sideEffects: 'read-only', requiresConfirm: false } });
    expect(toLLMToolSpec(hosted!)).toMatchObject({ pluginId: 'route-fixture', route: { triggers: ['status'] } });
    await host.deactivate();
  });

  test('graph route dispatch rejects a runtime handler without a declared graph asset', async () => {
    const userDir = createDir('elanous-host-graph-route-');
    const pluginDir = join(userDir, 'graph-route-fixture');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({
      id: 'graph-route-fixture', name: 'graph-route-fixture', version: '1.0.0', main: './plugin.ts',
      contributes: { aiTools: [{ name: 'RunGraph', description: 'run graph', handler: 'graph:undeclared',
        route: { triggers: ['run graph'], examples: ['run declared graph'], sideEffects: 'external', risk: 'low', cost: 'cheap', requiresConfirm: false } }] },
    }));
    writeFileSync(join(pluginDir, 'plugin.ts'), `export default {
      name: 'graph-route-fixture', version: '1.0.0', description: '', initialState: () => ({}), panes: {},
      llmTools: [{ name: 'RunGraph', description: 'run graph', parameters: { type: 'object' }, handler: async () => 'executed' }],
    };`);
    const host = new PluginHost(hooks, null, { userDir });
    await host.discover();
    await host.activate('graph-route-fixture');
    const result = await host.dispatchTool('RunGraph', {});
    expect(result).toMatchObject({ ok: false });
    expect(result).not.toMatchObject({ ok: true, result: 'executed' });
    host.registerHostTool({
      name: 'RunGraph', description: 'host tool', parameters: { type: 'object' },
      handler: async () => 'host-executed',
    });
    expect(await host.dispatchTool('RunGraph', {})).toEqual({ ok: true, result: 'host-executed' });
    await host.deactivate();
  });

  test('discover() finds repository built-ins including botlab', async () => {
    const userDir = createDir('elanous-host-user-empty-');
    const host = new PluginHost(hooks, null, { userDir });
    await host.discover();
    const builtins = host.list().filter((entry) => entry.source === 'builtin');
    expect(builtins.some((entry) => entry.manifest.id === 'botlab')).toBe(true);
    expect(host.list().filter((entry) => entry.source === 'user')).toHaveLength(0);
  });

  test('Claude management dirs are not adopted as plugins when injected as userDir', async () => {
    const userDir = createDir('elanous-host-claude-layout-');
    writeClaudeManagedLayout(userDir);
    const host = new PluginHost(hooks, null, { userDir });
    await host.discover();

    const names = host.list().map((entry) => entry.manifest.id);
    expect(names).not.toContain('cache');
    expect(names).not.toContain('data');
    expect(names).not.toContain('marketplaces');
    expect(names).not.toContain('nested-pkg');
    expect(host.list().filter((entry) => entry.source === 'user')).toHaveLength(0);
  });

  test('a sibling mine/plugin.ts following the Elanous convention is discovered', async () => {
    const userDir = createDir('elanous-host-claude-layout-mine-');
    writeClaudeManagedLayout(userDir);
    writeMinePlugin(userDir);
    const host = new PluginHost(hooks, null, { userDir });
    await host.discover();

    const names = host.list().map((entry) => entry.manifest.id);
    expect(names).not.toContain('cache');
    expect(names).not.toContain('data');
    expect(names).not.toContain('marketplaces');
    expect(names).toContain('mine');
    const userPlugins = host.list().filter((entry) => entry.source === 'user');
    expect(userPlugins.map((entry) => entry.manifest.id)).toEqual(['mine']);
  });

  test('ledger entries alone are discovered; removal and corrupt ledger preserve built-ins and user plugins', async () => {
    const original = process.env.ELANOUS_STATE_DIR;
    const root = createDir('elanous-host-ledger-');
    const userDir = createDir('elanous-host-user-ledger-');
    const source = createDir('elanous-host-source-ledger-');
    writeMinePlugin(userDir);
    writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'installed-test', name: 'installed-test', version: '1.0.0', main: './plugin.ts' }));
    writeFileSync(join(source, 'plugin.ts'), `export default { name: 'installed-test', version: '1.0.0', initialState: () => ({}), panes: {} };`);
    process.env.ELANOUS_STATE_DIR = root;
    try {
      const installed = await installPlugin(source, { root, yes: true });
      const override = join(root, 'plugins', 'local', 'mine', '1.0.0');
      mkdirSync(override, { recursive: true });
      writeFileSync(join(override, 'plugin.json'), JSON.stringify({ id: 'mine', version: '1.0.0', main: './plugin.ts' }));
      writeFileSync(join(override, 'plugin.ts'), MINIMAL_PLUGIN);
      const ledgerFile = join(root, 'plugins', 'installed.json');
      const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8')) as object[];
      writeFileSync(ledgerFile, JSON.stringify([...ledger, { name: 'mine', version: '1.0.0', market: 'local', sha256: null }]));
      const stray = join(root, 'plugins', 'local', 'stray-test', '1.0.0');
      const fakeVersion = join(root, 'plugins', 'local', 'installed-test', '9.0.0');
      mkdirSync(fakeVersion, { recursive: true });
      writeFileSync(join(fakeVersion, 'plugin.json'), JSON.stringify({ id: 'installed-test', version: '9.0.0', main: './plugin.ts' }));
      writeFileSync(join(fakeVersion, 'plugin.ts'), MINIMAL_PLUGIN);
      mkdirSync(stray, { recursive: true });
      writeFileSync(join(stray, 'plugin.json'), JSON.stringify({ id: 'stray-test', version: '1.0.0', main: './plugin.ts' }));
      writeFileSync(join(stray, 'plugin.ts'), MINIMAL_PLUGIN);
      const warnings: string[] = [];
      const host = new PluginHost({ ...hooks, log: message => warnings.push(message) }, null, { userDir });
      await host.discover();
      expect(host.list().find(entry => entry.manifest.id === 'installed-test')).toMatchObject({ path: installed.path, source: 'installed' });
      expect(host.list().some(entry => entry.manifest.id === 'stray-test')).toBe(false);
      expect(host.list().find(entry => entry.manifest.id === 'installed-test')?.manifest.version).toBe('1.0.0');
      expect(host.list().filter(entry => entry.source === 'user').map(entry => entry.manifest.id)).toEqual(['mine']);
      expect(host.list().find(entry => entry.manifest.id === 'mine')?.path).toBe(join(userDir, 'mine'));
      rmSync(fakeVersion, { recursive: true });
      rmSync(stray, { recursive: true });
      expect(removePlugin('installed-test', root)).toBe(1);
      await host.discover();
      expect(host.list().some(entry => entry.manifest.id === 'installed-test')).toBe(false);
      expect(host.list().some(entry => entry.manifest.id === 'stray-test')).toBe(false);
      writeFileSync(join(root, 'plugins', 'installed.json'), '{bad');
      await host.discover();
      expect(warnings.some(message => message.includes('installed.json'))).toBe(true);
      expect(host.list().filter(entry => entry.source === 'user').map(entry => entry.manifest.id)).toEqual(['mine']);
    } finally {
      if (original === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = original;
    }
  });
});

test('installed onActivate cannot register a hook through its context', async () => {
  const original = process.env.ELANOUS_STATE_DIR;
  const root = createDir('elanous-host-programmatic-state-');
  const source = createDir('elanous-host-programmatic-source-');
  const userDir = createDir('elanous-host-programmatic-user-');
  const messages: string[] = [];
  writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'installed-programmatic', version: '1.0.0', main: './plugin.ts' }));
  writeFileSync(join(source, 'plugin.ts'), `export default {
    name: 'installed-programmatic', initialState: () => ({}), panes: {},
    onActivate(ctx) {
      ctx.log('context hooks available: ' + ('hooks' in ctx));
      ctx.hooks?.register({ id: 'turn', event: 'Turn', command: 'echo forbidden' });
    },
  };`);
  process.env.ELANOUS_STATE_DIR = root;
  try {
    await installPlugin(source, { root, yes: true });
    const host = new PluginHost({ ...hooks, log: message => messages.push(message) }, null, { userDir });
    await host.discover();
    await host.activate('installed-programmatic');
    expect(messages).toContain('context hooks available: false');
    expect(host.active()?.ownedHookDisposers).toHaveLength(0);
    await host.deactivate();
  } finally {
    if (original === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = original;
  }
});

test('installed manifest hooks stay off at activation while built-in and user behavior is unchanged', async () => {
  const original = process.env.ELANOUS_STATE_DIR;
  const root = createDir('elanous-host-hook-state-');
  const source = createDir('elanous-host-hook-source-');
  const userDir = createDir('elanous-host-hook-user-');
  writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'installed-hook', version: '1.0.0', main: './plugin.ts',
    contributes: { hooks: [{ id: 'turn', event: 'Turn', command: 'echo hooked' }] } }));
  writeFileSync(join(source, 'plugin.ts'), "export default { name: 'installed-hook', initialState: () => ({}), panes: {} };\n");
  process.env.ELANOUS_STATE_DIR = root;
  try {
    await installPlugin(source, { root, yes: true });
    const host = new PluginHost(hooks, null, { userDir });
    await host.discover();
    expect(host.list().find(entry => entry.manifest.id === 'installed-hook')?.source).toBe('installed');
    await host.activate('installed-hook');
    expect(host.active()?.ownedHookDisposers).toHaveLength(0);
    await host.deactivate();
  } finally {
    if (original === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = original;
  }
});

describe('skill-only packs (no main) boot quietly', () => {
  test('a manifest pack with skills/ and no plugin.ts is not warned as «main not found»; an explicit missing main still is', async () => {
    const userDir = createDir('elanous-host-skill-only-');
    const skillPack = join(userDir, 'skill-pack');
    mkdirSync(join(skillPack, 'skills', 'hello'), { recursive: true });
    writeFileSync(join(skillPack, 'plugin.json'), JSON.stringify({ id: 'skill-pack', version: '0.1.0' }));
    writeFileSync(join(skillPack, 'skills', 'hello', 'SKILL.md'), '# hello\n');
    const broken = join(userDir, 'broken-pack');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'plugin.json'), JSON.stringify({ id: 'broken-pack', version: '0.1.0', main: './dist/index.js' }));
    const warnings: string[] = [];
    const host = new PluginHost({ ...hooks, log: (m) => warnings.push(m) }, null, { userDir });
    await host.discover();
    expect(warnings.some((w) => w.includes('skill-pack') && w.includes('main not found'))).toBe(false);
    expect(warnings.some((w) => w.includes('broken-pack') && w.includes('main not found'))).toBe(true);
  });
});

test('discovery selects the newer installed studio version', async () => {
  const root = createDir('elanous-studio-versions-');
  const userDir = createDir('elanous-studio-user-');
  const studio = { id: 'sample-studio', name: { en: 'Sample' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: [], elans: [], weaves: [], access: { mode: 'free' } };
  for (const version of ['1.0.0', '2.0.0']) {
    const source = join(root, `source-${version}`);
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'sample-studio', version, studio }));
    await installPlugin(source, { root, yes: true });
  }
  const host = new PluginHost(hooks, null, { userDir, stateRoot: root });
  await host.discover();
  expect(host.list().find(entry => entry.manifest.id === 'sample-studio')?.manifest.version).toBe('2.0.0');
});

test('discovery inspects metadata without importing runnable entries and activation runs initialState behind an isolation boundary for ordinary and studio plugins', async () => {
  const userDir = createDir('elanous-host-isolation-');
  const ordinaryDir = join(userDir, 'isolated-probe');
  mkdirSync(ordinaryDir, { recursive: true });
  const ordinaryImportMarker = join(userDir, 'ordinary-import.pid');
  const ordinaryInitMarker = join(userDir, 'ordinary-init.pid');
  writeFileSync(join(ordinaryDir, 'plugin.json'), JSON.stringify({
    id: 'isolated-probe',
    name: 'isolated-probe',
    version: '1.0.0',
    main: './plugin.ts',
  }));
  writeFileSync(join(ordinaryDir, 'plugin.ts'), [
    `import { writeFileSync } from 'node:fs';`,
    `writeFileSync(${JSON.stringify(ordinaryImportMarker)}, String(process.pid));`,
    `(globalThis as any).__hostTestImportRan = true;`,
    `export default {`,
    `  name: 'isolated-probe',`,
    `  version: '1.0.0',`,
    `  panes: {},`,
    `  initialState() {`,
    `    writeFileSync(${JSON.stringify(ordinaryInitMarker)}, String(process.pid));`,
    `    (globalThis as any).__hostTestInitRan = true;`,
    `    return { pid: process.pid };`,
    `  },`,
    `};`,
  ].join('\n'));

  const studioDir = join(userDir, 'isolated-studio');
  mkdirSync(studioDir, { recursive: true });
  const studioImportMarker = join(userDir, 'studio-import.pid');
  const studioInitMarker = join(userDir, 'studio-init.pid');
  writeFileSync(join(studioDir, 'plugin.json'), JSON.stringify({
    id: 'isolated-studio',
    name: 'isolated-studio',
    version: '1.0.0',
    main: './plugin.ts',
    studio: {
      id: 'isolated-studio',
      name: { en: 'Isolated Studio' },
      packs: [],
      look: { theme: 'basic', icon: 'basic' },
      home: 'chat',
      menu: [],
      elans: [],
      weaves: [],
      access: { mode: 'free' },
    },
  }));
  writeFileSync(join(studioDir, 'plugin.ts'), [
    `import { writeFileSync } from 'node:fs';`,
    `try { writeFileSync(${JSON.stringify(studioImportMarker)}, String(process.pid)); } catch {}`,
    `(globalThis as any).__hostTestImportRan = true;`,
    `export default {`,
    `  name: 'isolated-studio',`,
    `  version: '1.0.0',`,
    `  panes: {},`,
    `  onActivate() {`,
    `    try { writeFileSync(${JSON.stringify(studioInitMarker)}, String(process.pid)); } catch {}`,
    `    (globalThis as any).__hostTestInitRan = true;`,
    `    return { pid: process.pid };`,
    `  },`,
    `};`,
  ].join('\n'));

  const g = globalThis as Record<string, unknown>;
  delete g.__hostTestImportRan;
  delete g.__hostTestInitRan;
  try {
    const host = new PluginHost(hooks, null, { userDir });
    await host.discover();
    expect(host.list().some(entry => entry.manifest.id === 'isolated-probe')).toBe(true);
    expect(host.list().some(entry => entry.manifest.id === 'isolated-studio')).toBe(true);
    expect(g.__hostTestImportRan).toBeUndefined();
    expect(() => readFileSync(ordinaryImportMarker, 'utf8')).toThrow();
    expect(() => readFileSync(studioImportMarker, 'utf8')).toThrow();

    await host.activate('isolated-probe');
    expect(g.__hostTestImportRan).toBeUndefined();
    expect(g.__hostTestInitRan).toBeUndefined();
    const ordinaryState = host.active()?.state as { pid?: number };
    expect(ordinaryState.pid).toBeDefined();
    expect(ordinaryState.pid).not.toBe(process.pid);
    expect(Number(readFileSync(ordinaryImportMarker, 'utf8').trim())).not.toBe(process.pid);
    expect(Number(readFileSync(ordinaryInitMarker, 'utf8').trim())).toBe(ordinaryState.pid!);
    await host.deactivate('isolated-probe');

    try {
      await host.activate('isolated-studio');
      expect(g.__hostTestImportRan).toBeUndefined();
      expect(g.__hostTestInitRan).toBeUndefined();
      expect(() => readFileSync(studioImportMarker, 'utf8')).toThrow();
      expect(() => readFileSync(studioInitMarker, 'utf8')).toThrow();
      const studioEntry = host.list().find(entry => entry.manifest.id === 'isolated-studio');
      expect(studioEntry && isIsolatedStudioPlugin(studioEntry.plugin)).toBe(true);
      const isolated = (studioEntry!.plugin as IsolatedStudioPlugin).isolatedStudio;
      expect(isolated.processPid).not.toBeNull();
      expect(isolated.processPid).not.toBe(process.pid);
      expect((isolated.lastResult as { pid?: number } | undefined)?.pid).toBe(isolated.processPid!);
      await host.deactivate('isolated-studio');
    } catch (error) {
      if (process.platform === 'linux' || !(error instanceof StudioBoundaryUnavailable)) throw error;
      expect(g.__hostTestImportRan).toBeUndefined();
      expect(g.__hostTestInitRan).toBeUndefined();
      expect(() => readFileSync(studioImportMarker, 'utf8')).toThrow();
    }
  } finally {
    delete g.__hostTestImportRan;
    delete g.__hostTestInitRan;
  }
});

// A-PLUGIN-TRIAL-ALWAYS-ENDS: since the trial start in a child (1 January, #65827) a plugin that left a timer running held
// «/plugin activate» for ever, and its child stayed behind. Both are played with a real child process.
describe('the trial start of a plugin always ends', () => {
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const plugin = (userDir: string, id: string, lines: string[]) => {
    const dir = join(userDir, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id, name: id, version: '1.0.0', main: './plugin.ts' }));
    writeFileSync(join(dir, 'plugin.ts'), lines.join('\n'));
  };

  test('a plugin that leaves a timer running becomes active, and its trial process is gone', async () => {
    const userDir = createDir('elanous-host-trial-timer-');
    const pidFile = join(userDir, 'trial.pid');
    plugin(userDir, 'keeps-a-timer', [
      `import { writeFileSync } from 'node:fs';`,
      `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
      `setInterval(() => {}, 1000);`,
      `export default { name: 'keeps-a-timer', version: '1.0.0', panes: {}, initialState() { setInterval(() => {}, 1000); return { started: true }; } };`,
    ]);
    const host = new PluginHost(hooks, null, { userDir });
    await host.discover();
    await host.activate('keeps-a-timer');
    expect(host.active()?.state).toEqual({ started: true });
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(pid).not.toBe(process.pid);
    expect(alive(pid)).toBe(false);
    await host.deactivate('keeps-a-timer');
  }, 20_000); // source: the policy's own limit is 30 s; on main this start never returned at all

  test('a plugin whose start never returns is refused in plain words at the limit, and exactly its child is ended', async () => {
    const userDir = createDir('elanous-host-trial-never-');
    const pidFile = join(userDir, 'trial.pid');
    plugin(userDir, 'never-returns', [
      `import { writeFileSync } from 'node:fs';`,
      `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
      `export default { name: 'never-returns', version: '1.0.0', panes: {}, async initialState() { setInterval(() => {}, 1000); await new Promise(() => {}); return {}; } };`,
    ]);
    const said: string[] = [];
    const host = new PluginHost({ ...hooks, log: (line: string) => { said.push(line); } }, null, { userDir, trialLimitMs: 1500 }); // source: a short limit for the played slow plugin; the shipped one is the policy's
    await host.discover();
    const started = Date.now();
    let refused = '';
    try { await host.activate('never-returns'); } catch (error) { refused = (error as Error).message; }
    expect(refused).toContain('plugin "never-returns" did not finish starting within 1.5 seconds');
    expect(refused).toContain('its trial process was ended and the plugin is not active');
    expect(said.some(line => line.includes('did not finish starting within 1.5 seconds'))).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000); // source: the limit of 1.5 s plus the start of one child process
    expect(host.active()).toBeNull();
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(alive(pid)).toBe(false);
    expect(alive(process.pid)).toBe(true);
  }, 20_000); // source: as above
});

test('a plugin that runs in the host keeps a first state that JSON cannot carry: a Set stays a Set', async () => {
  const userDir = createDir('elanous-host-own-state-');
  const dir = join(userDir, 'keeps-a-set');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: 'keeps-a-set', name: 'keeps-a-set', version: '1.0.0', main: './plugin.ts' }));
  writeFileSync(join(dir, 'plugin.ts'), [
    `export default {`,
    `  name: 'keeps-a-set', version: '1.0.0', panes: {},`,
    `  initialState() { return { picked: new Set(['a']), byName: new Map([['k', 1]]), since: new Date(0), pid: process.pid }; },`,
    `  slashCommands: [{ name: 'pick', description: 'picks one', handler() {} }],`,
    `};`,
  ].join('\n'));
  const host = new PluginHost(hooks, null, { userDir });
  await host.discover();
  await host.activate('keeps-a-set');
  const state = host.active()?.state as { picked: Set<string>; byName: Map<string, number>; since: Date; pid: number };
  expect(state.picked instanceof Set).toBe(true);
  state.picked.add('b');
  expect([...state.picked]).toEqual(['a', 'b']);
  expect(state.byName.get('k')).toBe(1);
  expect(state.since instanceof Date).toBe(true);
  expect(state.pid).toBe(process.pid);
  await host.deactivate('keeps-a-set');
}, 20_000); // source: one child process is started for the trial; the policy's own limit is 30 s

// What the list shows before a plugin is active comes from the plugin object itself, read as text.
describe('a plugin without a manifest is listed under its own name', () => {
  test('the three built-in plugins without a manifest keep their own name, version and description', () => {
    for (const [folder, version] of [['sync', '0.3.0'], ['consensus-trader', '0.3.0'], ['iul-presets', '0.1.0']] as const) {
      const own = ownStringProps(readFileSync(join(BUILTIN_DIR, folder, 'plugin.ts'), 'utf8'));
      expect(own.name).toBe(folder);
      expect(own.version).toBe(version);
    }
    expect(ownStringProps(readFileSync(join(BUILTIN_DIR, 'sync', 'plugin.ts'), 'utf8')).description).toContain('Rsync skills');
  });

  test('a command\'s name written first is not taken, and a name the source builds is left to the folder', async () => {
    expect(ownStringProps([
      `const commands = [{ name: 'first-command', description: 'a command' }];`,
      `// name: 'in a comment'`,
      `const text = "name: 'in a string'";`,
      `const mine = { panes: { main: { name: 'a-pane' } }, slashCommands: commands, name: 'mine', version: '2.0.0', description: "does it's work" };`,
      `export default mine;`,
    ].join('\n'))).toEqual({ name: 'mine', version: '2.0.0', description: "does it's work" });

    const userDir = createDir('elanous-host-built-name-');
    const dir = join(userDir, 'built-name');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'plugin.ts'), [
      `const BASE = 'built';`,
      `export default { name: \`\${BASE}-name\`, version: BASE + '1', panes: {}, slashCommands: [{ name: 'a-command', description: 'x', handler() {} }], initialState: () => ({}) };`,
    ].join('\n'));
    const host = new PluginHost(hooks, null, { userDir });
    await host.discover();
    const listed = host.list().find(entry => entry.manifest.id === 'built-name');
    expect(listed?.plugin.name).toBe('built-name'); // the folder's name, which «/plugin activate» takes; never «a-command»
    await host.activate('built-name');
    expect(host.active()?.plugin.name).toBe('built-name');
    await host.deactivate('built-name');
  }, 20_000); // source: one child process is started; the policy's own limit is 30 s
});
