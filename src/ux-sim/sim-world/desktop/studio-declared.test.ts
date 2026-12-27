import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { PluginHost } from '../../../plugins/core/host.js';
import { resetPromptBankStoreForTests } from '../../../prompt-bank/store.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './studio-declared.js';
import { simWorldScenarios as promiseScenarios } from './promise-kept-studio-declared.js';

test('invalid declarations never import their code, while legacy code really loads', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-declared-test-'));
  const previous = getTestStateRoot();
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
    expect(readFileSync(join(fixtures, 'legacy.loaded'), 'utf8')).toBe('loaded');

    // Positive control: repair only the invalid declarations and discover again.
    // The same files must now execute, proving that missing markers above are meaningful.
    for (const id of ['unknown-pack', 'bad-mode']) {
      const path = join(fixtures, id, 'plugin.json');
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      manifest.studio.packs = [];
      manifest.studio.access = { mode: 'free' };
      writeFileSync(path, JSON.stringify(manifest));
    }
    await host.discover();
    for (const id of ['unknown-pack', 'bad-mode']) {
      expect(host.list().some(entry => entry.manifest.id === id)).toBe(true);
      expect(readFileSync(join(fixtures, `${id}.loaded`), 'utf8')).toBe('loaded');
    }
  } finally {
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
