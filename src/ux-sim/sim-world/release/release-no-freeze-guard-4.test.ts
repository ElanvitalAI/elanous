import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

import type { CutPinEvidence } from './release-no-freeze-guard-4.js';

test('RELEASE-NO-FREEZE-GUARD-4: advancing main leaves the release branch at its original cut', async () => {
  const stateRoot = mkdtempSync('/tmp/sim-release-cut-pin-');
  try {
    const summary = await runSimWorlds({
      worldId: 'release',
      only: 'RELEASE-NO-FREEZE-GUARD-4',
      seed: 1,
      engine: 'both',
      stateRoot,
      isolate: 'inline',
      expectBaseFile: null,
      runId: 'test-release-cut-pin',
    });
    expect(summary.scenarios).toHaveLength(2);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map((line) => JSON.parse(line) as { kind: string; data: CutPinEvidence });
      const evidence = events.find((event) => event.kind === 'release.cut-pin-verified')?.data;
      expect(evidence).toBeDefined();
      expect(evidence!.cutSha).toMatch(/^[0-9a-f]{40}$/);
      expect(evidence!.mainAfter).not.toBe(evidence!.mainAtCut);
      expect(evidence!.branchAfter).toBe(evidence!.cutSha);
      expect(evidence!.reusedSha).toBe(evidence!.cutSha);
      expect(row.verdict).toBe('pass');
    }
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
