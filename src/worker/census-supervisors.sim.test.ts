// WORKER-UNIFY census → supervisors sim (대표 12-03 22:1x «워커 통합») — DSP · GUARDIAN · RUN-DOCTOR read the ONE census and report
// the same numbers. World: three hosts (mshq local · gcp3 · aws2) · a local hand (grok) · a local hand at work (codex) · a remote
// VM hand bound only as a seat-registry row (ACP claude · gcp3) · a remote VM hand at work (ACP agy · aws2) · an idle ACP claude
// harness child · a codex harness child at work · a mission · a Pod tab. Then the aws2 hand stalls: RUN-DOCTOR acts on it, the
// DSP KPI «일하는 손 비율» drops, the GUARDIAN supply row is unchanged. Expectations are independent literals (규칙 11).
import { describe, expect, test } from 'bun:test';
import { discoverWorkers, type PaneRow, type RegistryWorkerRow } from '../kit/elan-resident/discovery.js';
import { classifyHand, readHandStallPolicy, type HandView } from '../kit/hand-stall/index.js';
import { handStallCandidates } from '../kit/hand-stall/live.js';
import { censusHandRows, supplyRow } from '../kit/res-organs/index.js';
import { elanHandRows, handChoices } from '../kit/stall-elan/index.js';
import { buildWorkerCensus, censusHandViews, censusWorkingHands, loadCensusPolicy, type CensusHand, type WorkerCensus } from './census.js';
import { loadWorkerProfilePolicy, type RegistryFacts } from './profile.js';

const NOW = Date.UTC(2026, 11, 3, 13, 0, 0);
const min = (n: number): number => NOW - n * 60_000;
const iso = (n: number): string => new Date(min(n)).toISOString();
const CLOUD = new Set(['gcp3', 'aws2']);
const READY = 2;

const pool: CensusHand[] = [
  { seat: 'HAND-01', home: 'TC', state: 'idle', host: 'mshq', model: 'x-ai/grok-4.1-fast', address: 'mshq:w1/t1/p1', since: min(30), heartbeatAt: min(1), stalled: false },
  { seat: 'HAND-02', home: 'TC', state: 'working', cell: 'LAND-QUEUE-1', host: 'mshq', model: 'gpt-6.1-terra', address: 'mshq:w1/t2/p2', since: min(5), heartbeatAt: min(1), stalled: false },
  { seat: 'HAND-24', home: 'TC', state: 'no-pane' },
  { seat: 'HAND-17', home: 'TC', state: 'no-pane' },
];
const seatRows: RegistryWorkerRow[] = [
  { address: 'HAND-24', host: 'gcp3', target: 'els:w042/t624/p174', wake: 'els', runtime: 'eln' },
  { address: 'HAND-17', host: 'aws2', target: 'els:w051/t617/p998', wake: 'els', runtime: 'eln' },
];
const panesAt = (aws2State: 'WORKING' | 'STALLED'): PaneRow[] => [
  { address: 'mshq:w1/t1/p1', host: 'mshq', status: { state: 'IDLE', since: min(30) } },
  { address: 'mshq:w1/t2/p2', host: 'mshq', status: { state: 'WORKING', since: min(5) } },
  { address: 'gcp3:w042/t624/p174', host: 'gcp3', model: 'claude:claude-sonnet-5-5', status: { state: 'IDLE', since: min(50) } },
  { address: 'aws2:w051/t617/p998', host: 'aws2', model: 'agy:gemini-4-hydrogen-high', status: { state: aws2State, since: min(25) } },
];
const row = (r: Partial<RegistryFacts> & Pick<RegistryFacts, 'id' | 'kind' | 'actualState' | 'updatedAt'>): RegistryFacts =>
  ({ host: null, owner: null, parent: null, capabilitiesJson: null, ...r });
const registry: RegistryFacts[] = [
  row({ id: 'w-acp-claude', kind: 'pane-agent', actualState: 'idle', updatedAt: iso(15), owner: 'DSP', host: 'gcp3',
    capabilitiesJson: '{"fleet":{"driver":"child-harness"},"model":"claude:claude-sonnet-5-5"}' }),
  row({ id: 'w-codex', kind: 'pane-agent', actualState: 'working', updatedAt: iso(2), owner: 'DSP', host: 'aws2',
    capabilitiesJson: '{"fleet":{"driver":"child-harness"},"cellId":"DRAFT-ZERO","model":"gpt-6.1-terra"}' }),
  row({ id: 'am-run-9', kind: 'pane-agent', actualState: 'working', updatedAt: iso(3), paneId: 'mission-feat-x', goal: 'fix the land queue' }),
  row({ id: 'p-pod-3', kind: 'cli', actualState: 'idle', updatedAt: iso(3), goal: 'pod:run-3', paneId: 'p-pod-3' }),
];

function world(aws2State: 'WORKING' | 'STALLED'): { census: WorkerCensus; panes: PaneRow[] } {
  const panes = panesAt(aws2State);
  const discovery = discoverWorkers({ registry: seatRows, panes, live: new Set(['HAND-01', 'HAND-02']), isWorker: () => true });
  const census = buildWorkerCensus({ hands: pool, discovery, registry, policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now: NOW,
    panes: panes as unknown as Readonly<Record<string, unknown>>[] });
  return { census, panes };
}

/** What each supervisor reports from the same census. */
function reports(census: WorkerCensus) {
  const dspHands = censusHandViews(census, () => false, () => undefined);
  const dspKpi = censusWorkingHands(census, READY);
  const guardianRows = censusHandRows(census, census.policy, CLOUD, NOW);
  const supply = supplyRow(READY, census.kpi, guardianRows);
  const doctor = handStallCandidates(census, census.panes ?? null);
  return { dspHands, dspKpi, guardianRows, supply, doctor };
}

describe('WORKER-UNIFY — three supervisors, one census', () => {
  test('the same hands: DSP · GUARDIAN · RUN-DOCTOR list the same four hands across three hosts (the VM hands included)', () => {
    const r = reports(world('WORKING').census);
    expect(r.dspHands.filter(h => h.state !== 'no-pane').map(h => h.seat).sort()).toEqual(['HAND-01', 'HAND-02', 'HAND-17', 'HAND-24']);
    expect(r.guardianRows.map(x => x.id)).toEqual(['HAND-01', 'HAND-02', 'HAND-17', 'HAND-24']);
    expect(r.doctor.candidates!.map(c => `${c.seat}@${c.address}`)).toEqual([
      'HAND-01@mshq:w1/t1/p1', 'HAND-02@mshq:w1/t2/p2', 'HAND-17@aws2:w051/t617/p998', 'HAND-24@gcp3:w042/t624/p174',
    ]);
  });

  test('the same idle: DSP idle hands = GUARDIAN idle hand rows · the census idle 3 (two hands ⊕ the ACP claude child) = GUARDIAN supply idle = the KPI idle', () => {
    const { census } = world('WORKING');
    const r = reports(census);
    expect(r.dspHands.filter(h => h.state === 'idle').map(h => h.seat).sort()).toEqual(['HAND-01', 'HAND-24']);
    expect(r.guardianRows.filter(x => x.status === 'idle').map(x => x.id)).toEqual(['HAND-01', 'HAND-24']);
    expect(census.kpi.idle).toBe(3);
    expect(r.supply.facts.idle).toBe(3);
    expect(r.dspKpi.idle).toBe(3);
    expect(r.supply.facts.idleVm).toBe(1);
  });

  test('brain per worker: the remote VM hands carry the observed ACP brain and their host', () => {
    const { census } = world('WORKING');
    const b = (id: string) => census.profiles.find(p => p.id === id)!;
    expect([b('HAND-24').host, b('HAND-24').brain?.family, b('HAND-24').brainFrom, b('HAND-24').address]).toEqual(['gcp3', 'acp:claude', 'pane', 'gcp3:w042/t624/p174']);
    expect([b('HAND-17').host, b('HAND-17').brain?.family]).toEqual(['aws2', 'acp:agy']);
    expect([b('w-codex').brain?.family, b('w-acp-claude').brain?.family]).toEqual(['codex', 'acp:claude']);
  });

  test('«일하는 손 비율» before the stall: working 4 (2 hands + codex child + mission) · idle with ready work 2 · stalled 0 → 0.667 · supply short 0', () => {
    const k = reports(world('WORKING').census).dspKpi;
    expect([k.ratio, k.working, k.idleWithWork, k.stalled, k.causes.assign, k.causes.stall, k.causes.supply]).toEqual([0.667, 4, 2, 0, 2, 0, 0]);
    expect(k.owners).toEqual({ assign: 'DSP', stall: 'RUN-DOCTOR', supply: 'GUARDIAN' });
  });

  test('the aws2 hand stalls: RUN-DOCTOR classifies it and acts · DSP KPI drops 0.667 → 0.5 · GUARDIAN supply row unchanged', () => {
    const before = reports(world('WORKING').census);
    const { census } = world('STALLED');
    const after = reports(census);
    // census: the VM hand bound only as a registry row stalls like a local one
    expect(census.profiles.find(p => p.id === 'HAND-17')!.state).toBe('stalled');
    expect([census.kpi.stalled, census.kpi.working]).toEqual([1, 3]);
    // RUN-DOCTOR: its candidate's pane row says STALLED → the classifier's «silent» → the ladder's table has actions for it
    const cand = after.doctor.candidates!.find(c => c.seat === 'HAND-17')!;
    const st = cand.row.status as { state: string; since: number };
    const view: HandView = { seat: cand.seat, address: cand.address, host: cand.host!, status: { state: st.state, since: st.since }, activity: 'working' };
    const verdict = classifyHand(view, NOW, readHandStallPolicy())!;
    expect(verdict.kind).toBe('silent');
    const rows = elanHandRows([{ seat: verdict.seat, address: verdict.address, host: 'aws2', kind: verdict.kind, minutes: verdict.minutes, sinceMs: verdict.sinceMs }]);
    expect(rows.map(x => `${x.seat}:${x.elanKind}`)).toEqual(['HAND-17:silent']);
    const acts = handChoices(rows[0]!, { demandMin: 10, releaseAfterMin: 30, providerRepeat: 2, choiceHandsMax: 3 }).map(a => `${a.action}@${a.target}`);
    expect(acts).toEqual(['retarget-hand@stall:HAND-17', 'deadline-card@stall:HAND-17']);
    // DSP: the KPI drops (the stalled hand is a lost hand: RUN-DOCTOR's share) · its idle hands are the same two
    expect([after.dspKpi.ratio, after.dspKpi.working, after.dspKpi.stalled, after.dspKpi.causes.stall]).toEqual([0.5, 3, 1, 1]);
    expect(after.dspKpi.ratio! < before.dspKpi.ratio!).toBe(true);
    expect(after.dspHands.find(h => h.seat === 'HAND-17')!.state).toBe('working');
    // GUARDIAN: supply is not a stall — the same ready ÷ idle row
    expect(after.supply.facts).toEqual(before.supply.facts);
    expect([after.supply.facts.ready, after.supply.facts.idle, after.dspKpi.causes.supply]).toEqual([2, 3, 0]);
  });

  test('an unanswered pane listing = unknown for every supervisor, never «0 hands»', () => {
    const { census } = world('WORKING');
    const blind = { ...census, panes: null, sourceErrors: ['federationPaneRows: the federation pane listing did not answer'] };
    expect(handStallCandidates(blind, blind.panes)).toEqual({ candidates: null, unobserved: null });
    expect(supplyRow(READY, null, []).status).toBe('unknown');
  });
});
