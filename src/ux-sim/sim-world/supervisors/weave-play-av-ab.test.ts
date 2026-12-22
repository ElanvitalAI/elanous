import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { callComparison, fixtureAsk, fixturePorts } from './weave-play-av-ab.js';

test('SimKit: real Play entry judges pacing and records timecoded evidence', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'weave-av-proof-'));
  try {
    const output = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: SIM_WORLD_PACK_ROOT,
      only: 'GOAL-WEAVE-PLAY-AV-AB-PROOF', seed: 1, engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/weave-play-av-ab.json'), expectBaseFile: null, runDir });
    expect(output.rows.map(r => [r.actual, r.verdict])).toEqual([['pass', 'pass'], ['pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 180_000);

test('rights, deny list and invalid events refuse before any rendering', async () => {
  const trace: string[] = [];
  for (const engine of ['Remotion', 'Fish Speech', 'AudioCraft', 'unknown']) {
    const ask = fixtureAsk(); ask.treatments[0].engine = engine;
    expect((await callComparison(tmpdir(), ask, fixturePorts(trace))).card.status).toBe('needs-human');
  }
  for (const patch of [{ rights: 'unconsented' }, { beatsMs: [] }, { durationMs: -1 }, { beatsMs: [1000, 500] }]) {
    expect((await callComparison(tmpdir(), { ...fixtureAsk(), ...patch }, fixturePorts(trace))).card.status).toBe('needs-human');
  }
  expect(trace).toEqual([]);
});

test('unavailable adapter, bad renders, missing evidence and frame-only review never claim a winner', async () => {
  const ask = fixtureAsk();
  expect((await callComparison(tmpdir(), ask)).card.status).toBe('needs-human');
  const ports = fixturePorts([]);
  for (const overrides of [
    { render: async () => ({ audio: 'different', video: 'fixture:x', cutsMs: [500] }) },
    { perceive: async () => ({ audioSupported: true, events: [] }) },
    { perceive: async () => ({ audioSupported: false, events: [] }) },
    { render: async () => { throw new Error('engine failed'); } },
  ]) expect((await callComparison(tmpdir(), ask, { ...ports, ...overrides })).card.status).toBe('needs-human');
});

test('swapping the defect swaps the winner; paid requests contain only flagged time windows', async () => {
  const ask = fixtureAsk(); ask.treatments[0].recipe = { delay: 250 }; ask.treatments[1].recipe = { delay: 0 };
  const ports = fixturePorts([]);
  const card = (await callComparison(tmpdir(), ask, { ...ports, async perceive(r) {
    if (r.mode === 'flagged-av') expect(r.spans).toEqual([
      { startMs: 420, endMs: 830 }, { startMs: 920, endMs: 1330 }, { startMs: 1420, endMs: 1830 },
    ]);
    return ports.perceive(r);
  } })).card;
  expect(card.winner).toBe('B');
  expect(card.evidence[0]).toEqual({ treatment: 'A', atMs: 500, cutMs: 750, offsetMs: 250 });
});

test('deterministic QC stops provider calls; exact A/A never escalates to paid AV', async () => {
  const trace: string[] = [];
  const ports = fixturePorts(trace);
  const bad = await callComparison(tmpdir(), fixtureAsk(), { ...ports,
    render: async () => ({ audio: fixtureAsk().audio, video: 'fixture:bad', cutsMs: [500] }),
  });
  expect(bad.card.status).toBe('needs-human');
  expect(trace).toEqual([]);
  const aa = await callComparison(tmpdir(), fixtureAsk(0), ports);
  expect(aa.card.summary).toBe('No difference.');
  expect(trace).toEqual(['render:A', 'render:B', 'subscription-frames']);
});
