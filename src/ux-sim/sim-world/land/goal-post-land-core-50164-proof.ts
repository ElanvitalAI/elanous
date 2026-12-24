import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50164-PROOF',
  title: 'Real fed KPI capsule output from synthetic ledger',
  async run(ctx) {
    const oldDir = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; resetEffectiveInstanceRoot();
    try {
      const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const ledger = join(dir, 'ledger.json');
      writeFileSync(ledger, JSON.stringify({ batches: { b: {
        at: '2026-12-20T11:10:00.000Z', finishedAt: '2026-12-20T11:30:00.000Z', executionPath: 'subagent',
        outcomes: [{ goal: 'g', class: 'pr', body: 'subagent', level: 'L1', wallMin: 60, peakRssMb: 512, diskMb: 256 }],
      } } }));
      const out: string[] = [];
      const deps = { now: () => new Date('2026-12-20T12:00:00.000Z'), observeIdle: async () => null, print: (s: string) => out.push(s) };
      assert.equal(await runFedKpiCli({ window: '1h', json: true }, deps), 0);
      const result = JSON.parse(out.pop()!);
      assert.deepEqual(result.capsuleOutput.total, { rows: 1, usableOutputs: 1, memoryGbHours: 0.5, diskGbHours: 0.25, outputPerMemoryGbHour: 2, outputPerDiskGbHour: 4 });
      assert.equal(await runFedKpiCli({ window: '1h' }, deps), 0);
      assert.ok(out.pop()!.includes('Usable output per GB·h: mem=2 (1/0.5) · disk=4 (1/0.25)'));
      // E1: the existing subagent KPI remains present.
      assert.ok(result.subagentSharePromotion.rows[0].startsWith('subagent share:'));
      // E2: an unavailable ledger is not reported as zero.
      rmSync(ledger);
      assert.equal(await runFedKpiCli({ window: '1h', json: true }, deps), 0);
      assert.equal(JSON.parse(out.pop()!).capsuleOutput.provenance, 'unavailable');
      assert.equal(await runFedKpiCli({ window: '1h' }, deps), 0);
      assert.ok(out.pop()!.includes('Usable output per GB·h: UNMEASURED (capsule ledger unavailable)'));
      ctx.recorder.event('capsule-output.checked', { c1: true, e1: true, e2: true });
      return { ok: true };
    } finally {
      if (oldDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldDir;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
      resetEffectiveInstanceRoot();
    }
  },
}];
