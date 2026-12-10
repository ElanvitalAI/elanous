import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('REVIEW-WAIVER-RACE-AI-FALLBACK-1 proves card FAIL ordering and AI-error template delegation', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-waiver-race-ai-fallback-1-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'self-dev',
      seed: 1,
      engine: 'both',
      only: 'REVIEW-WAIVER-RACE-AI-FALLBACK-1',
      expectBaseFile: null,
      runId: 'review-waiver-race-ai-fallback-1',
      stateRoot,
      isolate: 'inline',
    });
    expect(summary.scenarios.map((row) => row.verdict)).toEqual(['pass', 'pass']);
    const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('review-waiver-race-ai-fallback-1:verified');
    expect(events).toContain('"waiverSource":"template"');
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
