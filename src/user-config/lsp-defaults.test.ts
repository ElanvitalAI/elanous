import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { __resetRetiredConfigKeysObservationForTests, buildUserConfig, findRetiredConfigKeysInFile, saveUserConfig } from '../user-config.js';
import { runWithUserConfigSnapshot } from './reader.js';
import { debug } from '../debug/log.js';
import { resolveLanguageByName, resolveLanguageForFile } from '../skills/tools/lsp/server-registry.js';
import { dispatchLsp } from '../skills/tools/lsp/index.js';
import { lspIdleReapMs } from '../skills/tools/lsp/pool.js';

const reason = '기본값 코드화 — 지워도 된다 (2026-12-04 CONFIG-TO-DEFAULTS)';
const paths = ['lsp.enabled', 'lsp.idleTimeoutMs', 'lsp.workspaceSymbolLanguage',
  ...['typescript', 'python', 'rust'].flatMap(language => ['command', 'args', 'extensions'].map(key => `lsp.${language}.${key}`))];

test('loads legacy LSP config while retiring all 12 paths and omitting them from effective config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lsp-defaults-'));
  const path = join(dir, 'config.json');
  const events: unknown[] = [];
  const original = debug.log;
  debug.log = ((category, event, data) => { if (category === 'user-config.retired' && event === 'retired-key-present') events.push(data); }) as typeof debug.log;
  __resetRetiredConfigKeysObservationForTests();
  try {
    const server = { command: 'custom', args: ['--custom'], extensions: ['custom'] };
    writeFileSync(path, JSON.stringify({ lsp: { enabled: false, idleTimeoutMs: 9999, workspaceSymbolLanguage: 'rust', typescript: server, python: server, rust: server }, intake: { briefingTopic: 'preserved' } }));
    const config = buildUserConfig(path);
    expect(findRetiredConfigKeysInFile(path).filter(entry => paths.includes(entry.path))).toEqual(paths.map(path => ({ path, reason })));
    expect(events).toEqual([{ paths }]);
    buildUserConfig(path);
    expect(events).toEqual([{ paths }]);
    expect(config.lsp).toEqual({});
    runWithUserConfigSnapshot(config, () => {
      const expected = {
        typescript: { command: 'typescript-language-server', args: ['--stdio'], extensions: ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'] },
        python: { command: 'pyright-langserver', args: ['--stdio'], extensions: ['py'] },
        rust: { command: 'rust-analyzer', args: [], extensions: ['rs'] },
      } as const;
      for (const language of ['typescript', 'python', 'rust'] as const) {
        expect(resolveLanguageByName(language)).toMatchObject({ language, ...expected[language] });
        for (const extension of expected[language].extensions) expect(resolveLanguageForFile(`sample.${extension.toUpperCase()}`)?.language).toBe(language);
      }
      expect(resolveLanguageForFile('sample.unknown')).toBeNull();
    });
    expect(config.intake.briefingTopic).toBe('preserved');
    saveUserConfig(config, path);
    expect(JSON.parse(readFileSync(path, 'utf8')).lsp).toEqual({});
  } finally {
    debug.log = original;
    __resetRetiredConfigKeysObservationForTests();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('preserves language disable switches across save and workspace dispatch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lsp-disable-'));
  const path = join(dir, 'config.json');
  try {
    writeFileSync(path, JSON.stringify({ lsp: { typescript: false, python: false } }));
    const config = buildUserConfig(path);
    expect(config.lsp).toEqual({ typescript: false, python: false });
    await runWithUserConfigSnapshot(config, async () => {
      expect(resolveLanguageForFile('x.ts')).toBeNull();
      expect(resolveLanguageForFile('x.py')).toBeNull();
      expect(resolveLanguageForFile('x.rs')?.language).toBe('rust');
      await expect(dispatchLsp({ operation: 'workspaceSymbol', query: 'x' })).rejects.toThrow("default language 'typescript'");
    });
    saveUserConfig(config, path);
    expect(JSON.parse(readFileSync(path, 'utf8')).lsp).toEqual({ typescript: false, python: false });
    expect(buildUserConfig(path).lsp).toEqual(config.lsp);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('idle reap window comes from graphs/policies/lsp.yaml (10 min) · a malformed pack throws · no config reader', () => {
  expect(lspIdleReapMs()).toBe(600_000);
  const dir = mkdtempSync(join(tmpdir(), 'lsp-policy-'));
  try {
    const bad = join(dir, 'lsp.yaml');
    writeFileSync(bad, 'version: 1\npool:\n  idle_reap_min: 0\n');
    expect(() => lspIdleReapMs(bad)).toThrow('idle_reap_min');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(readFileSync(new URL('../skills/tools/lsp/pool.ts', import.meta.url), 'utf8')).not.toContain('getUserConfig');
});
