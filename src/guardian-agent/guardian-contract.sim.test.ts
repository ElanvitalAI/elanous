// ELAN-INTELLIGENCE-CONTRACT — GUARDIAN scenes on the REAL pulse (runResidentPulse on the shipped agent.yaml) ⊕ the shared organs
// (kit/elan-resident runPulseElan) in a temp universe. 12-03: review_slot_wait_p50 18 vs ≤ 2 and the guardian did nothing — the organ
// is GUARDIAN-KPI-ACT's review-cap-raise (#42223 · kit/review-host-caps); this file proves the contract reads it: the raise is an
// `action` record, a breach with no host to raise is a `missing-organ` with the rows' reasons, an unread KPI is typed.
// Expectations are independent literals (OP rule 11).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileMemory } from '../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from './body.js';
import { guardianDef, resetGuardianDef } from './def.js';
import { runResidentPulse, type PulseDeps, type PulseReport } from './pulse.js';
import { runPulseElan } from '../kit/elan-resident/pulse.js';
import { writeContractFile, type MissingOrganRow } from '../kit/elan-resident/contract.js';
import type { ReviewHostCapsPolicy, ReviewHostIn } from '../kit/review-host-caps/index.js';

const T0 = Date.parse('2026-12-03T08:00:00.000Z');
const at = (m: number) => new Date(T0 + m * 60_000);
let dir = '';
const phaseOff = process.env.ELANOUS_PHASE_OFF;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'guardian-contract-')); resetGuardianDef(); process.env.ELANOUS_PHASE_OFF = '1'; });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); resetGuardianDef(); if (phaseOff === undefined) delete process.env.ELANOUS_PHASE_OFF; else process.env.ELANOUS_PHASE_OFF = phaseOff; });

const state = () => join(dir, 'state');
const home = () => join(state(), 'loop-agents', 'guardian');
// 출처: 내부 문서 `ELAN` (§0j fixture) — the stage-slots snapshot the review wait KPI reads (agent.yaml kpis from: stage-slots.json)
function writeSlots(waitP50: number, snapAt: Date): void {
  mkdirSync(home(), { recursive: true });
  writeFileSync(join(home(), 'stage-slots.json'), JSON.stringify({ at: snapAt.toISOString(), line: '', stages: { review: { kpi: { waitP50 } } } }));
}
// 출처: 내부 문서 `ELAN` (§0j fixture) — review-host-caps policy shape, literal (not read from the product file)
const POLICY: ReviewHostCapsPolicy = { poolCapsFile: '/nonexistent', syncTool: '/nonexistent', syncTimeoutSec: 5, routePurpose: 'pregate', minCap: 1, maxCap: 16, coresPerSlot: 2, ramGiBPerSlot: 8, step: 1, hostsPerTickMax: 2, idleLoadPerCpuMax: 0.5, busyLoadPerCpuMin: 1.0 };

function deps(hosts: ReviewHostIn[] | null, now: Date, raises: string[]): PulseDeps {
  mkdirSync(home(), { recursive: true });
  const memory = fileMemory(state(), { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const post = (): number | null => 1;
  const probes = [{ host: 'host-x', reachable: true, load1: 2, ncpu: 10 }];
  return {
    stateRoot: state(), now, memory, probes: () => probes, fuelSnapshot: () => null, refreshFuel: () => {}, credentials: () => [], scanSecrets: () => [], supervisors: () => [], post,
    heavy: () => ({ view: { now, probes, procs: new Map(), registry: new Map(), ready: null, hands: null }, ports: { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post, audit: () => {} }, close: () => {} }),
    beat: () => {},
    ...(hosts ? {
      reviewHostCaps: () => ({ policy: POLICY, waitP50: 18, hosts }),
      setReviewHostCap: (host: string, from: number, to: number) => { raises.push(`${host} ${from}→${to}`); return { ok: true, line: `${host} ${from}→${to}` }; },
      busStatus: () => 1,
    } : {}),
  };
}

const ACTIONS = ['assign-proposal', 'review-cap-raise', 'register-graph', 'flap-hold', 'catalog-mark', 'lease-close', 'swarm-reclaim', 'input-cut', 'vm-burst', 'route-away', 'reap', 'refresh-key', 'refresh-fuel', 'mirror-push', 'lease-renew'];
async function organs(r: PulseReport, now: Date, missing: MissingOrganRow[]) {
  const spec = guardianDef({ fresh: true }).compiled!.elan!;
  const organDeps = { agentId: 'guardian', existence: '연방의 몸을 지킨다', brain: () => null,
    contract: { write: (f: Parameters<typeof writeContractFile>[1]) => writeContractFile(state(), f), missing: (row: MissingOrganRow) => { missing.push(row); } } };
  return runPulseElan(spec, organDeps, { agentId: 'guardian', address: 'GUARDIAN', supervisor: 'OP', now,
    kpi: { name: 'subs_kpi_breached', target: 0, dir: 'at_most', unit: '서브' }, value: r.elan!.value, unobservable: r.elan!.unobservable, facts: r.elan!.facts, facet: r.elan!.facet, acted: r.elan!.acted, actions: ACTIONS }, state());
}
type ContractFileShape = { kpi: { defects: number; silence: number; blind: number }; records: Array<{ kind: string; kpi: string; organ?: string; target?: string; why?: string; reason?: string }> };
const contractFile = (): ContractFileShape => JSON.parse(readFileSync(join(home(), 'elan-contract.json'), 'utf8'));
const reviewRecords = (f: ContractFileShape) => f.records.filter(r => r.kpi === 'review_slot_wait_p50');

describe('ELAN-INTELLIGENCE-CONTRACT — GUARDIAN review wait organ (review-cap-raise)', () => {
  test('all sub-agent readings unknown propagate through the real pulse into the contract', async () => {
    const d = deps(null, at(0), []);
    const s = d.memory.readState();
    for (const sub of guardianDef().subs) s.sent[`spawn:${sub.id}`] = at(0).toISOString();
    d.memory.writeState(s);
    writeFileSync(join(home(), 'last-pulse.json'), JSON.stringify({ at: at(0).toISOString(), world: [], kpi: [
      { agent: 'pulse', name: 'pulse', kpi: 'health', value: 'unreadable', ok: null, lastSpawn: at(0).toISOString(), why: 'test' },
    ] }));
    const r = runResidentPulse(d);
    expect(r.elan!.value).toBeNull();
    expect(r.elan!.unobservable).toBe('No sub-agent KPIs are observable');
    await organs(r, at(0), []);
    const f = contractFile();
    expect(f.records.find(x => x.kpi === 'subs_kpi_breached')).toEqual({ kind: 'unobservable', kpi: 'subs_kpi_breached', reason: 'No sub-agent KPIs are observable' });
    expect(f.kpi.blind).toBe(0);
  });
  test('12-03: review_slot_wait_p50 18 vs ≤ 2 · an idle host under its bound → the ladder raises it the same pulse · contract records action · defects 0', async () => {
    writeSlots(18, at(-2));   // 출처: 내부 문서 `ELAN` (§0j fixture)
    const raises: string[] = [];
    // 출처: 내부 문서 `ELAN` (§0j fixture) — rev-a 32c/512G load 4 cap 8 (idle · bound 16)
    const r = runResidentPulse(deps([{ host: 'rev-a', ncpu: 32, ramGiB: 512, load1: 4, cap: 8 }], at(0), raises));
    expect(raises).toEqual(['rev-a 8→9']);
    expect(Object.keys(r.elan!.acted).filter(k => k.startsWith('review-cap-raise:'))).toEqual(['review-cap-raise:rev-a']);
    expect(r.elan!.facet.declined['review-cap-raise']).toBeUndefined();
    await organs(r, at(0), []);
    const f = contractFile();
    expect(reviewRecords(f).map(x => [x.kind, x.organ, x.target])).toEqual([['action', 'review-cap-raise', 'rev-a']]);
    expect([f.kpi.silence, f.kpi.blind]).toEqual([0, 0]);
  });

  test('every host busy → no raise · the contract names the missing organ with the rows\' reasons · never silence', async () => {
    writeSlots(18, at(-2));   // 출처: 내부 문서 `ELAN` (§0j fixture)
    const raises: string[] = [];
    // 출처: 내부 문서 `ELAN` (§0j fixture) — rev-b 8c load 9 (busy)
    const r = runResidentPulse(deps([{ host: 'rev-b', ncpu: 8, ramGiB: 32, load1: 9, cap: 2 }], at(0), raises));
    expect(raises).toEqual([]);
    expect(r.elan!.facet.declined['review-cap-raise']!.startsWith('올릴 호스트 없음 — rev-b ')).toBe(true);
    const missing: MissingOrganRow[] = [];
    await organs(r, at(0), missing);
    const f = contractFile();
    expect(reviewRecords(f).map(x => [x.kind, x.organ])).toEqual([['missing-organ', 'review-cap-raise']]);
    expect(missing.filter(m => m.kpi === 'review_slot_wait_p50').map(m => m.organ)).toEqual(['review-cap-raise']);
    expect(f.kpi.silence).toBe(0);
  });

  test('stage-slots.json missing → the review wait is unobservable with the reason (never `?`) · no KPI reading is null · blind 0', async () => {
    const r = runResidentPulse(deps(null, at(0), []));
    const byName = Object.fromEntries(r.elan!.facet.kpis.map(k => [k.name, k.reading]));
    expect(byName.review_slot_wait_p50).toEqual({ kind: 'unobservable', reason: 'stage-slots.json 없음' });
    expect(byName.host_load_per_cpu).toEqual({ kind: 'value', value: 0.2 });
    expect(r.elan!.facet.kpis.some(k => k.reading === null)).toBe(false);
    await organs(r, at(0), []);
    const f = contractFile();
    expect(reviewRecords(f).map(x => [x.kind, x.reason])).toEqual([['unobservable', 'stage-slots.json 없음']]);
    expect(f.kpi.blind).toBe(0);
  });

  test('a stale snapshot (older than elan_kpi_max_age_min 60) reads unobservable(stale …), not a value', () => {
    writeSlots(18, at(-90));   // 출처: 내부 문서 `ELAN` (§0j fixture)
    const r = runResidentPulse(deps(null, at(0), []));
    expect(r.elan!.facet.kpis.find(k => k.name === 'review_slot_wait_p50')!.reading).toEqual({ kind: 'unobservable', reason: 'stale: stage-slots.json 90m old > 60m' });
  });
});
