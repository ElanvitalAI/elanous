import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, lstatSync, statSync, chmodSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeToolState, undoProviderTool, wireProviderTool, wiredClaudeVaultId } from './provider-tool-wiring.js';

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'claude-wiring-'));
  const root = join(home, 'instance');
  const directory = join(home, '.claude');
  mkdirSync(directory);
  return { deps: { home, root, env: {} }, path: join(directory, 'settings.json'), root };
}

test('undo restores exact bytes, or only removes our helper after later edits', () => {
  const { deps, path } = fixture();
  const original = '{ "theme": "dark" }\n';
  writeFileSync(path, original);
  wireProviderTool('claude', 'ANTHROPIC_API_KEY', deps);
  wireProviderTool('claude', 'ANTHROPIC_API_KEY_2', deps);
  expect(wiredClaudeVaultId(deps)).toBe('ANTHROPIC_API_KEY_2');
  undoProviderTool('claude', deps);
  expect(readFileSync(path, 'utf8')).toBe(original);
  wireProviderTool('claude', 'ANTHROPIC_API_KEY', deps);
  const value = JSON.parse(readFileSync(path, 'utf8')); value.theme = 'light';
  writeFileSync(path, JSON.stringify(value));
  undoProviderTool('claude', deps);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ theme: 'light' });
});

test('own helper, invalid settings and unreadable state never get overwritten', () => {
  const { deps, path, root } = fixture();
  for (const text of ['{"apiKeyHelper":"mine"}', '[]', '{']) {
    writeFileSync(path, text);
    try { wireProviderTool('claude', 'ANTHROPIC_API_KEY', deps); } catch {}
    expect(readFileSync(path, 'utf8')).toBe(text);
  }
  writeFileSync(path, '{}'); mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'ai-connect-claude.json'), '{');
  expect(claudeToolState(deps)).toBe('unknown');
  expect(() => wireProviderTool('claude', 'ANTHROPIC_API_KEY', deps)).toThrow();
  expect(readFileSync(path, 'utf8')).toBe('{}');
});

test('a settings symlink survives connection and undo', () => {
  const { deps, path } = fixture();
  const target = `${path}.target`;
  writeFileSync(target, '{}\n'); chmodSync(target, 0o640); symlinkSync(target, path);
  const linkMode = lstatSync(path).mode;
  wireProviderTool('claude', 'ANTHROPIC_API_KEY', deps);
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expect(lstatSync(path).mode).toBe(linkMode);
  expect(statSync(target).mode & 0o777).toBe(0o640);
  undoProviderTool('claude', deps);
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expect(lstatSync(path).mode).toBe(linkMode);
  expect(statSync(target).mode & 0o777).toBe(0o640);
  expect(readFileSync(target, 'utf8')).toBe('{}\n');
});


test('a damaged state cannot replace the original backup', () => {
  const { deps, path, root } = fixture();
  const original = '{ "before": true }\n';
  writeFileSync(path, original);
  wireProviderTool('claude', 'ANTHROPIC_API_KEY', deps);
  writeFileSync(join(root, 'ai-connect-claude.json'), '{');
  expect(() => wireProviderTool('claude', 'ANTHROPIC_API_KEY_2', deps)).toThrow();
  expect(readFileSync(join(root, 'ai-connect-backups', 'claude-settings'), 'utf8')).toBe(original);
});

test('undo keeps the formatting of later edits and leaves a replacement helper alone', () => {
  const { deps, path } = fixture();
  writeFileSync(path, '{}\n');
  wireProviderTool('claude', 'ANTHROPIC_API_KEY', deps);
  writeFileSync(path, '{"theme":"light",\n "apiKeyHelper":"eln ai key-helper ANTHROPIC_API_KEY",\n "keep":[1, 2]}\n');
  undoProviderTool('claude', deps);
  expect(readFileSync(path, 'utf8')).toBe('{"theme":"light",\n "keep":[1, 2]}\n');
  wireProviderTool('claude', 'ANTHROPIC_API_KEY', deps);
  const own = '{"theme":"light", "apiKeyHelper":"my-helper"}\n';
  writeFileSync(path, own);
  undoProviderTool('claude', deps);
  expect(readFileSync(path, 'utf8')).toBe(own);
});

test('undo remembers the decline and an untracked helper can only be removed', () => {
  const { deps, path, root } = fixture();
  const original = '{"keep":true}\n';
  writeFileSync(path, original);
  wireProviderTool('claude', 'ANTHROPIC_API_KEY', deps);
  expect(undoProviderTool('claude', deps)).toBe(true);
  expect(claudeToolState(deps)).toBe('declined');
  expect(undoProviderTool('claude', deps)).toBe(false);
  writeFileSync(path, '{"keep":true,"apiKeyHelper":"eln ai key-helper ANTHROPIC_API_KEY"}\n');
  expect(claudeToolState(deps)).toBe('unknown');
  expect(() => wireProviderTool('claude', 'ANTHROPIC_API_KEY', deps)).toThrow('undo it first');
  expect(undoProviderTool('claude', deps)).toBe(true);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ keep: true });
  expect(claudeToolState(deps)).toBe('declined');
  expect(JSON.parse(readFileSync(join(root, 'ai-connect-claude.json'), 'utf8'))).toEqual({ status: 'declined' });
});


test('losing the state record leaves an unknown helper that off can remove', () => {
  const { deps, path, root } = fixture();
  writeFileSync(path, '{"personal":"keep"}\n');
  wireProviderTool('claude', 'ANTHROPIC_API_KEY', deps);
  const backup = join(root, 'ai-connect-backups', 'claude-settings');
  expect(existsSync(backup)).toBe(true);
  rmSync(join(root, 'ai-connect-claude.json'));
  expect(claudeToolState(deps)).toBe('unknown');
  expect(() => wireProviderTool('claude', 'ANTHROPIC_API_KEY_2', deps)).toThrow('undo it first');
  expect(undoProviderTool('claude', deps)).toBe(true);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ personal: 'keep' });
  expect(claudeToolState(deps)).toBe('declined');
  expect(existsSync(backup)).toBe(false);
});
