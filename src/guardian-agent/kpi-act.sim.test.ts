// GUARDIAN-KPI-ACT (12-03) — the guardian KPIs that read «위반» or «?» with no action behind them.
// (a) review_slot_wait_p50 over target → the 임대관 raises per-host review caps (idle hosts first · cores/RAM bound) through the
//     real pulse ⊕ the shared resource-check kind, and posts ONE bus status line per window.
// (b) out_of_policy_model_tabs · hands_gap · world_guide_age_min read their snapshot files (listed reader) — and the 맥박 registers
//     the supervised graphs that write them when the registry has no row (the 12-03 root cause).
// Every expectation is an independent literal (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileMemory } from '../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from './body.js';
import { runResidentPulse, type PulseDeps } from './pulse.js';
import type { HostProbe } from './hosts.js';
import { loadReviewHostCapsPolicy, parseReviewHostCapsPolicy, planReviewHostCaps, reviewHostBound, type ReviewHostCapsPolicy, type ReviewHostIn } from '../kit/review-host-caps/index.js';
import { liveSetReviewHostCap } from '../kit/review-host-caps/live.js';
import { liveStageSlotsPolicy } from '../kit/stage-slots/live.js';
import { liveRegisterSupervised, liveSupervisedGraphs } from '../kit/supervised-graphs/index.js';
import { lintAgentDir } from '../loop-agent/v3/agent-yaml.js';
import { listedRow } from '../loop-agent/v3/listed.js';
import { listTriggers, openTriggerRegistry } from '../loops/trigger-registry.js';

const REPO = resolve(import.meta.dir, '../..');
const T0 = new Date('2026-12-03T06:00:00.000Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

// 출처: #42191 fixture policy literals (graphs/policies/review-host-caps.yaml shape · not read from the product file)
const POLICY: ReviewHostCapsPolicy = { poolCapsFile: '/nonexistent', syncTool: '/nonexistent', syncTimeoutSec: 5, routePurpose: 'pregate', minCap: 1, maxCap: 16, coresPerSlot: 2, ramGiBPerSlot: 8, step: 1, hostsPerTickMax: 2, idleLoadPerCpuMax: 0.5, busyLoadPerCpuMin: 1.0 };
// hosts.pregate order · msb1 32c/512G load 4 · minim5 18c/64G load 2 · mbp 18c/128G load 12.6 · minih 14c/16G · aws1 RAM unknown · gcp1 busy
const HOSTS: ReviewHostIn[] = [
  { host: 'msb1', ncpu: 32, ramGiB: 512, load1: 4, cap: 8 }, // 출처: #42191 fixture (POOL-CAPS review_cap msb1)
  { host: 'mbp', ncpu: 18, ramGiB: 128, load1: 12.6, cap: 6 }, // 출처: #42191 fixture
  { host: 'minim5', ncpu: 18, ramGiB: 64, load1: 2, cap: 6 }, // 출처: #42191 fixture
  { host: 'minih', ncpu: 14, ramGiB: 16, load1: 1, cap: 2 }, // 출처: #42191 fixture
  { host: 'aws1', ncpu: 16, ramGiB: null, load1: 1, cap: 3 }, // 출처: #42191 fixture
  { host: 'gcp1', ncpu: 8, ramGiB: 32, load1: 9, cap: 2 }, // 출처: #42191 fixture
];

describe('(a) review_slot_wait_p50 violation → per-host review cap rebalance', () => {
  test('bound = min(max, cores ÷ 2, RAM ÷ 8) · unknown RAM = no bound', () => {
    expect(HOSTS.map(h => reviewHostBound(h, POLICY))).toEqual([16, 9, 8, 2, null, 4]);
  });

  test('wait 18 > 2: the two idlest spare hosts get +1 (minim5 0.11 before msb1 0.13) · mbp not idle · minih at bound · aws1 unknown · gcp1 busy', () => {
    const p = planReviewHostCaps({ waitP50: 18, target: 2, hosts: HOSTS, policy: POLICY });
    expect(p.violated).toBe(true);
    expect(p.stuck).toBe(false);
    expect(p.raises).toEqual([{ host: 'minim5', from: 6, to: 7 }, { host: 'msb1', from: 8, to: 9 }]);
    expect(p.rows.map(r => `${r.host}:${r.status}`)).toEqual(['msb1:raise', 'mbp:spare', 'minim5:raise', 'minih:at-bound', 'aws1:unknown', 'gcp1:busy']);
  });

  test('a big step never passes the host bound (minim5 6 + 4 → 8 = 64 GiB ÷ 8)', () => {
    const p = planReviewHostCaps({ waitP50: 18, target: 2, hosts: HOSTS, policy: { ...POLICY, step: 4 } });
    expect(p.raises).toEqual([{ host: 'minim5', from: 6, to: 8 }, { host: 'msb1', from: 8, to: 12 }]);
  });

  test('wait at target → no raise · every row ok', () => {
    const p = planReviewHostCaps({ waitP50: 2, target: 2, hosts: HOSTS, policy: POLICY });
    expect(p.raises).toEqual([]);
    expect(new Set(p.rows.map(r => r.status))).toEqual(new Set(['ok']));
  });

  test('violated with every host busy / at bound / unknown → stuck (no raise)', () => {
    const p = planReviewHostCaps({ waitP50: 18, target: 2, hosts: HOSTS.filter(h => ['minih', 'aws1', 'gcp1'].includes(h.host)), policy: POLICY });
    expect([p.stuck, p.raises.length]).toEqual([true, 0]);
  });

  test('live port: POOL-CAPS compare-and-swap then sync · a failed sync puts the old value back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'review-caps-'));
    const file = join(dir, 'POOL-CAPS.json');
    writeFileSync(file, JSON.stringify({ review_cap: { minim5: 6, msb1: 8 }, pod_slots: { msb1: 3 } }));
    const pol = { ...POLICY, poolCapsFile: file };
    const ok = liveSetReviewHostCap('minim5', 6, 7, pol, { sync: () => ({ rc: 0, line: 'minim5 cap=7 result=updated' }) });
    expect(ok).toEqual({ ok: true, line: 'minim5 리뷰 상한 6→7 (minim5 cap=7 result=updated)' });
    expect(JSON.parse(require('node:fs').readFileSync(file, 'utf8'))).toEqual({ review_cap: { minim5: 7, msb1: 8 }, pod_slots: { msb1: 3 } });
    const stale = liveSetReviewHostCap('minim5', 6, 7, pol, { sync: () => ({ rc: 0, line: '' }) });
    expect(stale.ok).toBe(false);
    const bad = liveSetReviewHostCap('msb1', 8, 9, pol, { sync: () => ({ rc: 1, line: 'unreachable_or_error' }) });
    expect(bad.ok).toBe(false);
    expect(JSON.parse(require('node:fs').readFileSync(file, 'utf8')).review_cap).toEqual({ minim5: 7, msb1: 8 });
  });

  test('the real pulse: 임대관 raises msb1 8→9 and minim5 6→7, posts ONE bus line · 35 min later raises again but stays quiet (60-min window) · 70 min later a second line', () => {
    const h = harness();
    // caps follow the raises (the port's world) — the next pulse plans from the raised caps
    runResidentPulse(h.deps(T0));
    expect(h.raises).toEqual(['msb1 8→9', 'minim5 6→7']);
    expect(h.bus).toHaveLength(1);
    expect(h.bus[0]!.body).toContain('리뷰 대기 p50 18 (목표 ≤ 2) → 호스트별 리뷰 상한 올림 msb1 8→9 · minim5 6→7');
    runResidentPulse(h.deps(at(35)));
    expect(h.raises).toEqual(['msb1 8→9', 'minim5 6→7', 'msb1 9→10', 'minim5 7→8']);
    expect(h.bus).toHaveLength(1);
    runResidentPulse(h.deps(at(70)));
    expect(h.raises).toEqual(['msb1 8→9', 'minim5 6→7', 'msb1 9→10', 'minim5 7→8', 'msb1 10→11', 'mbp 6→7']);
    expect(h.bus).toHaveLength(2);
    expect(h.bus[1]!.body).toContain('msb1 10→11 · mbp 6→7');
  });

  test('the real pulse within the raise cooldown (20 min): no second raise on the same hosts, no post', () => {
    const h = harness();
    runResidentPulse(h.deps(T0));
    runResidentPulse(h.deps(at(20)));
    expect(h.raises).toEqual(['msb1 8→9', 'minim5 6→7']);
    expect(h.bus).toHaveLength(1);
  });

  test('shipped review-host-caps.yaml aligns with official review gate 1-8 and caps 18-core/128GiB mbp at 8', () => {
    const reviewStage = liveStageSlotsPolicy().stages.review;
    expect(reviewStage?.floor).toBe(1);
    expect(reviewStage?.ceiling).toBe(8);
    const real = loadReviewHostCapsPolicy();
    expect(real.maxCap).toBeLessThanOrEqual(8);
    expect(real.maxCap).toBe(8);
    expect(real.maxCap).toBeLessThanOrEqual(reviewStage!.ceiling);
    expect(reviewHostBound({ ncpu: 18, ramGiB: 128 }, real)).toBe(8);
    const clamped = parseReviewHostCapsPolicy({
      pool_caps_file: '/tmp/POOL-CAPS.json', sync_tool: '/tmp/caps-sync.py', sync_timeout_sec: 10, route_purpose: 'pregate',
      bounds: { min_cap: 1, max_cap: 16, cores_per_slot: 2, ram_gib_per_slot: 8 },
      step: 1, hosts_per_tick_max: 2, idle_load_per_cpu_max: 0.5, busy_load_per_cpu_min: 1.0,
    }, { min: reviewStage!.floor, max: reviewStage!.ceiling });
    expect(clamped.maxCap).toBe(8);
    expect(reviewHostBound({ ncpu: 18, ramGiB: 128 }, clamped)).toBe(8);
    const plan = planReviewHostCaps({ waitP50: 18, target: 2, hosts: [{ host: 'mbp', ncpu: 18, ramGiB: 128, load1: 1.8, cap: 8 }], policy: real });
    expect(plan.raises).toEqual([]);
    expect(plan.rows[0]?.status).toBe('at-bound');
    const dir = mkdtempSync(join(tmpdir(), 'review-caps-gate-'));
    const file = join(dir, 'POOL-CAPS.json');
    writeFileSync(file, JSON.stringify({ review_cap: { mbp: 8 } }));
    const blocked = liveSetReviewHostCap('mbp', 8, 9, { ...real, poolCapsFile: file }, { sync: () => ({ rc: 0, line: 'should not sync' }) });
    expect(blocked.ok).toBe(false);
    expect(JSON.parse(readFileSync(file, 'utf8')).review_cap).toEqual({ mbp: 8 });
  });
});

describe('(b) the three «?» KPIs read their sources · the 맥박 registers the graphs that write them', () => {
  test('out_of_policy_model_tabs · hands_gap · world_guide_age_min compute from fixture snapshots (listed reader · agent.yaml from:)', () => {
    const state = mkdtempSync(join(tmpdir(), 'guardian-kpi-src-'));
    const home = join(state, 'loop-agents', 'guardian'); mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'hand-model-enforce.json'), JSON.stringify({ at: T0.toISOString(), outOfPolicy: 3 }));
    writeFileSync(join(home, 'hand-converge.json'), JSON.stringify({ at: T0.toISOString(), desired: 6, live: 4, gap: 2 }));
    writeFileSync(join(home, 'world-guide.json'), JSON.stringify({ at: T0.toISOString(), ageMin: 7 }));
    const lint = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'guardian'), { triggersDir: join(REPO, 'graphs', 'triggers') });
    expect(lint.errors).toEqual([]);
    const row = listedRow(lint.compiled!, state);
    const pick = (n: string) => row.kpis.find(k => k.name === n);
    expect(pick('out_of_policy_model_tabs')).toMatchObject({ value: 3, ok: false });
    expect(pick('hands_gap')).toMatchObject({ value: 2, ok: true });
    expect(pick('world_guide_age_min')).toMatchObject({ value: 7, ok: true });
  });

  test('empty registry: the pulse registers hand-model-enforce · hand-converge · world-guide-refresh (create only) and the next pulse sees them registered', () => {
    const h = harness({ registry: true });
    const r1 = runResidentPulse(h.deps(T0));
    const db = openTriggerRegistry(h.root);
    const ids = (() => { try { return listTriggers(db).map(t => t.graphId); } finally { db.close(); } })();
    expect(ids).toContain('hand-model-enforce');
    expect(ids).toContain('hand-converge');
    expect(ids).toContain('world-guide-refresh');
    // the detector's case ladder: normalized by the act in the same pulse → no open case for the three (a refused one stays open)
    const opened = (r1.cases?.opened ?? []).join(' ');
    expect(['hand-model-enforce', 'hand-converge', 'world-guide-refresh'].filter(g => opened.includes(`supervised-unregistered:${g}`))).toEqual([]);
    expect(opened).toContain('supervised-unregistered:res-patrol');
    const after = liveSupervisedGraphs(REPO, h.root, [{ graph: 'hand-model-enforce', file: null, kpis: ['out_of_policy_model_tabs'] }, { graph: 'no-such-graph', file: null, kpis: [] }]);
    expect(after?.map(g => `${g.graph}:${g.status}`)).toEqual(['hand-model-enforce:registered', 'no-such-graph:no-decl']);
  });

  test('register door: a declaration whose owner agent is missing is refused (never registered silently)', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-reg-'));
    mkdirSync(join(root, 'graphs', 'triggers'), { recursive: true });
    writeFileSync(join(root, 'graphs', 'triggers', 'ghost.yaml'), "graph_id: ghost\nsupervisors:\n  - { ref: 'loop:nobody@1', role: primary }\nloop:\n  owner: OP\n  trigger:\n    cron: '*/5 * * * *'\n  goal:\n    kind: file-mtime\n    path: /tmp/x\n");
    const r = liveRegisterSupervised(root, join(root, 'state'), 'graphs/triggers/ghost.yaml');
    expect(r.ok).toBe(false);
    expect(r.line).toContain('등록 거절');
  });
});

function harness(o: { registry?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'guardian-kpi-act-'));
  const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const caps: Record<string, number> = Object.fromEntries(HOSTS.map(h => [h.host, h.cap!]));
  const raises: string[] = []; const bus: Array<{ key: string; body: string }> = [];
  const probes: HostProbe[] = [{ host: 'msb1', reachable: true, load1: 4, ncpu: 32 }, { host: 'minim5', reachable: true, load1: 2, ncpu: 18 }];
  const view = (now: Date): GuardianView => ({ now, probes, procs: new Map([['msb1', []]]), registry: new Map(), ready: null, hands: null });
  const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} };
  const deps = (now: Date): PulseDeps => ({
    stateRoot: root, now, memory,
    probes: () => probes, fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {},
    supervisors: () => [], post: () => 1, heavy: () => ({ view: view(now), ports, close: () => {} }), beat: () => {},
    reviewHostCaps: () => ({ policy: POLICY, waitP50: 18, hosts: HOSTS.map(h => ({ ...h, cap: caps[h.host]! })) }),
    setReviewHostCap: (host, from, to) => { if (caps[host] !== from) return { ok: false, line: 'moved' }; caps[host] = to; raises.push(`${host} ${from}→${to}`); return { ok: true, line: `${host} ${from}→${to}` }; },
    busStatus: (key, body) => { if (bus.some(b => b.key === key)) return 0; bus.push({ key, body }); return bus.length; },
    ...(o.registry ? {
      supervisedGraphs: (sup: Parameters<NonNullable<PulseDeps['supervisedGraphs']>>[0]) => liveSupervisedGraphs(REPO, root, sup),
      registerGraph: (file: string) => liveRegisterSupervised(REPO, root, file),
    } : {}),
  });
  return { root, deps, raises, bus };
}
