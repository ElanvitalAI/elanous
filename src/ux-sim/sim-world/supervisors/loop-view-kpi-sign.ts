import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLoopDump } from '../../../loop-agent/v3/loop-dump-cli.js';
import { historyEntries } from '../../../loop-agent/v3/loop-history.js';
import { signsOf, vitalsOf } from '../../../kit/coord-homeostasis/index.js';
import { loadHomeostasisPolicy } from '../../../kit/coord-homeostasis/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-VIEW-KPI-SIGN', title: 'Loop tick KPI signs reflect targets',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'loop-agents', 'train-manager');
    mkdirSync(home, { recursive: true });
    const policy = loadHomeostasisPolicy();
    for (const [value, glyph, why] of [[6, '✕', 'KPI 위반을 스스로 보고'], [50, '✓', 'KPI 초록 · 착지 6/h(목표 50) · 행동 0']] as const) {
      const line = `lands_per_hour ${value} /h (target ≥ 50)`;
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: new Date().toISOString(), acted: [], refused: [], failed: [], deferred: [], kpiLine: line, kpiOk: true }));
      const result = await runLoopDump({ stateRoot: ctx.universeRoot, only: ['train-manager'], write: false, logs: false, seats: false, msgPath: join(ctx.universeRoot, 'mail.sqlite') });
      const dump = result.loops.find(d => d.identity.id === 'train-manager');
      assert.ok(dump);
      const tick = historyEntries(dump, 'TRAIN-MANAGER', null, 'UTC').find(e => e.kind === 'tick');
      assert.ok(tick?.lines[0]?.includes(`KPI ${glyph} ${line}`), tick?.lines[0]);
      // Fake the auditor's outside KPI reading, including a stale reported flag.
      const observed = { ...dump, kpi: { ...dump.kpi, lines: [{ line, ok: true }] } };
      const vitals = vitalsOf(observed, policy, new Date());
      const sign = signsOf(vitals, policy, null, { landsPerH: 6, target: 50 }).find(s => s.sign === 'honest_kpi');
      assert.equal(sign?.why, why);
      ctx.recorder.event('kpi.verdict', { value, glyph, audit: sign?.why });
    }
    return { ok: true };
  },
}];
