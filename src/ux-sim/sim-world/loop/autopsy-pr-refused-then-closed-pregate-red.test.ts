import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';
import { simWorldScenarios } from './autopsy-pr-refused-then-closed-pregate-red.js';

const fixture = (parse(readFileSync(new URL('../../worlds/packs/desktop/desktop-browser-return-visible.yaml', import.meta.url), 'utf8')) as { fixture: { cli_timeout_ms: number; test_timeout_ms: number } }).fixture;

test('tree CLI executes the actual autopsy classification scene in an isolated universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'autopsy-pregate-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const runId = `autopsy-${seed}`;
      const result = await simCli([`--test=${root}`, '--config-dir', root, 'sim', 'world', 'run', 'loop', '--only', simWorldScenarios[0]!.id, '--engine', 'legacy', '--seed', String(seed), '--run-id', runId],
        { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: fixture.cli_timeout_ms });
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
      expect(summary.scenarios.map((row: { scenario: string; verdict: string }) => [row.scenario, row.verdict])).toEqual([['AUTOPSY-PR-REFUSED-THEN-CLOSED-PREGATE-RED', 'pass']]);
      const events = readFileSync(join(root, 'sim-world', runId, simWorldScenarios[0]!.id, 'events.jsonl'), 'utf8');
      expect(events).toContain('pr:refused-then-closed:pregate-red');
      expect(events).toContain('unclassified');
      expect(events).toContain('pregate RED 영수증과 실패 단계');
      expect(events).toContain('원인을 추측하지 말고');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, fixture.test_timeout_ms);
