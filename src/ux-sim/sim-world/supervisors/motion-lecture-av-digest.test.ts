import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { executeKitNode } from '../../../graph-runner/kit-node-kinds.js';
import { createMotionLectureNode } from '../../../kit/motion-lecture/digest.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios, lectureEvents, request } from './GOAL-MOTION-LECTURE-AV-DIGEST-PROOF.js';

test('MOTION-LECTURE-AV-DIGEST real entry: synthetic ten-minute own lecture and handoffs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lecture-proof-'));
  try {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot: dir,
      world: 'supervisors', scenarioId: 'GOAL-MOTION-LECTURE-AV-DIGEST-PROOF', engine: 'legacy', seed: 1,
      random: () => 0, device: () => { throw new Error('Unexpected device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: { event: (_name: string, data: unknown) => { events.push(data); } } as SimWorldScenarioContext['recorder'],
    });
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([expect.objectContaining({ chapters: 6, cues: 6, paidCalls: 0 })]);
    // The registered production entry uses the explicit stub until the upstream adapter lands.
    expect(await executeKitNode(request(dir))).toMatchObject({ ok: false, outcome: 'handoff', result: { reason: 'adapter-unavailable' } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('malformed timing, missing speech, non-Korean evidence and transport failure never deliver', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lecture-invalid-'));
  try {
    for (const events of [[], lectureEvents.filter(e => e.kind !== 'speech'),
      lectureEvents.map(e => ({ ...e, startSec: NaN })),
      lectureEvents.map(e => ({ ...e, endSec: 601 })),
      lectureEvents.map(e => ({ ...e, language: 'en' }))]) {
      const node = createMotionLectureNode(async () => ({ node: 'perceive.av', mode: 'audio-video', events }));
      expect((await node(request(dir))).ok).toBe(false);
    }
    const failed = createMotionLectureNode(async () => { throw new Error('private provider failure'); });
    const r = await failed(request(dir));
    expect(r).toMatchObject({ ok: false, result: { reason: 'perception-failed' } });
    expect(JSON.stringify(r)).not.toContain('private provider failure');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('shipped graph reaches the registered node in an isolated state root', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lecture-graph-'));
  try {
    const req = request(dir);
    const state = await runGraph(join(req.root, 'graphs/lecture/motion-lecture.yaml'), {
      quiet: true, input: req.inputs, deps: { root: dir,
        toolNode: { runBash: async () => { throw new Error('No shell expected'); } } },
    });
    expect(state.status).toBe('failed');
    expect(JSON.stringify(state)).toContain('adapter-unavailable');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('registered SimKit pack runs its declared proof', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lecture-pack-'));
  try {
    const packRoot = join(request(dir).root, 'src/ux-sim/worlds');
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only: 'GOAL-MOTION-LECTURE-AV-DIGEST-PROOF', seed: 1, engine: 'graph',
      expectFile: join(packRoot, 'expect/supervisors/goal-motion-lecture-av-digest-proof.json'),
      expectBaseFile: null, runDir: dir });
    expect(out.rows.map(r => `${r.actual}:${r.verdict}`)).toEqual(['pass:pass']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
