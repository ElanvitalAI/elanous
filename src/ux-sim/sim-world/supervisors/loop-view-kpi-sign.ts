import { spyOn } from 'bun:test';
import * as kpiVerdict from '../../../kit/elan-organ/subcoord-watch.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLoopDump } from '../../../loop-agent/v3/loop-dump-cli.js';
import { historyEntries } from '../../../loop-agent/v3/loop-history.js';
import { signsOf, vitalsOf } from '../../../kit/coord-homeostasis/index.js';
import { loadHomeostasisPolicy } from '../../../kit/coord-homeostasis/live.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  { part: 'C1.1', event: 6, expect: '✕' },
  { part: 'C1.2', event: 50, expect: '✓' },
  { part: 'C2.1', event: [6, 50], expect: 'shared' },
  { part: 'E1.1', event: 6, expect: '✕' },
  { part: 'U1.1', event: 6, expect: '✕' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-VIEW-KPI-SIGN', title: 'Loop tick KPI signs reflect targets',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'loop-agents', 'train-manager');
    mkdirSync(home, { recursive: true });
    const policy = loadHomeostasisPolicy();
    const failures: string[] = [];
    for (const row of cases) {
      try {
        const values: readonly number[] = typeof row.event === 'number' ? [row.event] : row.event;
        for (const value of values) {
          const line = `lands_per_hour ${value} /h (target ≥ 50)`;
          writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: '2026-12-01T08:58:00.000Z', acted: [], refused: [], failed: [], deferred: [], kpiLine: line, kpiOk: true }));
          const result = await runLoopDump({ stateRoot: ctx.universeRoot, only: ['train-manager'], write: false, logs: false, seats: false, msgPath: join(ctx.universeRoot, 'mail.sqlite') });
          const dumps = result.loops.filter(d => d.identity.id === 'train-manager');
          if (dumps.length !== 1) throw new Error(`train-manager dump count: expected 1, observed ${dumps.length}`);
          const dump = dumps[0]!;
          const verdict = spyOn(kpiVerdict, 'lineHolds');
          try {
            const ticks = historyEntries(dump, 'TRAIN-MANAGER', null, 'UTC').filter(e => e.kind === 'tick');
            const tickLine = ticks[0]?.lines[0] ?? '(no tick line)';
            const glyph = row.expect === 'shared' ? (value === 6 ? '✕' : '✓') : row.expect;
            const expected = `12-01 08:58 틱 · 행동 0 · KPI ${glyph} ${line}`;
            if (row.expect !== 'shared' && (ticks.length !== 1 || tickLine !== expected)) throw new Error(`tick count and display at ${value} per hour: expected 1 tick ${expected}, observed ${ticks.length} tick(s): ${tickLine}`);
            const exact = (k: { name: string; value: number; op: string; target: number }) => k.name === 'lands_per_hour' && k.value === value && k.op === '>=' && k.target === 50;
            const viewCalls = verdict.mock.calls.filter(([k]) => exact(k)).length;
            verdict.mockClear();
            // The stale flag is an external fact, not a verdict supplied by the fake.
            const observed = { ...dump, kpi: { ...dump.kpi, lines: [{ line, ok: true }] } };
            const vitals = vitalsOf(observed, policy, new Date('2026-12-01T08:58:00.000Z'));
            const auditCalls = verdict.mock.calls.filter(([k]) => exact(k)).length;
            if (row.expect === 'shared' && (viewCalls !== 1 || auditCalls !== 1)) throw new Error(`verdict call counts at ${value} per hour: expected view 1 and auditor 1, observed view ${viewCalls} and auditor ${auditCalls}`);
            const sign = signsOf(vitals, policy, null, { landsPerH: 6, target: 50 }).find(s => s.sign === 'honest_kpi');
            const why = value === 6 ? 'KPI 위반을 스스로 보고' : 'KPI 초록 · 착지 6/h(목표 50) · 행동 0';
            if (sign?.why !== why) throw new Error(`auditor explanation at ${value} per hour: expected ${why}, observed ${sign?.why ?? '(no sign)'}`);
            ctx.recorder.event('kpi.verdict', { value, glyph, audit: sign.why });
          } finally {
            verdict.mockRestore();
          }
        }
      } catch (error) {
        failures.push(`${row.part} ${error instanceof Error ? error.message : `execution: expected success, observed ${String(error)}`}`);
      }
    }
    // The sim summary keeps only the first LF-delimited line; U+2028 preserves
    // each failure as a separate line through that summary as well.
    if (failures.length) throw new Error(failures.join('\u2028'));
    return { ok: true };
  },
}];
