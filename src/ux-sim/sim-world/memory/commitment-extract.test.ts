import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const scenario = 'CLASSIC-DEL-SHIMS-COMMITMENT-1';

test('the registered scene records only the real commitment from each synthetic reply', async () => {
  const root = mkdtempSync(join(tmpdir(), 'commitment-extract-sim-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { scenarios } = await runSimWorlds({
        worldId: 'memory',
        seed,
        engine: 'both',
        only: scenario,
        stateRoot: root,
        runId: `commitment-extract-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });

      expect(scenarios.map(({ engine, verdict }) => [engine, verdict])).toEqual([
        ['legacy', 'pass'],
        ['graph', 'pass'],
      ]);
      for (const { dir } of scenarios) {
        const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n')
          .map((line) => JSON.parse(line));
        const text = `report back in ${seed} minutes`;
        expect(events.filter(({ kind }) => kind === 'commitment:extracted')).toEqual([
          expect.objectContaining({
            data: {
              commitments: [{
                text,
                evidence: `Next step: ${text}.`,
                pattern: 'declared-next-step',
                waitHint: { kind: 'time', minutes: seed },
              }],
            },
          }),
        ]);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
