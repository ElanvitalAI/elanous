import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadOpDecide } from '../../../kit/op-decide/index.js';
import type { OpDecidePorts } from '../../../kit/op-decide/live.js';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50404-3',
  title: 'Non-revival top-level order and OP-owned also decide deviation both execute in the same CEO tick',
  async run(ctx) {
    const mandate = loadMandate();
    const policy = loadOpDecide();
    const t0 = Date.now();
    const root = mkdtempSync(join(ctx.universeRoot, 'also-decide-'));
    // Leave guardian_diagnosis missing so top-level heal is guardian-diagnosis-missing (door: order, not revival),
    // while elan_reports are fresh and hq-overload (with OP-owned worktrees decide) is in row.also.
    for (const f of Object.values(mandate.inputs.elan_reports?.elans ?? {})) {
      const p = join(root, 'loop-agents', f);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, '{}');
    }
    const sent: string[][] = [];
    const door = (argv: readonly string[]) => { sent.push([...argv]); return { rc: 0, out: 'posted #33' }; };
    const ports = {
      fedKpi: () => ({ landedPerHour: 100, aux: { greens: 100 } }),
      loadPerCpu: () => mandate.hq_overload.load_per_cpu + 1,
      hqCauses: () => [{ cause: 'worktrees', subject: 'OP', value: 200, count: 200, costPerRun: 100, runsPerHour: 2 }],
    };
    const decide: OpDecidePorts = {
      policy,
      crownConflict: () => false,
      deputyOf: () => null,
      triggerOf: () => null,
      worktrees: () => ({ repo: root, list: [] }),
    };
    const row = await runCeoTick({ root, nowMs: t0, version: '0.4.24', mandate, ports, door, decide });
    assert.equal(row.heal?.symptom, 'guardian-diagnosis-missing');
    assert.equal(row.heal?.door, 'order');
    assert.ok(sent.some(a => a[0] === 'msg' && a[1] === 'post'), 'expected top-level order to be posted');
    assert.ok(
      row.also?.some(h => h.symptom === 'hq-overload' && h.orders?.some(o => o.decide)),
      `expected OP-owned decide deviation in row.also, got ${JSON.stringify(row.also)}`,
    );
    assert.ok(
      row.decide?.rows.some(r => r.key === 'hq-overload:worktrees'),
      `expected runOpDecide to execute hq-overload:worktrees from row.also, got ${JSON.stringify(row.decide?.rows)}`,
    );
    ctx.recorder.event('corefix.50404-3.verified', { heal: row.heal.symptom, decideRows: row.decide!.rows.length });
    return { ok: true };
  },
}];
