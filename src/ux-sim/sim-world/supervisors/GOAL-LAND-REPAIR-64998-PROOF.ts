import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as wingridScenarios } from '../desktop/WINGRID-ADD-OR-CHANGE-ONE-PC.js';
import { runOfficeMemberScene } from '../desktop/elan-ask-run-b36ceb74-3f2e-42e9-b1da-76eb4502edaf-rest-open.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64998-PROOF',
  title: 'WINGRID-ADD-OR-CHANGE-ONE-PC stays green alongside masked office-member preparation errors',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'goal-land-repair-64998-'));
    try {
      const wingridResult = await wingridScenarios[0]!.run({
        ...ctx,
        world: 'desktop',
        scenarioId: wingridScenarios[0]!.id,
        universeRoot: join(root, 'wingrid'),
      });
      assert.deepEqual(wingridResult, { ok: true });

      const events: { kind: string; data?: Readonly<Record<string, unknown>> }[] = [];
      const memberResult = await runOfficeMemberScene({
        ...ctx,
        universeRoot: join(root, 'member'),
        recorder: { ...ctx.recorder, event: (kind, data) => events.push({ kind, data }) },
      });
      assert.deepEqual(memberResult, { ok: true });
      assert.equal(events.find(e => e.kind === 'C3-preparation')?.data?.safePreparationFailure, true);

      ctx.recorder.event('goal-land-repair-64998', {
        measured: true,
        wingridOk: wingridResult.ok,
        memberSceneOk: memberResult.ok,
        safePreparationFailure: true,
      });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
