import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recoverProjectTokens, simWorldScenarios } from './design-project-reverse-tokens.js';
import type { SimWorldScenarioContext } from '../types.js';

describe('design project reverse scenario', () => {
  test('read failure is a failed run and never a passed assertion', () => {
    const result = recoverProjectTokens('unused', 'styles/tokens.css', () => { throw new Error('injected read failure'); });
    expect(result.ok).toBe(false);
    expect(result.assertionPassed).toBe(false);
  });
  test('wrong content does not pass the independent assertion', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reverse-token-'));
    const fixture = join(dir, 'tokens.css');
    writeFileSync(fixture, ':root { --accent: #000; }');
    const result = recoverProjectTokens(fixture, 'styles/tokens.css', path => readFileSync(path, 'utf8'));
    expect(result.ok).toBe(true);
    expect(result.assertionPassed).toBe(false);
  });
  test('scenario records empty and injected failure observations', async () => {
    const root = mkdtempSync(join(tmpdir(), 'reverse-world-'));
    mkdirSync(root, { recursive: true });
    const events: Array<{ kind: string; data: any }> = [];
    const recorder = { step() {}, event(kind: string, data: any) { events.push({ kind, data }); } };
    const result = await simWorldScenarios[0].run({ universeRoot: root, recorder } as unknown as SimWorldScenarioContext);
    expect(result.ok).toBe(true);
    const empty = events.find(event => event.kind === 'design.reverse.empty');
    expect(empty?.data.files).toBe(0);
    expect(empty?.data.emptyFile).toBe(0);
    expect(events).toContainEqual({ kind: 'design.reverse.read-failure', data: { ok: false, assertionPassed: false } });
  });
});
