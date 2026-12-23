// SIM-WORLD supervisors · MAIN-RED-LIAISON-BASELINE (0.4.18 P0 · OP 12-17) — the liaison map's real lint ⊕ the shared primer shape.
//   C1  the shipped loop agents' declared KPIs are all on the KPI tree (no kpi-orphan · TC seat_cells_waiting/oldest_cell_wait_min joined)
//   C2  the cached primer is exactly shared knowhow ⊕ the board glossary · every board row once · no clock in it (length = info only)
import { readFileSync } from 'node:fs';
import { boardGlossary, SHARED_KNOWHOW_PATH, situationPrimer } from '../../../kit/liaison/agent-situation.js';
import { lintLiaisonMap, loadLiaisonMap, readLoopAgentFacts } from '../../../kit/liaison/index.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export function runLiaisonBaseline(): { orphans: string[]; tcDomainKpis: string[]; brdPickableLinked: boolean; primerShape: boolean; rowsOnce: boolean; noClock: boolean } {
  const map = loadLiaisonMap()!;
  const loopAgents = readLoopAgentFacts();
  const orphans = lintLiaisonMap({ map, targetKeys: [], orgSeats: [], deadOrForwarded: new Map(), loopAgents }).filter(f => f.code === 'kpi-orphan').map(f => f.message);
  const brdDeclared = 'pickable_per_idle' in (loopAgents.find(a => a.address === 'BRD')?.kpis ?? {});
  const brdPickableLinked = brdDeclared && !orphans.some(m => m.startsWith('BRD:') && m.includes('pickable_per_idle'));
  const tc = map.rnr.domains.get('TC 기술 파이프라인 조율');
  const p = situationPrimer(map);
  const shared = readFileSync(SHARED_KNOWHOW_PATH, 'utf8').trim();
  return {
    orphans,
    tcDomainKpis: [...(tc?.kpis ?? [])].filter(k => k === 'seat_cells_waiting' || k === 'oldest_cell_wait_min').sort(),
    brdPickableLinked,
    primerShape: p === [shared, `줄(liaison-map situation_board):\n${boardGlossary(map)}`].filter(Boolean).join('\n\n'),
    rowsOnce: (map.board ?? []).every(b => p.split(`- ${b.label}:`).length - 1 === 1),
    noClock: !/\d{2}:\d{2}Z|\d{4}-\d{2}-\d{2}T/u.test(p),
  };
}

const EXPECTED = { orphans: [] as string[], tcDomainKpis: ['oldest_cell_wait_min', 'seat_cells_waiting'], brdPickableLinked: true, primerShape: true, rowsOnce: true, noClock: true };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-LIAISON-BASELINE',
  title: 'The liaison map ties every declared loop-agent KPI to the tree · the cached primer is shared knowhow ⊕ board rows only (no length ceiling)',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = runLiaisonBaseline();
    ctx.recorder.event('main-red-liaison-baseline', { ...got });
    return JSON.stringify(got) === JSON.stringify(EXPECTED) ? { ok: true } : { ok: false, reason: 'liaison baseline', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
