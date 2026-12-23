import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { proveFailStruct08270F5211F5981822B0_802 } from '../ops/fail-struct-08270f5211f5981822b0-802.js';

for (const enabled of [true, false]) {
  test(`real readiness and HEAL regression: repair ${enabled ? 'enabled GREEN' : 'disabled E1 RED'}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'fail-struct-802-proof-'));
    try {
      if (enabled) {
        const evidence = await proveFailStruct08270F5211F5981822B0_802(root, { repairEnabled: true });
        expect(evidence.closedStatus).toBe('closed');
        expect(evidence.resolved).toBeGreaterThan(0);
      } else {
        await expect(proveFailStruct08270F5211F5981822B0_802(root, { repairEnabled: false })).rejects.toThrow('E1: HEAL must resolve');
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

for (const disabled of [false, true]) {
  test(`simulator verdict: repair ${disabled ? 'disabled E1 RED' : 'enabled GREEN'}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'sim-fail-struct-802-'));
    const old = process.env.SIM_FAIL_STRUCT_802_DISABLE_REPAIR;
    if (disabled) process.env.SIM_FAIL_STRUCT_802_DISABLE_REPAIR = '1';
    else delete process.env.SIM_FAIL_STRUCT_802_DISABLE_REPAIR;
    try {
      const packRoot = resolve(import.meta.dir, '../../worlds');
      const out = await runSimWorldPackInProcess({
        world: 'supervisors', packRoot, only: 'GOAL-FAIL-STRUCT-08270F5211F5981822B0-802-PROOF',
        seed: 1, engine: 'both', expectBaseFile: null, runDir,
        expectFile: join(packRoot, 'expect/supervisors/GOAL-FAIL-STRUCT-08270F5211F5981822B0-802-PROOF.json'),
      });
      expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(disabled
        ? ['legacy:fail:regression', 'graph:fail:regression']
        : ['legacy:pass:pass', 'graph:pass:pass']);
      if (disabled) for (const row of out.rows) expect(row.diffFirstLine).toContain('E1: HEAL must resolve');
    } finally {
      if (old === undefined) delete process.env.SIM_FAIL_STRUCT_802_DISABLE_REPAIR;
      else process.env.SIM_FAIL_STRUCT_802_DISABLE_REPAIR = old;
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 120_000);
}
