import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './desk-ledger-trim.js';

const worlds = resolve(import.meta.dir, '../../worlds');
const expectFile = join(worlds, 'expect/gate-host/desk-ledger-trim.json');

for (const { id, title } of simWorldScenarios) {
  for (const seed of [1, 2]) {
    test(`${id} (seed ${seed}): ${title}`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'desk-trim-'));
      try {
        const result = await runSimWorlds({
          worldId: 'gate-host', runId: `${id}-s${seed}`, only: id, engine: 'both', seed,
          packRoot: worlds, expectBaseFile: null, expectFile, stateRoot: root, isolate: 'inline',
        });
        expect([result.ok, result.counts.pass]).toEqual([true, 2]);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }, 60_000);
  }
}

test('DESK-TRIM-OLD-ENDED runs twice in the same folder and both runs are green', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-trim-twice-'));
  try {
    const first = await runSimWorlds({
      worldId: 'gate-host', runId: 'twice-1', only: 'DESK-TRIM-OLD-ENDED', engine: 'both', seed: 1,
      packRoot: worlds, expectBaseFile: null, expectFile, stateRoot: root, isolate: 'inline',
    });
    const second = await runSimWorlds({
      worldId: 'gate-host', runId: 'twice-2', only: 'DESK-TRIM-OLD-ENDED', engine: 'both', seed: 1,
      packRoot: worlds, expectBaseFile: null, expectFile, stateRoot: root, isolate: 'inline',
    });
    expect([first.ok, first.counts.pass, second.ok, second.counts.pass]).toEqual([true, 2, true, 2]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
