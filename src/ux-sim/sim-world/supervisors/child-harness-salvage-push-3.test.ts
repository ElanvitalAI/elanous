import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './child-harness-salvage-push-3.js';

test.each(['legacy', 'graph'] as const)('CHILD-HARNESS-SALVAGE-PUSH-3 (%s)', async (engine) => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-salvage-'));
  const events: unknown[] = [];
  const exits: unknown[] = [];
  try {
    const scene = simWorldScenarios.find(scene => scene.id === 'CHILD-HARNESS-SALVAGE-PUSH-3')!;
    const options = { world: 'supervisors', engine, seed: 1 } as const;
    const recorder = createSimWorldRecorder({ ...options, dir: universeRoot, scenario: scene.id });
    expect(await scene.run({
      ...options, universeRoot, scenarioId: scene.id, random: () => 0,
      device(id) { throw new Error(`Unexpected device ${id}`); },
      recorder: { ...recorder, event(kind, data) {
        recorder.event(kind, data);
        if (kind === 'salvage.seed-result') exits.push(data);
        if (kind === 'salvage.restart') events.push(data);
      } },
      readProduct: () => { throw new Error('Unexpected product read'); },
    })).toEqual({ ok: true });
    expect(exits).toMatchObject([
      { axis: 'DONE-NEEDS-ARTIFACT', turns: 1, endState: 'done', remoteTip: true },
      { axis: 'DONE-NEEDS-ARTIFACT', turns: 2, endState: 'blocked', remoteTip: false },
      { axis: 'TOOLCAP', turns: 2, endState: 'budget', remoteTip: true },
      { axis: 'TOOLCAP', turns: 2, endState: 'budget', remoteTip: false },
    ]);
    expect(events).toEqual([
      { seedId: 'done-needs-artifact-push-ok', state: 'done', draft: true },
      { seedId: 'done-needs-artifact-push-fail', state: 'failed', draft: false },
      { seedId: 'toolcap-push-ok', state: 'failed', draft: true },
      { seedId: 'toolcap-push-fail', state: 'failed', draft: false },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
