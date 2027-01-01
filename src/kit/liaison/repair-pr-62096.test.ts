import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { DEFAULT_ORG } from '../../org/org-map.js';
import { LIAISON_MAP_PATH, lintRnr, parseLiaisonMap, readLoopAgentFacts } from './index.js';

const map = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).map!;
const loopKpis = new Map(readLoopAgentFacts(undefined, duty => DEFAULT_ORG.duties[duty] ?? null).map(agent => [agent.address, Object.keys(agent.kpis)]));
const repairedStages = [
  ['공급-배치 깊이', 'BRD', ['eln release checklist list'], ['release-checklist', 'fleet-conductor-ledger'], ['graphs/policies/roster-depth.yaml']],
  ['자원-복구', 'HEAL', ['eln msg post', 'eln world host show', 'eln world host ls', 'eln fed kpi'], ['resource-facts', 'fed-state'], ['graphs/policies/steward-hq.yaml', 'graphs/policies/resource-readiness.yaml', 'graphs/policies/warm-pool-keeper.yaml']],
  ['자원-서버돈', 'GUARDIAN', ['eln world facts', 'eln fleet status'], ['resource-facts'], ['graphs/policies/fleet-conductor.yaml']],
  ['pregate-판정 지연', 'GATE-DESK', ['eln job status', 'eln job capacity', 'eln job dispatch', 'eln msg post'], ['gate-desk-jobs', 'pregate-receipts', 'stage-slots'], ['graphs/policies/job-kinds.yaml', 'graphs/policies/stage-slots.yaml', 'graphs/contracts/pipeline.yaml']],
] as const;

test('PR #62096 registers each missing KPI stage domain with one accountable owner and action rights', () => {
  expect(parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).errors).toEqual([]);
  for (const [id, owner, commands, ledgers, policies] of repairedStages) {
    const domain = map.rnr.domains.get(id);
    expect(domain?.kind).toBe('stage');
    expect(domain?.A).toEqual([owner]);
    expect(domain?.actionRights.commands).toEqual(commands);
    expect(domain?.actionRights.ledgers).toEqual(ledgers);
    expect(domain?.actionRights.policies).toEqual(policies);
  }
  expect(lintRnr({ map, loopKpis, org: DEFAULT_ORG }).filter(finding => finding.level === 'error')).toEqual([]);
});
