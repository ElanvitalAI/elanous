import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

describe('OP-PULSE-MAIL-KIND-CONTRACT-E4 — seat-mail-roundtrip R-PULSE-KIND scenes', () => {
  for (const only of ['R-PULSE-KIND', 'R-PULSE-KIND-UNMARKED'] as const) {
    test(`${only} passes across seeds 1..5 on both legacy and graph engines`, async () => {
      for (const seed of [1, 2, 3, 4, 5]) {
        const stateRoot = mkdtempSync(join(tmpdir(), `pulse-kind-e4-${only}-s${seed}-`));
        try {
          const result = await runSimWorlds({
            worldId: 'seat-mail-roundtrip',
            seed,
            engine: 'both',
            only,
            stateRoot,
            runId: `pulse-kind-${only}-s${seed}`,
            expectBaseFile: null,
            isolate: 'inline',
          });
          expect(result.ok).toBe(true);
          expect(result.counts.pass).toBe(2);
          expect(result.counts.regression).toBe(0);
          expect(result.counts['infra-error']).toBe(0);
        } finally {
          rmSync(stateRoot, { recursive: true, force: true });
        }
      }
    });
  }
});
