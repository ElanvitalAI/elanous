import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const id = 'PROMISE-KEPT-WATCH-ELANOUS-VOICE-COMMAND';
const ref = `supervisors/${id}`;

test('PROMISE-KEPT-WATCH-ELANOUS-VOICE-COMMAND is registered with an explicit product failure', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  expect(read(`src/ux-sim/worlds/expect/supervisors/${id}.json`).entries[ref]).toMatchObject({
    expect: 'red',
    redReason: 'PRODUCT: watchOS complication KPI is absent',
  });
}, 30_000);

test('PROMISE-KEPT-WATCH-ELANOUS-VOICE-COMMAND records the real Nexus route for seeds 1..3 and stays red only for the missing complication', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'promise-kept-watch-elanous-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const expectFile = join(stateRoot, 'expect.json');
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: {
      [ref]: {
        expect: 'red',
        reason: 'PRODUCT: the executable watch handoff is measured, but the shipped watch target has no KPI complication implementation.',
        redReason: 'PRODUCT: watchOS complication KPI is absent',
      },
    } }), 'utf8');
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: id,
        expectBaseFile: null,
        runId: `${id}-seed-${seed}`,
        stateRoot,
        packRoot,
        expectFile,
        isolate: 'inline',
      });
      expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
        [id, 'legacy', 'red', 'fail', 'xfail'],
        [id, 'graph', 'red', 'fail', 'xfail'],
      ]);
      expect(summary.ok).toBe(true);
      expect(summary.scenarios.every(({ observedReason }) => observedReason === 'PRODUCT: watchOS complication KPI is absent')).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
