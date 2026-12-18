// TM-STATUS-FLOW-BREACH-LINE — the real status line function (src/loop-agent/status-kpi-line.ts · `eln loop agent <id> status`) over a
// real last-tick.json on disk: ① flow breach ⊕ control met → flow line leads · control follows · «위반 시작» shown ② both met → no
// «위반 시작» even with a stale breachSince ③ no flow in the tick (v2 only) → the card line, breach start only when kpiOk false.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { readStatusTick, statusKpiLine } from '../../../loop-agent/status-kpi-line.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';

const id = 'TM-STATUS-FLOW-BREACH-LINE';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'status: flow verdict leads · breach start only under a breach',
  async run(ctx) {
    const { fixture: f } = parse(readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs', ctx.world, id + '.yaml'), 'utf8'));
    const failures: string[] = [];
    const home = (name: string, tick: Record<string, unknown> | null): string => {
      const d = join(ctx.universeRoot, name); mkdirSync(d, { recursive: true });
      if (tick) writeFileSync(join(d, 'last-tick.json'), JSON.stringify(tick));
      return d;
    };
    const nowMs = Date.parse(f.now);
    const fresh = new Date(nowMs - 5 * 60_000).toISOString();
    const old = new Date(nowMs - (f.staleTickMin + 10) * 60_000).toISOString();
    const run = (name: string, tick: Record<string, unknown> | null, stateOk: boolean | null, lastTickAt: string | null = fresh) => {
      const out = statusKpiLine({ cardLine: f.cardLine, lastKpi: 0, kpiOk: stateOk, breachSince: f.breachSince, lastTickAt, history: [0, 0, 0], tick: readStatusTick(home(name, tick)), nowMs, staleTickMin: f.staleTickMin });
      ctx.recorder.event('status.kpi-line', { name, out });
      return out;
    };
    const flow = (over: Record<string, unknown>) => ({ at: fresh, kpiLine: f.flowLine, controlKpiLine: f.cardLine, controlKpiOk: true, ...over });
    // ① flow breach · control met → flow line leads · control follows · breach start
    const a = run('flow-breach', flow({ kpiOk: false, flowKpiOk: false }), false);
    if (!a.line.startsWith(`${f.flowLine} 위반`) || !a.line.includes(`control ${f.cardLine}`) || !a.line.includes(`위반 시작 ${f.breachSince}`) || a.kpiOk !== false) failures.push(`① ${a.line}`);
    // ② both met (fresh) — a stale breachSince must not print
    const b = run('both-met', flow({ kpiLine: 'lands_per_hour 31 /h (target ≥ 30)', kpiOk: true, flowKpiOk: true }), true);
    if (b.line.includes('위반 시작') || b.kpiOk !== true || !b.line.startsWith('lands_per_hour 31 /h (target ≥ 30) 충족')) failures.push(`② ${b.line}`);
    // ③ r1 must1: flow unmeasured (flowKpiOk null) with control kpiOk true → 모름, never 충족
    const c = run('flow-unmeasured', flow({ kpiOk: true, flowKpiOk: null }), null);
    if (c.kpiOk !== null || !c.line.startsWith(`${f.flowLine} 모름`)) failures.push(`③ ${c.line}`);
    // ④ r1 must1: a breach in force in the state survives a tick that says ok/unmeasured
    const d = run('state-breach-kept', flow({ kpiOk: true, flowKpiOk: null }), false);
    if (d.kpiOk !== false || !d.line.includes(`위반 시작 ${f.breachSince}`)) failures.push(`④ ${d.line}`);
    // ⑤ r1 must2: no tick file · state unknown → the card line's «충족» becomes 모름
    const e = run('no-tick-unknown', null, null);
    if (e.line.includes('충족') || e.kpiOk !== null) failures.push(`⑤ ${e.line}`);
    // ⑥ r1 must2: no tick file · state breach → 위반 ⊕ breach start (never «충족»)
    const g = run('no-tick-breach', null, false);
    if (g.line.includes('충족 ·') || !g.line.includes(`위반 시작 ${f.breachSince}`) || g.kpiOk !== false) failures.push(`⑥ ${g.line}`);
    // ⑦ r1 must2: a STALE met tick → 모름 · 틱 오래됨 (an old kpiOk true never reads as met)
    const h = run('stale-met', flow({ at: old, kpiLine: 'lands_per_hour 31 /h (target ≥ 30)', kpiOk: true, flowKpiOk: true }), true, old);
    if (h.kpiOk !== null || !h.stale || h.line.includes('충족 ·') || !h.line.includes('틱 오래됨')) failures.push(`⑦ ${h.line}`);
    // ⑧ v2 only · fresh · met → the card line stays 충족
    const k = run('v2-met', null, true);
    if (k.kpiOk !== true || !k.line.startsWith(f.cardLine) || k.line.includes('위반 시작')) failures.push(`⑧ ${k.line}`);
    return failures.length ? { ok: false, diff: failures.join(' · ') } : { ok: true };
  },
}];
