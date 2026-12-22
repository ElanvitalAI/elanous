import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the auto-compact policy scene records defaults, preferences and decisions in both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'auto-compact-policy-'));
  const cell = 'CFG-DEFAULT-AUTOCOMPACT-R2-1';
  try {
    const summary = await runSimWorlds({
      worldId: 'config', only: cell, stateRoot, runId: 'auto-compact-policy', engine: 'both',
      seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const done = events.filter(event => event.kind === 'done-when');
      expect(done).toMatchObject([
        { data: {
          cell, synthetic: true, pass: true, ratchetExitCode: 0,
          defaults: { preserveFirstN: 1, preserveLastN: 4, triggerRatio: 0.85 },
          preferences: { preserveFirstN: 1, preserveLastN: 4, triggerRatio: 0.85 },
          defaultDecision: { fire: false, reason: 'under-threshold', preserveLastN: 4 },
          preferenceDecision: { fire: true, reason: 'threshold-exceeded', preserveLastN: 4 },
        } },
      ]);
      const { defaultDecision, preferenceDecision, saved } = done[0].data;
      expect(saved).toEqual({ workingBudgetTokens: Math.floor(defaultDecision.maxTokens * 0.9) });
      expect(preferenceDecision.maxTokens).toBe(saved.workingBudgetTokens);
      expect(preferenceDecision.usedTokens).toBe(defaultDecision.usedTokens);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
