// PLUGIN-FIRST-RUN (0.4.9 P1): unit & isolated sandbox verification tests for `eln plugin try <id>`.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  capturePluginTrySnapshot,
  formatPluginTryReport,
  tryPluginFirstRun,
} from './plugin-try.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const FORBIDDEN_INTERNAL_JARGON = [
  'pregate',
  'ratchet',
  'fed-state',
  'seat-state',
  'HAND-',
  'cell:',
  'DSP',
  'JUD',
];

describe('PLUGIN-FIRST-RUN (`eln plugin try <id>` 3-step isolated walkthrough)', () => {
  test('runs guardian end-to-end (simulate -> install -> live) in a fresh sandbox with plain-English output and terminal snapshot', async () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'plugin-first-run-test-'));
    temps.push(sandbox);

    const result = await tryPluginFirstRun('guardian', { stateRoot: sandbox, seed: 1 });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.pluginId).toBe('guardian');
    // The version is compiled from graphs/loop-agents/guardian/agent.yaml — read the committed manifest, not a literal.
    const guardianManifest = JSON.parse(readFileSync(resolve(import.meta.dir, '../../../plugins/guardian/plugin.json'), 'utf8')) as { version: string };
    expect(result.pluginVersion).toBe(guardianManifest.version);
    expect(result.triggerStage).toBe('live');
    expect(result.steps).toHaveLength(3);
    expect(result.steps.every((s) => s.status === 'pass')).toBe(true);

    const report = formatPluginTryReport(result);
    expect(report).toContain('Step 1/3 [PASS] Simulate:');
    expect(report).toContain('Step 2/3 [PASS] Install:');
    expect(report).toContain('Step 3/3 [PASS] Enable live mode:');
    expect(report).toContain('Status: Ready & live in isolated sandbox');
    expect(report).toContain('Your main workspace was not modified.');

    // User-facing copy must be English with zero internal jargon
    for (const term of FORBIDDEN_INTERNAL_JARGON) {
      expect(report).not.toContain(term);
    }
    expect(/[\uAC00-\uD7A3]/.test(report)).toBe(false);

    // PTY-style fixed-width snapshot check
    const snapshot = capturePluginTrySnapshot(result);
    const lines = snapshot.split('\n');
    expect(lines[0]!.startsWith('+--')).toBe(true);
    expect(lines.at(-1)!.endsWith('--+')).toBe(true);
    expect(snapshot).toContain('Step 1/3 [PASS]');
    expect(snapshot).toContain('Step 2/3 [PASS]');
    expect(snapshot).toContain('Step 3/3 [PASS]');
  });

  test('fails closed with plain-English guidance when plugin id does not exist', async () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'plugin-first-run-missing-'));
    temps.push(sandbox);

    const result = await tryPluginFirstRun('nonexistent-plugin-xyz', { stateRoot: sandbox });
    expect(result.ok).toBe(false);
    expect(result.steps[0]!.status).toBe('fail');
    expect(result.steps[1]!.status).toBe('skipped');
    expect(result.steps[2]!.status).toBe('skipped');

    const report = formatPluginTryReport(result);
    expect(report).toContain('was not found');
    expect(report).toContain('Step 1/3 [FAIL]');
    expect(/[\uAC00-\uD7A3]/.test(report)).toBe(false);
  });
});
