// Partial HQ regression: BRD, DSP, and gate-desk behavior plus unsupported sweep accounting.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { sweepScenes } from '../../elan-sim/sweep/sweep.js';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { runElanSimFile } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-HQ-REGRESSION-PACK',
  title: 'BRD, DSP, and gate-desk regression and unsupported scene accounting',
  async run(ctx) {
    for (const [file, row] of [
      ['BRD-KPI-OK-QUIET.yaml', 'kpi-ok-quiet'],
      ['BRD-FLOW-MISS-ACTS.yaml', 'flow-miss-acts'],
      ['BRD-DENY-LIST-CARD.yaml', 'deny-list-card'],
    ] as const) {
      const result = await runElanSimFile(join(REPO_ROOT, 'graphs/loop-agents/brd', file), 'brd', { universeRoot: ctx.universeRoot });
      if (result.receipt?.verdict !== 'pass' || !result.receipt.expect.some(e => e.expect.row === row && e.pass)) {
        return simWorldFailure(JSON.stringify(result), `BRD behavior ${row} must pass`);
      }
    }
    const dspCases = [
      ['DSP-READY.yaml', 'idle-ready-acts', 1, 1],
      ['DSP-IDLE-HAND-ASSIGN.yaml', 'idle-hand-assign', 2, 1],
      ['DSP-NO-IDLE-ASSIGN.yaml', 'kpi-ok-quiet', 0, 1],
    ] as const;
    for (const [file, row, assigns, refills] of dspCases) {
      const result = await runElanSimFile(join(REPO_ROOT, 'graphs/loop-agents/dsp', file), 'dsp', { universeRoot: ctx.universeRoot });
      const receipt = result.receipt;
      const actions = receipt?.ticks.flatMap(t => t.actions) ?? [];
      if (receipt?.verdict !== 'pass' || !receipt.expect.some(e => e.expect.kind === 'behavior' && e.expect.row === row && e.pass)
        || actions.filter(a => a.row === 'assign').length !== assigns
        || actions.filter(a => a.row === 'supply-refill').length !== refills) {
        return simWorldFailure(JSON.stringify(result), `DSP ${file}: expected ${assigns} assignments and ${refills} refills`);
      }
    }
    const gate = await runElanSimFile(join(REPO_ROOT, 'graphs/loop-agents/gate-desk/GATE-DESK-BUDGET.yaml'), 'gate-desk', { universeRoot: ctx.universeRoot });
    const gateTicks = gate.receipt?.ticks ?? [];
    const gateEvents = gateTicks.flatMap(t => t.events);
    if (gate.receipt?.verdict !== 'pass'
      || gateEvents.filter(e => e.kind === 'refused' && e.row === 'scale-up').length !== 1
      || gateEvents.filter(e => e.kind === 'card' && e.row === 'scale-up' && e.from === 'GUARDIAN' && e.to === 'OP').length !== 1
      || gateEvents.some(e => e.kind === 'acted' && (e.row === 'scale-up' || e.row === 'request-lease'))) {
      return simWorldFailure(JSON.stringify(gate), 'Budget cap must refuse scale-up, notify OP, and never lease or scale');
    }
    const repo = join(ctx.universeRoot, 'sweep-fixture');
    const policies = join(repo, 'graphs/policies');
    const scenes = join(repo, 'src/ux-sim/elan-sim/scenes/brd');
    mkdirSync(policies, { recursive: true });
    mkdirSync(scenes, { recursive: true });
    writeFileSync(join(policies, 'elan-sim.yaml'), readFileSync(join(REPO_ROOT, 'graphs/policies/elan-sim.yaml')));
    const text = readFileSync(join(REPO_ROOT, 'src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml'), 'utf8');
    writeFileSync(join(scenes, 'unsupported.yaml'), text.replace('llm: stub', 'llm: replay'));
    const sweep = await sweepScenes(loadSweepPolicy(), repo);
    if (sweep.seen.files !== 1 || sweep.seen.pass !== 0 || sweep.seen.fail !== 0 || sweep.seen.unsupported !== 1 || sweep.seen.error !== 0 || sweep.findings[0]?.shape !== 'scene-sim-blind') {
      return simWorldFailure(JSON.stringify(sweep), 'Unsupported scene must be counted separately');
    }
    ctx.recorder.event('hq-partial', { brdRows: 3, dspScenes: 3, gateDeskScenes: 1, unsupported: sweep.seen.unsupported });
    return { ok: true };
  },
}];
