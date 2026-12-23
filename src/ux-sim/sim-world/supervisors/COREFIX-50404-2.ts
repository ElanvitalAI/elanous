import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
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
  id: 'COREFIX-50404-2',
  title: 'Secondary (also) order not started (rc null) preserves rc null, enters unsent, and is resent on the next tick',
  async run(ctx) {
    const mandate = loadMandate();
    const t0 = Date.now();
    const root = mkdtempSync(join(ctx.universeRoot, 'also-rc-null-'));
    seedHealthy(root, mandate);
    let killAlso = true;
    const door = (argv: readonly string[]) => {
      const body = argv[argv.indexOf('--body') + 1] ?? '';
      if (killAlso && body.includes('lands_per_hour')) return { rc: null, out: 'tick budget spent — msg post not started' };
      return { rc: 0, out: 'posted #22' };
    };
    const ports = {
      fedKpi: () => ({ landedPerHour: 0, aux: { greens: 0 } }),
      loadPerCpu: () => mandate.hq_overload.load_per_cpu + 1,
      hqCauses: () => [{ cause: 'tests-gates', value: 450 }],
    };
    const r1 = await runCeoTick({ root, nowMs: t0, version: '0.4.24', mandate, ports, door });
    const alsoOrder = r1.also?.find(h => !h.orders && h.door === 'order');
    assert.ok(alsoOrder, `expected non-HQ also order, got ${JSON.stringify(r1.also)}`);
    assert.equal(alsoOrder.failed, 'rc null');
    assert.ok(
      r1.unsent?.some(u => u.cause === alsoOrder.key && u.owner === alsoOrder.owner),
      `also order with rc null missing from unsent: ${JSON.stringify(r1.unsent)}`,
    );

    killAlso = false;
    const r2 = await runCeoTick({ root, nowMs: t0 + 15 * 60_000, version: '0.4.24', mandate, ports, door });
    assert.ok(
      r2.resent?.some(r => r.cause === alsoOrder.key && r.owner === alsoOrder.owner && r.rc === 0),
      `expected resent entry on next tick for also order: ${JSON.stringify(r2.resent)}`,
    );
    assert.equal(r2.unsent, undefined);
    const heldAlso = r2.also?.find(h => h.key === alsoOrder.key && h.owner === alsoOrder.owner);
    assert.equal(heldAlso?.held, 'resent');
    ctx.recorder.event('corefix.50404-2.verified', { owner: alsoOrder.owner, cause: alsoOrder.key });
    return { ok: true };
  },
}];
