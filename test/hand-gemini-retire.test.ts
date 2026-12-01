import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { ACP_BACKENDS, ACP_BACKEND_ALIASES, getAcpBackend, listAcpBackends } from '../src/acp/backend-registry.js';

test('retired Gemini ACP cannot be discovered or selected by alias', () => {
  expect(Object.hasOwn(ACP_BACKENDS, 'gemini')).toBe(false);
  expect(Object.values(ACP_BACKEND_ALIASES)).not.toContain('gemini');
  expect(listAcpBackends({ includeGated: true }).map(b => b.id)).not.toContain('gemini');
  expect(() => getAcpBackend('gemini')).toThrow(/Unknown ACP backend/);
  expect(() => getAcpBackend('gm')).toThrow(/Unknown ACP backend/);
});

test('PTY mission registry does not map Gemini to agy', () => {
  const source = readFileSync(new URL('../src/agent-mission/driver.ts', import.meta.url), 'utf8');
  const registry = source.match(/const AGENT_BACKENDS: Record<string, AgentBackend> = \{([\s\S]*?)\n\};/);
  expect(registry).not.toBeNull();
  expect(registry![1]).not.toMatch(/\bgemini\s*:/);
  expect(registry![1]).toMatch(/\bcodex\s*:/);
});
