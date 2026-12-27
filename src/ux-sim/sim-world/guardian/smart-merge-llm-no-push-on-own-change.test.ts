// SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE (r2 repair #47547): the guardian scenario's independent registration —
// worlds/packs/guardian/smart-merge-llm-no-push-on-own-change.yaml + the green expectation in
// worlds/expect/guardian/smart-merge-llm-no-push-on-own-change.json — is the guardian verification entrypoint;
// the land scene importing the module preserves neither. This runs the real kernel entrypoint for that pack row.
import { test, expect, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

setDefaultTimeout(240_000);

for (const seed of [1, 2, 3]) {
  test(`guardian/SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE passes both engines seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'sim-smart-merge-llm-'));
    try {
    const result = await runSimWorlds({ worldId: 'guardian', seed, engine: 'both', only: 'SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE-GUARDIAN', stateRoot, runId: `smart-merge-llm-s${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE-GUARDIAN', 'pass', null],
        ['graph', 'SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE-GUARDIAN', 'pass', null],
      ]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });
}
