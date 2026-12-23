import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { readTicks, runCeoTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

function seedHealthy(root: string, mandate: ReturnType<typeof loadMandate>) {
  for (const f of mandate.inputs.guardian_diagnosis?.files ?? []) {
    const p = join(root, f);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, '{}');
  }
  for (const f of Object.values(mandate.inputs.elan_reports?.elans ?? {})) {
    const p = join(root, 'loop-agents', f);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, '{}');
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50404-1',
  title: 'Top-level non-HQ order cut short with rc null or 143 is carried in unsent and resent first on the next tick',
  async run(ctx) {
    const mandate = loadMandate();
    const t0 = Date.now();
    for (const cutRc of [null, 143] as const) {
      const root = mkdtempSync(join(ctx.universeRoot, `cut-${String(cutRc)}-`));
      seedHealthy(root, mandate);
      const sent: string[][] = [];
      let failCut = true;
      const door = (argv: readonly string[]) => {
        sent.push([...argv]);
        if (failCut) return { rc: cutRc, out: cutRc === null ? 'tick budget spent — msg post not started' : 'terminated' };
        return { rc: 0, out: 'posted #11' };
      };
      const ports = { fedKpi: () => ({ landedPerHour: 0, aux: { greens: 100 } }), loadPerCpu: () => 0 };
      const r1 = await runCeoTick({ root, nowMs: t0, version: '0.4.24', mandate, ports, door });
      assert.ok(r1.heal && !r1.heal.orders && r1.heal.door === 'order', `expected top-level non-HQ order, got ${JSON.stringify(r1.heal)}`);
      assert.equal(r1.heal.failed, `rc ${cutRc}`);
      assert.ok(
        r1.unsent?.some(u => u.cause === r1.heal!.key && u.owner === r1.heal!.owner),
        `top-level non-HQ order with rc ${String(cutRc)} missing from unsent: ${JSON.stringify(r1.unsent)}`,
      );

      failCut = false;
      sent.length = 0;
      const r2 = await runCeoTick({ root, nowMs: t0 + 15 * 60_000, version: '0.4.24', mandate, ports, door });
      assert.ok(
        r2.resent?.some(r => r.cause === r1.heal!.key && r.owner === r1.heal!.owner && r.rc === 0),
        `expected resent entry on next tick for rc ${String(cutRc)}: ${JSON.stringify(r2.resent)}`,
      );
      assert.equal(r2.unsent, undefined);
      assert.deepEqual(sent[0], r1.heal.argv, 'expected carried-over order to be resent first on the next tick');
      assert.equal(readTicks(root, mandate).length, 2);
      ctx.recorder.event('corefix.50404-1.verified', { cutRc, owner: r1.heal.owner, cause: r1.heal.key });
    }
    return { ok: true };
  },
}];
