import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { PluginHost } from '../../../plugins/core/host.js';
import { resetPromptBankStoreForTests } from '../../../prompt-bank/store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './studio-declared.js';
import { simWorldScenarios as promiseScenarios } from './promise-kept-studio-declared.js';

// source: #56149
test('outside studio containment proof runs through the sim CLI', async () => {
  const result = await simCli(['sim', 'run', 'desktop/STUDIO-OTHERS-STAY-CONTAINED'], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 120_000 });
  expect(result.exitCode).toBe(0);
  expect(result.stdout + result.stderr).toContain('GREEN desktop:desktop/STUDIO-OTHERS-STAY-CONTAINED');
}, 120_000);

// source: #65872
test('studio repair proof runs through the sim CLI', async () => {
  const result = await simCli(['sim', 'run', 'supervisors/GOAL-LAND-REPAIR-65872-PROOF', '--cell', 'GOAL-LAND-REPAIR-65872-PROOF'], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 120_000 });
  expect(result.exitCode).toBe(0);
  expect(result.stdout + result.stderr).toContain('GREEN supervisors:supervisors/GOAL-LAND-REPAIR-65872-PROOF');
}, 120_000);

test('invalid declarations never import their code and legacy is listed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-declared-test-'));
  const previous = getTestStateRoot();
  const previousXdg = process.env.XDG_DATA_HOME;
  resetPromptBankStoreForTests();
  process.env.XDG_DATA_HOME = root;
  setTestStateRoot(root);
  try {
    const checks = new Map<string, unknown>();
    const scenario = simWorldScenarios.find(row => row.id === 'STUDIO-DECLARED')!;
    const result = await scenario.run({
      universeRoot: root,
      recorder: { event: (_kind: string, data: { name: string; actual: unknown }) => checks.set(data.name, data.actual) },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    const fixtures = join(root, 'studio-fixtures');
    const messages: string[] = [];
    const host = new PluginHost({ log: message => messages.push(message), hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null,
      { userDir: fixtures, packsDir: join(fixtures, 'packs') });
    await host.discover();
    for (const id of ['unknown-pack', 'bad-mode']) {
      expect(checks.get(`${id} not listed`)).toBe(false);
      expect(host.list().some(entry => entry.manifest.id === id)).toBe(false);
      expect(existsSync(join(fixtures, `${id}.loaded`))).toBe(false);
    }
    expect(messages.some(message => message.includes('unknown-pack') && message.includes('studio.packs[0]') && message.includes('missing-pack'))).toBe(true);
    expect(messages.some(message => message.includes('bad-mode') && message.includes('studio.access.mode') && message.includes('freemium'))).toBe(true);
    expect(checks.get('legacy plugin loaded')).toBe(true);
    expect(host.list().some(entry => entry.manifest.id === 'legacy')).toBe(true);

    // Positive control: repair the declarations, discover, then activate.
    // Execution is required on activation, not immediately after discovery.
    for (const id of ['unknown-pack', 'bad-mode']) {
      const path = join(fixtures, id, 'plugin.json');
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      manifest.studio.packs = [];
      manifest.studio.access = { mode: 'free' };
      writeFileSync(path, JSON.stringify(manifest));
    }
    await host.discover();
    // A repaired studio remains isolated; an unsupported boundary must fail closed.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
      for (const id of ['unknown-pack', 'bad-mode']) {
        expect(host.list().some(entry => entry.manifest.id === id)).toBe(true);
        await expect(host.activate(id)).rejects.toThrow('restricted studio boundary');
        expect(existsSync(join(fixtures, `${id}.loaded`))).toBe(false);
      }
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    // Execute the identical fixture as a legacy plugin: isolated studios cannot write host markers.
    for (const id of ['unknown-pack', 'bad-mode']) {
      const path = join(fixtures, id, 'plugin.json');
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      delete manifest.studio;
      writeFileSync(path, JSON.stringify(manifest));
    }
    await host.discover();
    for (const id of ['unknown-pack', 'bad-mode']) {
      expect(host.list().some(entry => entry.manifest.id === id)).toBe(true);
      await host.activate(id);
      expect(readFileSync(join(fixtures, `${id}.loaded`), 'utf8')).toBe('loaded');
      await host.deactivate(id);
    }
  } finally {
    resetPromptBankStoreForTests();
    if (previousXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previousXdg;
    setTestStateRoot(previous ?? null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('studio scenario accepts discovery without legacy execution', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-lazy-discovery-'));
  const previous = getTestStateRoot();
  setTestStateRoot(root);
  const discover = PluginHost.prototype.discover;
  const spy = spyOn(PluginHost.prototype, 'discover').mockImplementation(async function (this: PluginHost) {
    await discover.call(this);
    // Model the observable boundary of execution-free discovery on current main.
    rmSync(join(root, 'studio-fixtures', 'legacy.loaded'), { force: true });
  });
  try {
    const result = await simWorldScenarios.find(row => row.id === 'STUDIO-DECLARED')!.run({
      universeRoot: root,
      recorder: { event: () => {} },
    } as unknown as SimWorldScenarioContext);
    expect(existsSync(join(root, 'studio-fixtures', 'legacy.loaded'))).toBe(false);
    expect(result).toEqual({ ok: true });
  } finally {
    spy.mockRestore();
    setTestStateRoot(previous ?? null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('valid missing packs stay visible and activate after installation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-promise-test-'));
  const previous = getTestStateRoot();
  const previousXdg = process.env.XDG_DATA_HOME;
  resetPromptBankStoreForTests();
  process.env.XDG_DATA_HOME = root;
  setTestStateRoot(root);
  try {
    const checks = new Map<string, unknown>();
    const scenario = promiseScenarios.find(row => row.id === 'PROMISE-KEPT-STUDIO-DECLARED')!;
    const result = await scenario.run({
      universeRoot: root,
      recorder: { event: (_kind: string, data: { name: string; actual: unknown }) => checks.set(data.name, data.actual) },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    expect(checks.get('unknown pack remains visible')).toEqual(['missing-pack']);
    expect(checks.get('missing pack listed')).toEqual(['promise-missing-pack']);
    expect(checks.get('switch names indexed missing pack')).toBe(true);
    expect(checks.get('studio activates after install')).toBe(true);
  } finally {
    resetPromptBankStoreForTests();
    if (previousXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previousXdg;
    setTestStateRoot(previous ?? null);
    rmSync(root, { recursive: true, force: true });
  }
});
