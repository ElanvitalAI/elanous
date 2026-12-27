import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'bun:test';
import { criticFixture } from './GOAL-MOTION-AV-CRITIC-LOOP-PROOF.js';
import { ALL_RECIPES } from '../../../video-pipeline/walk-line.js';
import type { Critique } from '../../../video-pipeline/recipes/av-critic.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('30-second fixture catches all five defects and rechecks only changed scenes', async () => {
  const f = await criticFixture();
  expect(f.result.outcome).toBe('pass');
  const cards = f.result.produced!.critique as Critique[];
  expect(cards).toHaveLength(5);
  expect(cards.map(c => c.issue)).toEqual([
    'Loudness out of range', 'True peak exceeds limit', 'Off-brand color token',
    'Caption overflows phone width', 'A/V offset',
  ]);
  expect(cards.map(c => [c.t_start, c.t_end])).toEqual([[0, 5], [0, 5], [5, 10], [10, 15], [16, 18]]);
  expect(cards.every(c => c.schema === 'critique@1' && c.evidence && c.repair.target_node === `scene.${c.shot_id}`)).toBe(true);
  expect(f.calls.slice(0, 4)).toEqual(['measure:audio', 'patch:audio', 'measure:audio', 'subscription-frames:audio']);
  expect(f.renders).toEqual(['scene.audio', 'scene.brand', 'scene.caption', 'scene.sync']);
  expect(f.source.clean).toEqual(f.rendered.clean);
  expect(f.calls.filter(c => c === 'measure:clean')).toHaveLength(1);
  const paid = f.events.filter(e => e.event === 'perceive.av' && e.data.mode === 'paid-av');
  expect(paid).toHaveLength(2);
  expect(paid.every(e => JSON.stringify(e.data.spans) === JSON.stringify([{ start: 16, end: 18 }]))).toBe(true);
  expect(f.result.produced!.costUsd).toBe(0.5);
  expect(f.events.at(-1)?.event).toBe('review.converged');
});

test('clean fixture has zero false positives and no regeneration', async () => {
  const f = await criticFixture({ clean: true });
  expect(f.result.outcome).toBe('pass');
  expect(f.result.produced!.critique).toEqual([]);
  expect(f.renders).toEqual([]);
});

test('repair switched off leaves the same scene RED and stops after two renders', async () => {
  const f = await criticFixture({ noRepair: true });
  expect(f.result.outcome).toBe('needs-human');
  expect(f.renders).toEqual(['scene.audio', 'scene.audio']);
  expect(f.calls.filter(c => c === 'measure:audio')).toHaveLength(3);
  expect(f.events.at(-1)?.event).toBe('autopsy.loop');
  expect(f.result.note).toContain('Regeneration cap');
});

for (const engine of ['Remotion', 'Fish Speech', 'AudioCraft', 'AudioCraft weights', 'unknown']) {
  test(`license gate refuses ${engine} before any content I/O`, async () => {
    const f = await criticFixture({ engine });
    expect(f.result.outcome).toBe('needs-human');
    expect(f.calls).toEqual([]);
  });
}
for (const engine of ['Manim', 'Three.js', 'Chatterbox']) {
  test(`MIT engine ${engine} passes`, async () => {
    expect((await criticFixture({ engine, clean: true })).result.outcome).toBe('pass');
  });
}
test('no consent, missing metrics, adapter downgrade and render failure hand off', async () => {
  const denied = await criticFixture({ rights: 'unknown' });
  expect(denied.calls).toEqual([]);
  expect(denied.result.outcome).toBe('needs-human');
  for (const options of [{ badMeasurement: true }, { monthlyRemaining: 0 }, { failRender: true }]) {
    const f = await criticFixture(options);
    expect(f.result.outcome).toBe('needs-human');
    expect(f.events.at(-1)?.event).toBe('autopsy.loop');
    expect(f.events.some(e => e.event === 'review.converged')).toBe(false);
  }
  const missing = await ALL_RECIPES['review.video']!({ workdir: '.', state: {}, log: () => {} });
  expect(missing.outcome).toBe('needs-human');
});
test('SimKit proof scene executes the production recipe', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'motion-critic-'));
  try {
    const { receipt } = await runSimKit({ ref: 'supervisors/GOAL-MOTION-AV-CRITIC-LOOP-PROOF',
      seeds: [1], isolate: 'inline', parent, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(receipt.verdict).toBe('green');
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
});

test('film budget, out-of-scope cards and flagged spans use the adapter boundary', async () => {
  const cap = await criticFixture({ filmCap: 0 });
  expect(cap.result.outcome).toBe('needs-human');
  expect(cap.calls.some(c => c.startsWith('paid-av'))).toBe(false);
  const invalid = await criticFixture({ offsetCard: true });
  expect(invalid.result.outcome).toBe('needs-human');
  expect(invalid.renders).not.toContain('scene.brand');
  const flagged = await criticFixture({ clean: true, flag: true });
  expect(flagged.result.outcome).toBe('pass');
  expect(flagged.events.some(e => e.event === 'perceive.av' && e.data.mode === 'paid-av'
    && JSON.stringify(e.data.spans) === JSON.stringify([{ start: 6, end: 7 }]))).toBe(true);
});
test('Motion graph selects the registered recipe and routes handoff', () => {
  const graph = readGraphFile(fileURLToPath(new URL('../../../../graphs/video/motion-av-review.yaml', import.meta.url)));
  expect(ALL_RECIPES[graph.nodes[0].recipe]).toBeFunction();
  expect(graph.edges[0].map).toEqual({ pass: 'reviewed', 'needs-human': 'needs-human' });
});
