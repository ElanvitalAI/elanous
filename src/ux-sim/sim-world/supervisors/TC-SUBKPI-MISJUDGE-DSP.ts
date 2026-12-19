// TC-SUBKPI-MISJUDGE-DSP — TC's sub-coordinator watch (TC-SUBCOORD-WATCH · kit/elan-organ/subcoord-watch) filed: DSP last-tick
// kpiOk false while its own line «hand_switch_p50_min 0.4 분 (target ≤ 3)» is met. Cause: the coordinator tick record
// (v3/tick-kpi withFlowVerdict · the `eln loop agent tick` path) printed the primary flow line but kept the body's control
// verdict (idle_hands_with_ready_cells breached) whenever the flow line held. Contract: one verdict source — a measured flow line
// IS kpiOk (met → true · missed → false), the body's verdict stays in controlKpiOk, an unmeasured flow keeps the body's kpiOk.
// Real parts: withFlowVerdict (the record step) → judgeSub (TC's check on the sub's own last tick). No shadow path.
import { withFlowVerdict } from '../../../loop-agent/v3/tick-kpi.js';
import { judgeSub, parseKpiLine } from '../../../kit/elan-organ/subcoord-watch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MET = 'hand_switch_p50_min 0.4 분 (target ≤ 3)';
const MISSED = 'hand_switch_p50_min 27.7 분 (target ≤ 3)';
const CONTROL = 'idle_hands_with_ready_cells 4 손 (목표 ≤ 0) 위반';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-SUBKPI-MISJUDGE-DSP',
  title: 'DSP tick: a met primary flow line with a breached control KPI says kpiOk true — TC files no misjudge',
  async run(ctx) {
    const cases = [
      { name: 'flow met · control breached (the 12-18 tick)', control: false, flow: { line: MET, ok: true as boolean | null }, kpiOk: true as boolean | null },
      { name: 'flow missed · control held', control: true, flow: { line: MISSED, ok: false as boolean | null }, kpiOk: false as boolean | null },
      { name: 'flow met · control held', control: true, flow: { line: MET, ok: true as boolean | null }, kpiOk: true as boolean | null },
      { name: 'flow unmeasured · control breached', control: false, flow: { line: 'hand_switch_p50_min unknown 분 (target ≤ 3)', ok: null as boolean | null }, kpiOk: false as boolean | null },
    ];
    for (const c of cases) {
      const tick = withFlowVerdict({ kpiLine: CONTROL, kpiOk: c.control as boolean | null }, c.flow) as { kpiLine: string; kpiOk: boolean | null; controlKpiOk?: boolean | null };
      const judged = judgeSub('DSP', { ageMin: 1, kpiOk: tick.kpiOk, kpiLine: tick.kpiLine, acted: 1 }, {}, 30, 0, 2);
      const misjudge = judged.findings.filter(f => f.kind === 'misjudge').length;
      const parsed = parseKpiLine(tick.kpiLine);
      ctx.recorder.event('tc.subcoord.dsp-tick', { case: c.name, kpiOk: tick.kpiOk, controlKpiOk: tick.controlKpiOk ?? null, kpiLine: tick.kpiLine, misjudge, fact: judged.facts['subcoord_kpi_misjudge:DSP'] ?? null });
      const factOk = parsed ? judged.facts['subcoord_kpi_misjudge:DSP'] === 0 : judged.facts['subcoord_kpi_misjudge:DSP'] === undefined;
      if (tick.kpiOk !== c.kpiOk || tick.controlKpiOk !== c.control || misjudge !== 0 || !factOk) {
        const why = `${c.name}: kpiOk=${tick.kpiOk} controlKpiOk=${tick.controlKpiOk} misjudge=${misjudge} fact=${judged.facts['subcoord_kpi_misjudge:DSP']}`;
        return simWorldFailure(why, why);
      }
    }
    return { ok: true };
  },
}];
