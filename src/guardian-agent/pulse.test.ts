import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileMemory } from '../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from './body.js';
import { codexHomeMeta, liveCredentials, livePulseDeps, runResidentPulse, type PulseDeps } from './pulse.js';
import { movedAwayMarker } from '../kit/guardian-pulse/pulse-credentials.js';
import { dueSubAgents, memorySpawnLedger, renderKpiTable, SUB_AGENTS, worldEvents } from './subagents.js';
import { diffWorld, readPulseSnapshot, renderWorld, supervisorEntries } from './world.js';
import type { HostProbe } from './hosts.js';
import type { Proc } from './reaper.js';
import { accountEntries, annotateRoutes, judgeFuel, type UsageSnapshot } from './fuel.js';
import { credentialEntries, judgeKeys, type CredentialIn, type ExposureIn } from './keys.js';
import { openCase, readCases } from '../kit/case-ledger/index.js';
import { readMemory, recallForSignature, type CaseTreatmentEvent } from '../kit/immune/memory-ledger.js';
import { fileQueue, guardianPolicyDefaults, memoryQueue, resolveCapacityConflict, resolveGuardianPolicy } from '../kit/guardian-pulse/hardening.js';
import type { SpawnLedger, SpawnLine } from './subagents.js';
import { appendFileSync, writeFileSync } from 'node:fs';
import { parseRemoteProbe, REMOTE_MIRROR_PROBE_PY } from '../kit/credential-keeper/remote-mirror.js';
import { spawnSync } from 'node:child_process';
import { gp } from './def.js';
import { readVaccineEvents } from '../kit/immune/vaccine.js';

const T0 = new Date('2026-11-27T10:00:00.000Z');
const H = 3_600_000;

function harness(fuel: { snap?: UsageSnapshot | null; fresh?: UsageSnapshot | null; creds?: CredentialIn[]; exposures?: ExposureIn[] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'guardian-pulse-'));
  const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  let refreshed = 0; let snap = fuel.snap ?? null;
  const posts: Array<{ key: string; to: string; body: string }> = []; const routes: string[] = []; const killed: number[] = [];
  let probes: HostProbe[] = [
    { host: 'msb1', reachable: true, load1: 135, ncpu: 32 }, { host: 'minim5', reachable: true, load1: 1.9, ncpu: 18 },
    { host: 'minih', reachable: true, load1: 3.8, ncpu: 14 }, { host: 'mbp', reachable: true, load1: 4.7, ncpu: 18 },
  ];
  const orphans: Proc[] = Array.from({ length: 5 }, (_, i) => ({ pid: 500 + i, ppid: 1, pgid: 500 + i, ageMs: 30 * H, cpu: 50, command: `bun /x/src/els/holder-main.ts --state-root /tmp/els-${i} --pane p${i}` }));
  const view = (now: Date): GuardianView => ({ now, probes, procs: new Map([['msb1', orphans.filter(p => !killed.includes(p.pid))]]), registry: new Map(), ready: { total: 20, p0: 1 }, hands: [{ seat: 'H1', host: null, state: 'idle', idleMs: 0 }] });
  const ports: GuardianPorts = { memory, kill: (_h, c) => { killed.push(...c.map(x => x.pid)); return { killed: c.map(x => x.pid), skipped: [] }; }, writeRoute: r => { routes.push(r.host ?? '-'); }, post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; }, audit: () => {} };
  const deps = (now: Date): PulseDeps => ({
    stateRoot: root, now, memory,
    probes: () => probes,
    fuelSnapshot: () => snap,
    credentials: () => fuel.creds ?? [],
    scanSecrets: () => fuel.exposures ?? [],
    refreshFuel: () => { refreshed++; if (fuel.fresh !== undefined) snap = fuel.fresh; },
    supervisors: () => [
      { id: 'land-graph', owner: 'TC', everyMin: 10, lastAt: new Date(now.getTime() - 2 * H).toISOString(), lastStatus: 'done', badSince: null, via: 'trigger' }, // dead: 2h > 3 × 10m
      { id: 'judge-butler', owner: 'OP', everyMin: 10, lastAt: new Date(now.getTime() - 5 * 60_000).toISOString(), lastStatus: 'done', badSince: new Date(now.getTime() - 90 * 60_000).toISOString(), via: 'trigger' }, // bad 90m
      { id: 'op-pulse', owner: 'OP', everyMin: 10, lastAt: new Date(now.getTime() - 3 * 60_000).toISOString(), lastStatus: 'done', badSince: null, via: 'trigger' },
    ],
    post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; },
    heavy: () => ({ view: view(now), ports, close: () => {} }),
    beat: () => {},
  });
  return { root, memory, posts, routes, killed, deps, refreshed: () => refreshed, setProbes: (p: HostProbe[]) => { probes = p; } };
}

test.each([
  ['missing account entry', '{"providers":{}}', '항목 없음'],
  ['read failure', null, '읽기 실패'],
] as const)('fresh CLI auth with consumer auth.json %s → judgeRemoteMirror requests one repush and opens one case', (_kind, aggregate, reason) => {
  const account = 'acct-b';
  const storeKey = `openai-codex:${account}`;
  const host = 'host-b';
  const expiry = T0.getTime() + (gp('remote_cred_min_left_h') + gp('key_refresh_before_h')) * H;
  const h = harness({ creds: [{ provider: storeKey, connected: true, expiresAt: expiry, lastRefresh: T0.toISOString() }] });
  try {
    const mirror = join(h.root, '.elanous', 'remote-parent-credentials', 'cli-mirror');
    const cli = join(mirror, 'codex-accounts', account);
    mkdirSync(cli, { recursive: true });
    const jwt = `e30.${Buffer.from(JSON.stringify({ exp: expiry / 1000 })).toString('base64url')}.sig`;
    writeFileSync(join(cli, 'auth.json'), JSON.stringify({ tokens: { access_token: jwt }, last_refresh: T0.toISOString() }));
    writeFileSync(join(cli, 'config.toml'), '');
    const consumerAuth = join(mirror, 'auth.json');
    if (aggregate === null) mkdirSync(consumerAuth);
    else writeFileSync(consumerAuth, aggregate);
    const result = spawnSync('python3', ['-'], {
      input: REMOTE_MIRROR_PROBE_PY, encoding: 'utf8', env: { ...process.env, HOME: h.root },
    });
    expect(result.status).toBe(0);
    const probe = parseRemoteProbe(result.stdout);
    expect(probe?.accounts).toMatchObject([{ account, auth: true, config: true, expiresAt: expiry }]);
    const requests: string[] = [];
    const report = runResidentPulse({
      ...h.deps(T0), onlySub: 'keys',
      remoteHosts: () => [host],
      remoteProbe: () => probe,
      mirrorPush: target => { requests.push(target); return { ok: false, line: 'fixture leaves aggregate stale' }; },
    });
    expect(requests).toEqual(['host-b']);
    expect(report.cases?.opened).toEqual(['remote-mirror-fresh:host-b']);
    expect(readCases(h.root, 'guardian-keys')).toMatchObject([
      { id: 'remote-mirror-fresh:host-b', history: expect.arrayContaining([
        expect.objectContaining({ state: 'detected', why: expect.stringContaining(`소비자 미러 ${reason} acct-b`) }),
      ]) },
    ]);
  } finally {
    rmSync(h.root, { recursive: true, force: true });
  }
});

test('live guardian treatment source converges queue cases and exposes graded recall', () => {
  const h = harness();
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = h.root;
  const receipt = {
    signature: { zone: 'queue', antigen: 'missing-car', cause: 'unloaded', target: 'car-1' },
    treatment: { action: 'requeue', target: 'car-1', undo: 'drop-row' },
    outcome: 'success', at: T0.toISOString(), simReplaySha: 'a'.repeat(40),
  } satisfies CaseTreatmentEvent;
  try {
    const live = livePulseDeps(T0);
    try {
      // Keep the live ledger source and substitute the harness for operational probes and actions.
      const { treatmentEvents, stateRoot } = live;
      const deps = { ...h.deps(T0), treatmentEvents, stateRoot };
      expect(live.stateRoot).toBe(h.root);
      // a fresh federation: the live source carries only the shipped vaccines (immune.yaml vaccines[] · ELAN-IMMUNE-OBSERVE-PATROL)
      const shipped = readVaccineEvents();
      expect(live.treatmentEvents?.()).toEqual(shipped);
      expect(openCase(h.root, {
        domain: 'immune-queue', id: 'queue-treatment-1', subject: 'car-1',
        owner: 'queue-patrol', slaMin: 5, by: 'queue-patrol', why: 'requeued', meta: receipt,
      }, T0)).not.toBeNull();
      runResidentPulse(deps);
      expect(readMemory(h.root).filter(r => !String(r.body.eventId).startsWith('vaccine:'))).toMatchObject([{ kind: 't-memory', body: { result: 'success', grade: 'auto' } }]);
      expect(readMemory(h.root)).toHaveLength(shipped.length + 1);
      expect(recallForSignature(receipt.signature, h.root, T0.getTime())).toMatchObject({
        kind: 'hit', row: { body: { grade: 'auto', attempts: 1 } },
      });
      runResidentPulse(deps);
      expect(readMemory(h.root)).toHaveLength(shipped.length + 1);
    } finally {
      live.close();
    }
  } finally {
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    rmSync(h.root, { recursive: true, force: true });
  }
});

describe('guardian thin body — pulse aggregates, spawns sub-agents (one line each), decides the route', () => {
  test('first pulse at 10:00 (msb1 135/32 · a dead and a bad supervisor): all 10 spawn once (+ 신경 neuron · GUARDIAN-TO-ELAN · VM 감각 vm · GUARDIAN-FULL-ELAN), each in its own line; the body writes the route', () => {
    const h = harness();
    const r = runResidentPulse(h.deps(T0));
    expect(r.spawned.map(s => s.split('(')[0]).sort()).toEqual(['fuel', 'host-baseline', 'keys', 'lease', 'macrophage', 'neuron', 'patrol', 'post', 'pulse', 'vm']);
    const captains = JSON.parse(readFileSync(join(h.root, 'immune/body-captains.json'), 'utf8'));
    expect(captains.map((row: { kind: string }) => row.kind)).toEqual(['capsule', 'ta-pod', 'hand-tab', 'harness-child', 'subagent']);
    expect(captains.every((row: { observed: number | null; incomplete: string | null }) => row.observed === null && row.incomplete)).toBe(true);
    expect(r.spawned).toContain('lease(event host-overload)');
    expect(r.spawned).toContain('pulse(event supervisor-dead)');
    // LOOP-AGENTS-AS-PLUGINS P1: a dead trigger is the registry's (refire · retry · owner card) — the 맥박 only counts it
    expect(h.posts.some(p => p.body.includes('감독자 재기동'))).toBe(false);
    expect(h.posts.some(p => p.to === 'COS' && p.body.includes('원래 OP') && p.body.includes('재부착 제안') && p.body.includes('judge-butler'))).toBe(true); // bad 90m → reattach, never retire · GUARDIAN-FULL-ELAN: not first-class → the COS door
    expect(h.killed.sort()).toEqual([500, 501, 502, 503, 504]); // 대식세포 reaped the orphans
    expect(h.routes).toEqual(['minim5']); // final load-switch decision by the body
    expect(r.route).toBe('minim5');
    const snap = readPulseSnapshot(h.root)!;
    expect(snap.kpi).toHaveLength(10);
    // STATE-CONVERGE: this world has no target ports → the 기준선관 says so (never ssh from a sim)
    expect(renderKpiTable(snap.kpi)).toContain('host-baseline: 수렴 포트 없음 (이 우주)');
    expect(renderKpiTable(snap.kpi)).toContain('✘ 맥박(pulse) — 감독자·호스트 heartbeat 결손 0: 감독자 결손 2/3');
    // GUARDIAN-SUBS: patrol/post run (no peer registered in this world → «?», never «not built yet» and never a false 0)
    expect(renderKpiTable(snap.kpi)).toContain('· 순찰대(patrol) — 좀비 런 0 · 미분류 사망 0: 좀비 런 ? · 미분류 사망 ? · 실패 진단 ? · 루프 예외 0 · 응답 없는 서브 0/0');
    expect(renderKpiTable(snap.kpi)).toContain('· 우체국·레일지기(post) — SLA 초과 우편 0 · 레일 회귀 즉시 카드: SLA 초과 우편 ? · 잠든 수신처 ? · 레일 ? · 응답 없는 서브 0/0');
    expect(renderWorld(snap.world)).toContain('msb1 overloaded 4.22');
    // every spawn is one line, opened and closed
    const lines = h.memory.cases().filter(c => c.kind === 'spawn');
    expect(lines.filter(c => c.why.startsWith('open')).length).toBe(10);
    expect(lines.filter(c => c.why.startsWith('close')).length).toBe(10);
    expect(memorySpawnLedger(h.memory).openLines()).toEqual([]);
  });

  test('a pulse one minute later spawns nothing (cadence not due · events debounced 2 min); five minutes later the events re-spawn their owners', () => {
    const h = harness();
    runResidentPulse(h.deps(T0));
    expect(runResidentPulse(h.deps(new Date(T0.getTime() + 60_000))).spawned).toEqual([]);
    const r3 = runResidentPulse(h.deps(new Date(T0.getTime() + 5 * 60_000)));
    expect(r3.spawned.map(s => s.split('(')[0]).sort()).toEqual(['lease', 'macrophage', 'neuron', 'pulse']);
  });

  test('live pulse stores the HQ census and resets the load window when anywhere work appears', () => {
    const h = harness();
    const pulse = (elapsed: number, processTable: string) => {
      const at = T0.getTime() + elapsed;
      runResidentPulse({
        ...h.deps(new Date(at)),
        hqLoadSample: () => ({ host: 'synthetic-authority', at, load1: 4, ncpu: 4, processTable }),
      });
      return readPulseSnapshot(h.root)?.hqLoad;
    };
    expect(pulse(0, 'eln hq arbiter')).toMatchObject({ ratio: 1, anywhereProcesses: 0, healthySince: T0.getTime(), done: false });
    expect(pulse(30_000, 'bun src/els/holder-main.ts --state-root /var/lib/elanous --pane p1 -- bun bin/elanous.mjs loop view guardian\nbun bin/elanous.mjs loop view guardian --state-root /var/lib/elanous')).toMatchObject({ anywhereProcesses: 0, workloads: [], healthySince: T0.getTime(), done: false });
    expect(pulse(60_000, 'bun test src/hq/load-receipt.ts')).toMatchObject({ anywhereProcesses: 1, workloads: ['test-run'], healthySince: null, done: false });
  });

  test('a spawn line left open past its TTL is reaped by the parent', () => {
    const h = harness();
    const ledger = memorySpawnLedger(h.memory);
    ledger.open({ agent: 'patrol', by: 'GUARDIAN', why: 'cadence', resource: 'local', ttlMin: 10, at: new Date(T0.getTime() - 20 * 60_000).toISOString() });
    const r = runResidentPulse(h.deps(T0));
    expect(r.reaped).toEqual(['patrol-1']);
  });

  test('shadow records the world and spawns nothing; healthy world → only cadence spawns', () => {
    const h = harness();
    h.memory.setLevel('shadow', 'RES', 'drill', T0);
    const r = runResidentPulse(h.deps(T0));
    expect(r.spawned).toEqual([]); expect(h.killed).toEqual([]);
    expect(readPulseSnapshot(h.root)!.world.length).toBeGreaterThan(0);
  });
});

describe('world · sub-agent units', () => {
  test('supervisor status: dead after 3 cadences · broken on exception · bad after 60 min · beat via watcher status', () => {
    const now = T0;
    const e = supervisorEntries([
      { id: 'a', owner: 'X', everyMin: 10, lastAt: new Date(now.getTime() - 31 * 60_000).toISOString(), lastStatus: 'done', badSince: null, via: 'trigger' },
      { id: 'b', owner: 'X', everyMin: 10, lastAt: new Date(now.getTime() - 5 * 60_000).toISOString(), lastStatus: 'exception', badSince: null, via: 'trigger' },
      { id: 'c', owner: 'X', everyMin: null, lastAt: null, lastStatus: null, badSince: new Date(now.getTime() - 61 * 60_000).toISOString(), via: 'trigger' },
      { id: 'beat:w', owner: null, everyMin: 5, lastAt: null, lastStatus: 'DEAD', badSince: null, via: 'beat', watcherStatus: 'DEAD' },
    ], now);
    expect(e.map(x => `${x.id}:${x.status}`)).toEqual(['a:dead', 'b:broken', 'c:bad', 'beat:w:dead']);
  });

  test('events → due sub-agents; diff reports changes', () => {
    const ev = worldEvents([{ kind: 'host', id: 'msb1', owner: null, status: 'overloaded', lastSeen: null, facts: {} }, { kind: 'account', id: 'codex:team', owner: null, status: 'low', lastSeen: null, facts: { used: 0.93 } }]);
    expect([...ev].sort()).toEqual(['fuel-90', 'host-overload']);
    const all = Object.fromEntries(SUB_AGENTS.map(s => [s.id, T0.toISOString()]));
    expect(dueSubAgents(ev, all, T0.getTime() + 3 * 60_000).map(d => `${d.spec.id}:${d.why}`)).toEqual(['lease:event host-overload', 'fuel:event fuel-90', 'macrophage:event host-overload', 'neuron:cadence 2m']);
    expect(diffWorld([{ kind: 'host', id: 'msb1', owner: null, status: 'ok', lastSeen: null, facts: {} }], [{ kind: 'host', id: 'msb1', owner: null, status: 'overloaded', lastSeen: null, facts: {} }], 'now')).toEqual([{ at: 'now', kind: 'host', id: 'msb1', from: 'ok', to: 'overloaded' }]);
  });
});

describe('연료관 — accounts from the status snapshot · alerts before the 95 % cap · floor gone · stale refresh', () => {
  const snapAt = (ts: number): UsageSnapshot => ({ ts, accounts: [
    { provider: 'codex', account: 'team', usedPercent: 93, resetsIn: '2d 3h', status: 'ok' },
    { provider: 'codex', account: 'third', usedPercent: 96, status: 'ok' },
    { provider: 'codex', account: 'default', usedPercent: 40, status: 'ok' },
    { provider: 'zai', account: 'default', usedPercent: 100, status: 'ok' },
    { provider: 'openrouter', account: 'default', usedPercent: null, leftUsd: 0, status: 'ok' },
  ] });

  test('pulse folds the snapshot into account rows; ≥90 % spawns the 연료관 on its event; OP alerted per account hourly; floor gone = 🚨', () => {
    const h = harness({ snap: snapAt(T0.getTime() - 60_000) });
    const r = runResidentPulse(h.deps(T0));
    expect(r.spawned).toContain('fuel(event fuel-90)');
    const fuelPosts = h.posts.filter(p => p.key.startsWith('guardian-fuel'));
    expect(fuelPosts.map(p => p.key.split(':').slice(0, 3).join(':')).sort()).toEqual(['guardian-fuel-floor:2026-11-27T10', 'guardian-fuel:codex:team', 'guardian-fuel:codex:third', 'guardian-fuel:openrouter:default', 'guardian-fuel:zai:default'].sort());
    expect(fuelPosts.find(p => p.key.startsWith('guardian-fuel:codex:team'))!.body).toContain('93% · 리셋 2d 3h');
    expect(fuelPosts.find(p => p.key.startsWith('guardian-fuel-floor'))!.body).toContain('바닥 소진');
    expect(h.refreshed()).toBe(0); // fresh snapshot → no refresh
    const kpi = readPulseSnapshot(h.root)!.kpi.find(k => k.agent === 'fuel')!;
    expect(kpi.ok).toBe(false); expect(kpi.value).toContain('codex:third 96%');
    // the next fuel spawn within the hour repeats no alert
    runResidentPulse(h.deps(new Date(T0.getTime() + 5 * 60_000)));
    expect(h.posts.filter(p => p.key.startsWith('guardian-fuel'))).toHaveLength(5);
  });

  test('a stale snapshot is refreshed once by the 연료관, then judged on the fresh numbers', () => {
    const fresh: UsageSnapshot = { ts: T0.getTime(), accounts: [{ provider: 'codex', account: 'team', usedPercent: 20, status: 'ok' }] };
    const h = harness({ snap: { ...snapAt(T0.getTime() - 30 * 60_000), accounts: [{ provider: 'codex', account: 'team', usedPercent: 50, status: 'ok' }] }, fresh });
    runResidentPulse(h.deps(T0));
    expect(h.refreshed()).toBe(1);
    expect(readPulseSnapshot(h.root)!.kpi.find(k => k.agent === 'fuel')).toMatchObject({ ok: true, value: 'codex:team 20%' });
  });

  test('units: shares, statuses, stale flag', () => {
    const rows = accountEntries(snapAt(T0.getTime() - 20 * 60_000), T0.getTime());
    expect(rows.map(r => `${r.id}:${r.status}`)).toEqual(['codex:team:low', 'codex:third:exhausted', 'codex:default:ok', 'zai:default:exhausted', 'openrouter:default:exhausted']);
    const v = judgeFuel(rows);
    expect(v).toMatchObject({ low: ['codex:team'], floorGone: true, stale: true });
    expect(judgeFuel([]).value).toBe('계정 잔량 스냅숏 없음 (eln usage status-cache)'); // ok/miss = the agent.yaml KPI line (CODE-BODY-TO-KIND)
  });

  test('units (GUARDIAN-SUBS 11-28): an exhausted account the decision took off the subscription route is normalized — no miss, no fuel-90', () => {
    const snap: UsageSnapshot = { ts: T0.getTime(), accounts: [{ provider: 'codex', account: 'team', usedPercent: 2, status: 'ok' }, { provider: 'codex', account: 'third', usedPercent: 100, status: 'ok' }, { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' }] };
    const routes = { accounts: { 'codex:team': { pack: 'openai-codex', routed: true, routable: true, level: 'L0' }, 'codex:third': { pack: 'openai-codex', routed: false, routable: true, level: 'L3' }, 'codex:default': { pack: 'openai-codex', routed: false, routable: true, level: 'L3' } }, providers: { 'openai-codex': ['team'] } };
    const rows = annotateRoutes(accountEntries(snap, T0.getTime()), routes);
    expect(judgeFuel(rows)).toMatchObject({ stuck: [], floorGone: false, skipped: ['codex:third', 'codex:default'], dry: [], value: 'codex:team 2% · codex:third 100% 건너뜀 · codex:default 100% 건너뜀 · 소진·경로 잔존 0 · 건너뜀 2 · 강등 0' });
    // 96 % on a pack cap of 100 % → still routed, demoted + a tier down at L2 → handled, not a miss (GRD-FUEL-7DAY)
    const l2 = annotateRoutes(accountEntries({ ts: T0.getTime(), accounts: [{ provider: 'codex', account: 'team', usedPercent: 96, status: 'ok' }] }, T0.getTime()), { providers: { 'openai-codex': ['team'] }, accounts: { 'codex:team': { pack: 'openai-codex', routed: true, routable: true, level: 'L2' } } });
    expect(judgeFuel(l2)).toMatchObject({ stuck: [], dry: [], demoted: ['codex:team'], value: 'codex:team 96% 강등 · 소진·경로 잔존 0 · 건너뜀 0 · 강등 1' });
    expect([...worldEvents(l2)]).toEqual([]);
    expect([...worldEvents(rows)]).toEqual([]);
    // still on the subscription route at 100 % = the real miss · every account unroutable = dry
    const stuck = annotateRoutes(accountEntries(snap, T0.getTime()), { ...routes, accounts: { ...routes.accounts, 'codex:third': { pack: 'openai-codex', routed: true, routable: true, level: 'L0' } } });
    expect(judgeFuel(stuck)).toMatchObject({ stuck: ['codex:third'] });
    expect([...worldEvents(stuck)]).toEqual(['fuel-90']);
    const dry = annotateRoutes(accountEntries(snap, T0.getTime()), { providers: { 'openai-codex': [] }, accounts: Object.fromEntries(Object.keys(routes.accounts).map(k => [k, { pack: 'openai-codex', routed: false, routable: false, level: 'L3' }])) });
    expect(judgeFuel(dry)).toMatchObject({ dry: ['openai-codex'] });
  });
});

describe('열쇠지기 — credential metadata rows · stopped refresh = stale · exposure = one 🚨 per row', () => {
  test('a token that stopped refreshing spawns the keys sub-agent; exposures carded once; values never handled', () => {
    const creds: CredentialIn[] = [
      { provider: 'openai-codex', connected: true, home: '/h/codex-default', expiresAt: T0.getTime() + H, lastRefresh: new Date(T0.getTime() - H).toISOString() },
      { provider: 'grok', connected: true, expiresAt: T0.getTime() - 9 * 24 * H, lastRefresh: new Date(T0.getTime() - 9 * 24 * H).toISOString() },
      { provider: 'gws', connected: false, expiresAt: null, lastRefresh: null },
    ];
    const h = harness({ creds, exposures: [{ store: 'logs', rowId: '9912', kind: 'token-prefix', prefix: 'sk-a', length: 51 }] });
    const r = runResidentPulse(h.deps(T0));
    expect(r.spawned).toContain('keys(event credential-expiring)');
    expect(h.posts.filter(p => p.key.startsWith('guardian-key-stale')).map(p => p.key.split(':').slice(1, 3).join(':')).sort()).toEqual(['oauth:grok', 'oauth:gws']);
    const card = h.posts.find(p => p.key.startsWith('guardian-expose'))!;
    expect(card.body).toContain('logs 행 9912'); expect(card.body).toContain('길이 51'); expect(card.body).toContain('값은 옮기지 않았다');
    // FUEL-KEYS-R3-EDGES (#40656 r3): unrefreshedSoon KPI is scoped to codex-home credentials only (excludes grok).
    expect(readPulseSnapshot(h.root)!.kpi.find(k => k.agent === 'keys')).toMatchObject({ ok: false, value: '자격 3 · 만료/정지 oauth:grok,oauth:gws · 노출 1 · 만료 48h 이내 미갱신 1 (oauth:openai-codex)' });
    runResidentPulse(h.deps(new Date(T0.getTime() + 5 * 60_000)));
    expect(h.posts.filter(p => p.key.startsWith('guardian-expose'))).toHaveLength(1);
  });

  // Terra #40656 r1 ①② · r2 ①: the home is the only truth — unreadable = disconnected (pack home still checked) · readable but
  // undecodable exp / no last_refresh = null (never the store row's numbers) · pack home ids carry the full path
  test('liveCredentials: CODEX_HOME truth · unreadable = disconnected · undecodable = unknown · full-path pack ids', () => {
    const files: Record<string, string> = {
      '/h/garbled/auth.json': JSON.stringify({ tokens: { access_token: 'not-a-jwt', refresh_token: 'r' } }),
      '/a/codex-x/auth.json': JSON.stringify({ last_refresh: '2026-11-27T00:00:00.000Z', tokens: { access_token: `h.${Buffer.from('{"exp":1796176551}').toString('base64url')}.s`, refresh_token: 'r' } }),
    };
    const read = (p: string) => { const t = files[p]; if (t === undefined) throw new Error('ENOENT'); return t; };
    const rows = () => [
      { provider: 'openai-codex:team', connected: true, expiresAt: 1, lastRefresh: '2026-01-01T00:00:00.000Z', home: '/h/missing' },
      { provider: 'openai-codex:third', connected: true, expiresAt: 2, lastRefresh: '2026-01-02T00:00:00.000Z', home: '/h/garbled' },
      { provider: 'grok', connected: true, expiresAt: 3, lastRefresh: '2026-01-03T00:00:00.000Z', home: null },
    ];
    const packHomes = () => [{ account: 'team', home: '/h/missing' }, { account: 'team', home: '/a/codex-x' }, { account: 'team', home: '/b/codex-x' }];
    const got = liveCredentials({ rows, readAuth: read, packHomes, real: h => h, movedAway: () => null });
    expect(got.map(c => `${c.provider}|${c.connected}|${c.expiresAt}|${c.lastRefresh}|${c.refreshable ?? '-'}`)).toEqual([
      'openai-codex:team|false|null|null|false',
      'openai-codex:third|true|null|null|true',
      'grok|true|3|2026-01-03T00:00:00.000Z|-',
      'codex-home:team:/h/missing|false|null|null|false',
      'codex-home:team:/a/codex-x|true|1796176551000|2026-11-27T00:00:00.000Z|true',
      'codex-home:team:/b/codex-x|false|null|null|false',
    ]);
  });

  // MOVED-HOME-RETIRED (12-10 live): ~/.codex-team-owner moved to gcp1 12-03 (~/.codex-team-owner.moved-gcp1-1203) yet the
  // pack overlay still listed it → «disconnected» 6×. A moved home yields no row · an absent home without a marker still alarms.
  test('liveCredentials: a pack home moved away (<home>.moved-*) is retired, not disconnected · a plain absent home still is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moved-home-'));
    mkdirSync(join(dir, '.codex-team-owner.moved-gcp1-1203'));
    expect(movedAwayMarker(join(dir, '.codex-team-owner'))).toBe('.codex-team-owner.moved-gcp1-1203');
    expect(movedAwayMarker(join(dir, '.codex-gone'))).toBeNull();
    mkdirSync(join(dir, '.codex-new'));
    expect(movedAwayMarker(join(dir, '.codex-new'))).toBeNull();                    // present = never «moved»
    const packHomes = () => [{ account: 'team', home: join(dir, '.codex-team-owner') }, { account: 'team', home: join(dir, '.codex-gone') }];
    const got = liveCredentials({ rows: () => [], readAuth: () => { throw new Error('ENOENT'); }, packHomes, real: h => h });
    expect(got.map(c => `${c.provider}|${c.connected}`)).toEqual([`codex-home:team:${join(dir, '.codex-gone')}|false`]);
  });

  test('units: stale only when refresh stopped > 7d and access expired, or disconnected', () => {
    const rows = credentialEntries([
      { provider: 'a', connected: true, expiresAt: T0.getTime() + H, lastRefresh: new Date(T0.getTime() - 30 * 24 * H).toISOString() },
      { provider: 'b', connected: true, expiresAt: T0.getTime() - H, lastRefresh: new Date(T0.getTime() - 8 * 24 * H).toISOString() },
    ], T0.getTime());
    expect(rows.map(r => `${r.id}:${r.status}`)).toEqual(['oauth:a:ok', 'oauth:b:stale']);
    // GUARDIAN-SUBS 11-28: an unknown expiry (named codex account row) is `unknown`, never `stale`
    const named = credentialEntries([{ provider: 'openai-codex:team', connected: true, expiresAt: null, lastRefresh: new Date(T0.getTime() - 8 * 24 * H).toISOString() }], T0.getTime());
    expect(named.map(r => `${r.id}:${r.status}`)).toEqual(['oauth:openai-codex:team:unknown']);
    expect(JSON.stringify(rows)).not.toMatch(/accessToken|refreshToken/);
  });

  test('units (GUARDIAN-SUBS 11-28): a named codex account reads its CODEX_HOME auth.json (JWT exp · last_refresh) · unknown expiry is not a miss', () => {
    // exp 1795831200 = 2026-11-28T02:00:00Z (literal) · the token itself is never returned
    const auth = JSON.stringify({ last_refresh: '2026-11-18T10:00:00.000Z', tokens: { access_token: `hdr.${Buffer.from('{"exp":1795831200}').toString('base64url')}.sig` } });
    const meta = codexHomeMeta('/codex-third/', p => { expect(p).toBe('/codex-third/auth.json'); return auth; });
    expect(meta).toEqual({ connected: true, expiresAt: 1795831200000, lastRefresh: '2026-11-18T10:00:00.000Z', refreshable: false });
    expect(JSON.stringify(meta)).not.toContain('hdr.');
    expect(codexHomeMeta('/nope', () => { throw new Error('ENOENT'); })).toBeNull();
    expect(codexHomeMeta('/garbled', () => JSON.stringify({ tokens: { access_token: 'not-a-jwt' } }))).toEqual({ connected: true, expiresAt: null, lastRefresh: null, refreshable: false });
    const rows = credentialEntries([
      { provider: 'anthropic', connected: true, expiresAt: T0.getTime() - H, lastRefresh: new Date(T0.getTime() - 10 * 24 * H).toISOString() },
      { provider: 'openai-codex:third', connected: true, expiresAt: null, lastRefresh: new Date(T0.getTime() - 9 * 24 * H).toISOString() },
      { provider: 'openai-codex:team', connected: true, expiresAt: meta!.expiresAt, lastRefresh: meta!.lastRefresh },
    ], T0.getTime());
    expect(rows.map(r => `${r.id}:${r.status}`)).toEqual(['oauth:anthropic:stale', 'oauth:openai-codex:third:unknown', 'oauth:openai-codex:team:ok']);
    expect(judgeKeys(rows, [])).toEqual({ stale: ['oauth:anthropic'], value: '자격 3 · 만료/정지 oauth:anthropic · 만료 모름 oauth:openai-codex:third · 노출 0' });
    expect([...worldEvents(rows)]).toEqual(['credential-expiring']);
  });
});

describe('pulse hardening — policy defaults, ledger-outage queue, lease-vs-fuel contract (LAND-REPAIR-40385-2)', () => {
  test('policy defaults fall back cleanly when RES policy is absent, throws, or has invalid fields', () => {
    const defaults = guardianPolicyDefaults();
    expect(defaults).toEqual({ headroom: 1, scaleRatio: 2, scaleHeadroom: 0.6, orphanMinAgeH: 2, source: 'code' });
    expect(resolveGuardianPolicy(() => null)).toEqual(defaults);
    expect(resolveGuardianPolicy(() => { throw new Error('missing policy'); })).toEqual(defaults);
    expect(resolveGuardianPolicy(() => ({ scaleRatio: 3, headroom: 'invalid', orphanMinAgeH: -1 }))).toEqual({
      headroom: 1, scaleRatio: 3, scaleHeadroom: 0.6, orphanMinAgeH: 2, source: 'res-policy',
    });

    const h = harness();
    try {
      const r = runResidentPulse({
        ...h.deps(T0),
        policy: () => { throw new Error('policy read failed'); },
      });
      expect(r.level).toBe('live');
      expect(r.spawned.length).toBe(10);
    } finally {
      rmSync(h.root, { recursive: true, force: true });
    }
  });

  test('ledger-outage queue grants locally during primary outage, tolerates corrupt queue lines, and reconciles on recovery', () => {
    const h = harness();
    try {
      let down = true;
      let seq = 0;
      const primaryLines = new Map<string, SpawnLine>();
      const opened: string[] = [];
      const closed: string[] = [];
      const primary: SpawnLedger = {
        open(input) {
          if (down) throw new Error('primary ledger unavailable');
          const id = `p-${++seq}`;
          const line: SpawnLine = { ...input, id, generation: seq, heartbeatAt: input.at };
          primaryLines.set(id, line);
          opened.push(`${line.agent}:${line.why}`);
          return line;
        },
        close(line, outcome, at) {
          if (down) throw new Error('primary ledger unavailable');
          const cur = primaryLines.get(line.id);
          if (cur) primaryLines.set(line.id, { ...cur, closedAt: at, outcome });
          closed.push(line.id);
        },
        findGrant(grantId) {
          return [...primaryLines.values()].find(l => l.grantId === grantId);
        },
        getLine(id) {
          return primaryLines.get(id);
        },
        openLines() {
          if (down) throw new Error('primary ledger unavailable');
          return [...primaryLines.values()].filter(l => !l.closedAt);
        },
      };
      const q = fileQueue(h.root);
      const r1 = runResidentPulse({ ...h.deps(T0), primaryLedger: () => primary, queue: () => q });
      expect(r1.spawned.length).toBe(10);
      expect(opened).toEqual([]);
      expect(q.read().length).toBe(20);

      // Inject a torn queue line before recovery; reconciliation must skip it and replay all valid ops.
      appendFileSync(join(h.root, 'loop-agents', 'guardian', 'lease-queue.jsonl'), '{corrupt-line\n');
      down = false;
      const r2 = runResidentPulse({
        ...h.deps(new Date(T0.getTime() + 2 * 60 * 60_000)),
        primaryLedger: () => primary,
        queue: () => q,
      });
      expect(r2.level).toBe('live');
      expect(opened.length).toBe(20);
      expect(closed.length).toBe(20);
      expect(q.read()).toEqual([]);

      // Memory queue fallback sanity: empty primary open lines when recovered.
      const mq = memoryQueue();
      expect(mq.read()).toEqual([]);
    } finally {
      rmSync(h.root, { recursive: true, force: true });
    }
  });

  test('lease-versus-fuel contract holds scale-up when fuel is low unless a cut window or P0 urgency overrides', () => {
    expect(resolveCapacityConflict({ scaleWanted: true, fuelLow: true, cutWindow: false, p0Ready: 0 }).winner).toBe('budget');
    expect(resolveCapacityConflict({ scaleWanted: true, fuelLow: true, cutWindow: true, p0Ready: 0 }).winner).toBe('capacity');
    expect(resolveCapacityConflict({ scaleWanted: true, fuelLow: true, cutWindow: false, p0Ready: 1 }).winner).toBe('capacity');

    const runScenario = (opts: { cutWindow: boolean; p0: number }) => {
      const h = harness({ snap: { ts: T0.getTime(), accounts: [{ provider: 'codex', account: 'team', usedPercent: 95, status: 'ok' }] } });
      try {
        const posts: Array<{ key: string; to: string; body: string }> = [];
        const probes: HostProbe[] = [
          { host: 'local-a', reachable: true, load1: 2, ncpu: 16 },
          { host: 'local-b', reachable: true, load1: 2, ncpu: 16 },
        ];
        const base = h.deps(T0);
        const ports: GuardianPorts = {
          memory: h.memory,
          kill: () => ({ killed: [], skipped: [] }),
          writeRoute: () => {},
          post: (k, to, b) => { posts.push({ key: k, to, body: b }); return posts.length; },
          audit: () => {},
        };
        const view: GuardianView = {
          now: T0, probes, procs: new Map(), registry: new Map(),
          ready: { total: 20, p0: opts.p0 },
          hands: [{ seat: 'H1', host: null, state: 'idle', idleMs: 0 }],
        };
        runResidentPulse({
          ...base,
          probes: () => probes,
          cutWindow: () => opts.cutWindow,
          post: (k, to, b) => { posts.push({ key: k, to, body: b }); return posts.length; },
          heavy: () => ({ view, ports, close: () => {} }),
        });
        return {
          posts: posts.filter(p => p.key.startsWith('scale-up:')),
          heldCases: h.memory.cases().filter(c => c.kind === 'hand-propose' && c.subject === 'held'),
        };
      } finally {
        rmSync(h.root, { recursive: true, force: true });
      }
    };

    const held = runScenario({ cutWindow: false, p0: 0 });
    expect(held.posts).toEqual([]);
    expect(held.heldCases.length).toBe(1);

    const cutOverride = runScenario({ cutWindow: true, p0: 0 });
    expect(cutOverride.posts.length).toBe(1);
    expect(cutOverride.heldCases).toEqual([]);

    const p0Override = runScenario({ cutWindow: false, p0: 1 });
    expect(p0Override.posts.length).toBe(1);
    expect(p0Override.heldCases).toEqual([]);
  });
});

test('GUARDIAN-IDLE-WHILE-QUEUED: every pulse calls the idle organ and persists a breach verdict', () => {
  const h = harness(); let calls = 0;
  try {
    const deps = h.deps(T0);
    runResidentPulse({ ...deps, idleCapacity: () => { calls++; return { ok: false, kpis: { queued_while_room_min: 428, local_load_spread: null }, verdicts: { queued_while_room_min: false, local_load_spread: false }, actions: [] } as unknown as ReturnType<NonNullable<PulseDeps['idleCapacity']>>; } });
    const s = JSON.parse(readFileSync(join(h.root, 'loop-agents/guardian/state.json'), 'utf8'));
    expect(readPulseSnapshot(h.root)?.kpi.find(k => k.kpi === 'queued_while_room_min')).toMatchObject({ value: '428', ok: false });
    expect(calls).toBe(1); expect(s.ticks).toBe(1); expect(s.lastKpi).toBeGreaterThan(0);
    expect(s.kpiOk).toBe(false); expect(s.breachSince).toBe(T0.toISOString());
  } finally { rmSync(h.root, { recursive: true, force: true }); }
});
