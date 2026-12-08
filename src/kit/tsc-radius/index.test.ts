// TSC-RADIUS — plan · diagnostics · slot admission on fake ports. Expectations are independent literals.
import { expect, test } from 'bun:test';
import {
  acquireSlot, admitSlot, baseCacheKey, compilerCrashed, liveEntries, pickCompiler, newDiagnostics, normalizeDiagnostics, parseTscRadiusPolicy, planRadius, programKey,
  radiusTsconfig, readBaseCache, writeBaseCacheOk, type RadiusInput, type SlotEntry, type SlotPorts,
} from './index.js';
import { loadTscRadiusPolicy } from './live.js';

const YAML = `
schema: 1
radius:
  inert: ['\\.md$', '\\.ya?ml$', '^docs/']
  full_triggers: ['(^|/)package\\.json$', '\\.d\\.ts$']
  land_config: tsconfig.json
  land_root_prefixes: ['src/', 'scripts/']
  hub_max_roots: 5
  hub_max_root_fraction: 0.5
base_cache: { dir: /tmp/x, lock_wait_sec: 60, keep_hours: 24 }
slots:
  dir: /tmp/y
  mem_reserve_gb: 16
  mem_reserve_frac: 0.25
  optional_wait_sec: 30
  lock_stale_sec: 30
  poll_sec: 5
  wait_sec: 20
  gb: { gate-full: 27, land-full: 9, pwa-env: 14, affected: 6, isolation: 3 }
  gb_tsgo: { gate-full: 16, land-full: 14, pwa-env: 8, affected: 5, isolation: 3 }
  lease_sec: { gate-full: 1800, land-full: 1800, pwa-env: 1800, affected: 1200, isolation: 1200 }
compiler: { tsgo_package: '@typescript/native-preview', tsgo_version: 7.0.0-dev.20260707.2 }
dts: { dir: /tmp/d, lock_wait_sec: 60, keep: 6, keep_hours: 24, max_reuse_commits: 40, max_reuse_changed: 300 }
`;
const policy = parseTscRadiusPolicy(YAML);

function input(changed: string[], over: Partial<RadiusInput> = {}): RadiusInput {
  return {
    changed, listedSources: 100,
    affectedRoots: (ts) => ({ roots: new Set([...ts, 'src/importer-a.ts', 'test/only-test.ts']) }),
    promotions: () => [], ambientChanged: () => [], ...over,
  };
}

test('the shipped policy parses', () => {
  const live = loadTscRadiusPolicy();
  expect(live.slots.gb['gate-full']).toBe(27);
  expect(live.radius.landConfig).toBe('tsconfig.json');
});

test('docs / YAML only → skip (no tsc at all)', () => {
  expect(planRadius(input(['docs/a.md', 'graphs/policies/x.yaml']), policy.radius)).toEqual({ mode: 'skip', reason: 'no-typecheck-relevant-file', changed: 2 });
  expect(planRadius(input([]), policy.radius)).toEqual({ mode: 'skip', reason: 'empty-diff', changed: 0 });
});

test('a .ts outside the land program (apps/pwa) → skip for the land program', () => {
  expect(planRadius(input(['apps/pwa/app/page.ts']), policy.radius)).toEqual({ mode: 'skip', reason: 'no-file-in-land-program', changed: 1 });
});

test('one kit file → affected roots = changed ⊕ importers (test/ roots dropped: not in the land program)', () => {
  expect(planRadius(input(['src/kit/x.ts', 'docs/x.md']), policy.radius)).toEqual({
    mode: 'affected', reason: 'changed 1 + importers/ambient 1', changed: 2, roots: ['src/importer-a.ts', 'src/kit/x.ts'],
  });
});

test('full triggers: lockfile · .d.ts · program json · ambient · export shape · roots failure · hub', () => {
  expect(planRadius(input(['package.json']), policy.radius)).toEqual({ mode: 'full', reason: 'full-trigger:package.json', changed: 1 });
  expect(planRadius(input(['src/types/x.d.ts']), policy.radius).reason).toBe('full-trigger:src/types/x.d.ts');
  expect(planRadius(input(['src/data/table.json']), policy.radius).reason).toBe('untracked-edge:src/data/table.json');
  expect(planRadius(input(['src/g.ts'], { ambientChanged: () => ['src/g.ts'] }), policy.radius).reason).toBe('ambient-change:src/g.ts');
  expect(planRadius(input(['src/g.ts'], { promotions: () => ['removed foo'] }), policy.radius).reason).toBe('export-shape:removed foo');
  expect(planRadius(input(['src/g.ts'], { affectedRoots: () => ({ failure: 'unreadable' }) }), policy.radius).reason).toBe('roots-failed:unreadable');
  const hub = planRadius(input(['src/debug/log.ts'], { affectedRoots: () => ({ roots: new Set(['src/debug/log.ts', 'src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts']) }) }), policy.radius);
  expect(hub).toEqual({ mode: 'full', reason: 'hub:roots 6 > 5', changed: 1, roots: 6 });
  const fraction = planRadius(input(['src/a.ts'], { listedSources: 3 }), policy.radius);
  expect(fraction).toEqual({ mode: 'full', reason: 'hub:roots 2/3 > 0.5', changed: 1, roots: 2 });
});

test('radius tsconfig + program key + base cache key', () => {
  const plan = { mode: 'affected' as const, reason: 'r', changed: 1, roots: ['src/a.ts', 'src/b.ts'] };
  expect(JSON.parse(radiusTsconfig(plan, policy.radius))).toEqual({ extends: './tsconfig.json', include: ['src/**/*.d.ts', 'scripts/**/*.d.ts'], files: ['src/a.ts', 'src/b.ts'] });
  expect(programKey({ mode: 'full', reason: 'x', changed: 1 })).toBe('full');
  expect(programKey(plan)).toMatch(/^roots-[0-9a-f]{12}$/);
  expect(programKey(plan)).toBe(programKey({ ...plan, reason: 'other' }));
  expect(baseCacheKey('a'.repeat(40), { mode: 'full', reason: 'x', changed: 1 })).toBe(`${'a'.repeat(40)}-full`);
  expect(() => baseCacheKey('main', plan)).toThrow();
});

test('diagnostics: line·column drift is not new · a second copy is new', () => {
  const base = normalizeDiagnostics('src/a.ts(1,2): error TS2322: Type x.\n  detail one\nsrc/b.ts(3,4): error TS7006: any.\n');
  expect(base).toEqual(['src/a.ts: error TS2322: Type x. | detail one', 'src/b.ts: error TS7006: any.']);
  const head = normalizeDiagnostics('src/a.ts(9,9): error TS2322: Type x.\n  detail one\nsrc/b.ts(3,4): error TS7006: any.\nsrc/b.ts(8,1): error TS7006: any.\n');
  expect(newDiagnostics(head, base)).toEqual(['src/b.ts: error TS7006: any.']);
});

test('base cache: sha256 mismatch (corrupt / half-written) → null → recompute', () => {
  const body = 'src/a.ts: error TS1: x.';
  expect(readBaseCache(body, writeBaseCacheOk(body, 2))).toEqual(['src/a.ts: error TS1: x.']);
  expect(readBaseCache('', writeBaseCacheOk('', 0))).toEqual([]);
  expect(readBaseCache(`${body}\ntruncat`, writeBaseCacheOk(body, 2))).toBeNull();
  expect(readBaseCache(body, null)).toBeNull();
  expect(readBaseCache(body, 'rc=2\n')).toBeNull();
});

const entry = (pid: number, kind: SlotEntry['kind'], gb: number, startedAt: number): SlotEntry => ({ id: `${pid}`, pid, kind, gb, startedAt, owner: 't' });

test('admission: ledger GB and MemAvailable both bound it', () => {
  // 64 GB host → 48 GB for typecheck. gate-full 27 + land-full 9 + 9 = 45 ≤ 48; a third land-full = 54 > 48.
  const two = [entry(1, 'gate-full', 27, 0), entry(2, 'land-full', 9, 0)];
  expect(admitSlot('land-full', two, { totalGb: 64, availableGb: 40 }, policy.slots).ok).toBe(true);
  expect(admitSlot('land-full', [...two, entry(3, 'land-full', 9, 0)], { totalGb: 64, availableGb: 40 }, policy.slots)).toEqual({
    ok: false, why: 'ledger full: 3 running ≈ 45 GB + land-full 9 GB > 48 GB', capGb: 48, usedGb: 45,
  });
  // A tsc outside the ledger ate the memory: MemAvailable 20 − 16 < 6.
  expect(admitSlot('affected', [], { totalGb: 64, availableGb: 20 }, policy.slots)).toEqual({
    ok: false, why: 'mem available 20 GB − 16 reserve < affected 6 GB', capGb: 48, usedGb: 0,
  });
});

test('live holders retain slots beyond lease; dead holders are pruned', () => {
  const now = 2_000_000;
  const entries = [entry(10, 'land-full', 9, now - 10_000), entry(11, 'land-full', 9, now - 10_000), entry(12, 'affected', 6, now - 1_300_000)];
  expect(liveEntries(entries, now, (pid) => pid !== 11, policy.slots, () => undefined).map((e) => e.pid)).toEqual([10, 12]);
});

test('expired but live slot still prevents admission until holder exits', () => {
  const logs: string[] = [];
  const state = { entries: [entry(1, 'gate-full', 40, 0)], locked: false, now: 2_000_000, mem: { totalGb: 64, availableGb: 50 } };
  const ports = fakePorts(state, logs);
  ports.identity = () => undefined; // Production identity-aware port conservatively retains unknown holders.
  expect(acquireSlot('land-full', { pid: 99, owner: 'test' }, ports, policy.slots, 0).ok).toBe(false);
  expect(state.entries.map(e => e.pid)).toEqual([1]);
  ports.alive = () => false;
  expect(acquireSlot('land-full', { pid: 99, owner: 'test' }, ports, policy.slots, 0).ok).toBe(true);
  expect(state.entries.map(e => e.pid)).toEqual([99]);
});

function fakePorts(state: { entries: SlotEntry[]; locked: boolean; now: number; mem: { totalGb: number; availableGb: number } }, logs: string[]): SlotPorts {
  return {
    now: () => state.now, alive: () => true, memory: () => state.mem,
    lock: () => (state.locked ? false : (state.locked = true)), unlock: () => { state.locked = false; },
    read: () => [...state.entries], write: (e) => { state.entries = [...e]; },
    sleep: (ms) => { state.now += ms; }, log: (l) => logs.push(l),
  };
}

test('acquire waits in the queue, gives up after wait_sec with no-free-slot', () => {
  const logs: string[] = [];
  const state = { entries: [entry(1, 'gate-full', 27, 0), entry(2, 'land-full', 9, 0), entry(3, 'land-full', 9, 0)], locked: false, now: 0, mem: { totalGb: 64, availableGb: 30 } };
  const r = acquireSlot('land-full', { pid: 99, owner: 'land:abc' }, fakePorts(state, logs), policy.slots);
  expect(r).toEqual({ ok: false, why: 'no-free-slot: ledger full: 3 running ≈ 45 GB + land-full 9 GB > 48 GB', waitedMs: 20_000 });
  expect(logs).toEqual([
    'TSC_SLOT waiting kind=land-full owner=land:abc why="ledger full: 3 running ≈ 45 GB + land-full 9 GB > 48 GB"',
    'TSC_SLOT refused kind=land-full owner=land:abc reason=no-free-slot why="ledger full: 3 running ≈ 45 GB + land-full 9 GB > 48 GB" waited=20s',
  ]);
});
