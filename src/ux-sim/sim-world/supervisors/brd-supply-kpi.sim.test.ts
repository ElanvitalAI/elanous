import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { LIAISON_MAP_PATH, lintLiaisonMap, parseLiaisonMap, readLoopAgentFacts } from '../../../kit/liaison/index.js';

test('removing both BRD supply links orphans pickable_per_idle', () => {
  const map = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).map!;
  const loopAgents = readLoopAgentFacts();
  const orphaned = (domains: typeof map.rnr.domains, stages = map.kpiTree.stages) => lintLiaisonMap({
    map: { ...map, kpiTree: { ...map.kpiTree, stages }, rnr: { ...map.rnr, domains } },
    loopAgents, targetKeys: [], orgSeats: [], deadOrForwarded: new Map(),
  }).some(x => x.code === 'kpi-orphan' && x.message.startsWith('BRD:') && x.message.includes('pickable_per_idle'));

  expect(orphaned(map.rnr.domains)).toBe(false);
  const domains = new Map(map.rnr.domains);
  const supply = domains.get('공급')!;
  domains.set(supply.id, { ...supply, kpis: supply.kpis.filter(k => k !== 'pickable_per_idle') });
  const withoutStage = map.kpiTree.stages.filter(s => s.kpi !== 'pickable_per_idle');
  expect(orphaned(domains)).toBe(false);
  expect(orphaned(map.rnr.domains, withoutStage)).toBe(false);
  expect(orphaned(domains, withoutStage)).toBe(true);
});
