import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './child-harness-salvage-push-1.js';

test('CHILD-HARNESS-SALVAGE-PUSH-1 preserves both exit paths on push rejection', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'salvage-seeds-'));
  try {
    const scene = simWorldScenarios[0]!;
    const options = { world: 'supervisors', engine: 'graph', seed: 1 } as const;
    const recorder = createSimWorldRecorder({ ...options, dir: universeRoot, scenario: scene.id });
    const results: unknown[] = [];
    expect(await scene.run({
      ...options, universeRoot, scenarioId: scene.id, random: () => 0,
      device(id) { throw new Error(`Unexpected device ${id}`); },
      recorder: { ...recorder, event(kind, data) {
        recorder.event(kind, data);
        if (kind === 'salvage.seed-result') results.push(data);
      } },
      readProduct: () => { throw new Error('Unexpected product read'); },
    })).toEqual({ ok: true });
    expect(results).toEqual([
      { id: 'done-needs-artifact-push-ok', turns: 1, state: 'done', pushed: true, drafts: 1, kept: 0 },
      { id: 'done-needs-artifact-push-fail', turns: 2, state: 'blocked', pushed: false, drafts: 0, kept: 1 },
      { id: 'toolcap-push-ok', turns: 2, state: 'budget', pushed: true, drafts: 1, kept: 1 },
      { id: 'toolcap-push-fail', turns: 2, state: 'budget', pushed: false, drafts: 0, kept: 1 },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
