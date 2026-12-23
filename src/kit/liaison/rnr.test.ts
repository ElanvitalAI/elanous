// kit/liaison/rnr unit — the R&R map over the REAL graphs/policies/liaison-map.yaml (structure only: the retro may change the values ·
// value literals live in the sim scenes' frozen fixture · src/ux-sim/sim-world/supervisors/rnr-map.ts). Expectations are literals (rule 11).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { DEFAULT_ORG, mergeOrg } from '../../org/org-map.js';
import { decisionRoute, LIAISON_MAP_PATH, lintRnr, parseLiaisonMap, readLoopAgentFacts } from './index.js';

const map = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).map!;
const loopKpis = new Map(readLoopAgentFacts(undefined, d => DEFAULT_ORG.duties[d] ?? null).map(l => [l.address.toUpperCase(), Object.keys(l.kpis)]));

test('every KPI stage has exactly one A and the stage owner is that A', () => {
  for (const st of map.kpiTree.stages) {
    const d = map.rnr.domains.get(st.stage);
    expect(d?.A.length).toBe(1);
    expect(st.owner).toBe(d!.A[0]!);
  }
});

test('the real R&R lints 0 errors against today\'s org and the org-map default (landing → TRAIN-MANAGER) · every loop has a role', () => {
  const org = mergeOrg({ duties: { landing: 'TRAIN-MANAGER' } }).org;
  const f = lintRnr({ map, loopKpis, org, defaultOrg: DEFAULT_ORG });
  expect(f.filter(x => x.level === 'error')).toEqual([]);
  expect(f.filter(x => x.code === 'rnr-duty-default' || x.code === 'rnr-actor-unplaced')).toEqual([]);
  expect(lintRnr({ map, loopKpis, org: DEFAULT_ORG }).filter(x => x.level === 'error')).toEqual([]);
  expect(lintRnr({ map, loopKpis, org: mergeOrg({ duties: { landing: 'JUD' } }).org }).filter(x => x.level === 'error').map(x => x.code)).toEqual(['rnr-duty']);
});

test('irreversible decisions route to OP / CROWN only', () => {
  for (const d of map.rnr.domains.values()) for (const r of d.D) if (r.irreversible) expect(r.by.every(p => p === 'OP' || p === 'CROWN')).toBe(true);
  expect(decisionRoute(map.rnr, '착지', '직권 착지')).toEqual({ by: ['OP', 'CROWN'], irreversible: true });
  expect(decisionRoute(map.rnr, '착지', '없는 결정')).toBeNull();
});

test('every R&R domain declares A action_rights (commands·ledgers·policies or explicit non_executing + reason)', () => {
  for (const d of map.rnr.domains.values()) {
    expect(d.actionRights.declared).toBe(true);
    if (d.actionRights.nonExecuting) expect(Boolean(d.actionRights.nonExecutingReason)).toBe(true);
    else expect([...d.actionRights.commands, ...d.actionRights.ledgers, ...d.actionRights.policies].length).not.toBe(0);
  }
});

test('손 정지 domain assigns A=RUN-DOCTOR, consults GUARDIAN, and binds both hand-stall KPIs', () => {
  const stall = map.rnr.domains.get('손 정지')!;
  expect(stall.A).toEqual(['RUN-DOCTOR']);
  expect(stall.C).toContain('GUARDIAN');
  expect(stall.actionRights.policies).toContain('graphs/policies/hand-stall.yaml');
  expect(map.actors.get('RUN-DOCTOR')?.kpis).toEqual({
    failure_route_p50_min: 'at_most', failure_quick_min: 'at_most', failure_structural_min: 'at_most',
    failure_close_p50_min: 'at_most', failure_open_over_4h: 'at_most', failure_duplicate_merge_rate: 'at_least',
    open_prs_decrease_per_h: 'at_least', idle_2h_prs: 'at_most', new_untriaged_prs: 'at_most',
    re_success_ratio: 'at_least',
    open_pr_inventory: "at_most", pr_age_p90_h: "at_most", draft_stale_24h: "at_most",
    red_fail_untouched_4h: "at_most", passed_waiting_1h: "at_most", pr_exits_per_hour: "at_least", repair_to_ready_ratio: "at_least",
    hand_stall_p50_min: 'at_most',
    stalled_hands_over_10m: 'at_most',
    stuck_hands_open: 'at_most', stuck_hand_reap_minutes: 'at_most', heal_success_ratio: 'at_least',
  });
  expect(map.kpiTree.stages.some(s => s.stage === '손 정지' && s.owner === 'RUN-DOCTOR' && s.kpi === 'stalled_hands_over_10m')).toBe(true);
});
