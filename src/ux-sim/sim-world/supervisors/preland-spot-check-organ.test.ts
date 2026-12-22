import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './preland-spot-check-organ.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'preland-organ-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'graph', only: scene.id,
      stateRoot: root, runId: scene.id, expectBaseFile: null, isolate: 'inline', env: { ELANOUS_CONFIG_DIR: root } });
    expect(result.scenarios.map(s => [s.verdict, s.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('verdict persistence failure cannot feed GREEN to the land lane', async () => {
  const root = mkdtempSync(join(tmpdir(), 'preland-write-'));
  try {
    mkdirSync(join(root, 'land-graph', 'preland-verdicts.jsonl'), { recursive: true });
    const logs: string[] = [];
    const gate = mainRatchetGate(root, () => 'main', async () => [], line => logs.push(line));
    const result = await gate.compare('main', { rc: 0, out: '' }, async () => { throw Error('unexpected baseline'); },
      { cars: [{ pr: 1, head: 'head' }], commit: 'merge', gate: 'ratchet' });
    expect(result.rc).not.toBe(0);
    expect(logs.some(line => line.includes('baseline unavailable'))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
