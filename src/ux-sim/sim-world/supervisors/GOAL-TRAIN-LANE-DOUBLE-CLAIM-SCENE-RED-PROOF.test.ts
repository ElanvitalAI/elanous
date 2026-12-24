import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('train boarding and graph claims exclude each other on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'train-lane-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-TRAIN-LANE-DOUBLE-CLAIM-SCENE-RED-PROOF',
      stateRoot, runId: 'train-lane-proof', engine: 'both', seed: 1,
      expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'], ['graph', 'pass'],
    ]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'train.lane.double-claim.scene.red.proof')).toMatchObject([{
        data: {
          u1: { boardedPr: 46101, servedPr: 46102, freePr: 46103, landed: [46102, 46103], boardedLandingRows: 0, decision: { action: 'wait' } },
          u2: { claimedPr: 47110, readyPr: 47111, boarded: [47111] },
          control: { landed: [46101, 46102, 46103] },
        },
      }]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
