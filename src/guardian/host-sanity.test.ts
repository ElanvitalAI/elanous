import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents } from '../kit/incident/index.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { repairSanity } from './heal-sanity.js';
import { hostLedgerSanity, sanityTick, type Finding, type Sources } from './host-sanity.js';
import { stepBudget } from '../loops/step-budget.js';
import { loadReadinessPolicy } from '../kit/host-readiness/index.js';

// HEAL-SANITY-BOUNDED (12-23): the node passed 420 s on every run of a morning, and a killed node leaves no report at all.
test('a host that never answers is unknown, the others keep their result, and the report is written inside the budget', async () => {
  const root = mkdtempSync(join(tmpdir(), 'host-sanity-'));
  try {
    const ledger = resourceLedgerPath(root), now = new Date();
    recordWorldEvents(['gone-quiet', 'worker-a', 'worker-b'].map(host => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
      actor: { id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
        meta: { registryState: 'active', registryHealth: 'ready', tags: ['billing:owned'] } } })), ledger);
    const started = performance.now(), short = 1500, budgetMs = short, patience = short * 10;
    const census = () => new Promise<never>(() => {}); // the cloud never answers either
    const r = await sanityTick({ root, ledger, now, apply: true, scheduled: true, budgetMs, io: { stateRoot: root, policy: loadIncidentPolicy().policy! },
      panes: () => [], federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
      repair: { census, seats: join(root, 'seats.json'), close: async () => false },
      body: async host => host === 'gone-quiet' ? new Promise<never>(() => {}) : { at: +now, pins: {}, idleCpuShare: 0, effectiveFreeCores: 4 } });
    expect(performance.now() - started).toBeLessThan(patience);
    const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
    expect(Object.keys(saved.bodies).sort()).toEqual(['worker-a', 'worker-b']);
    expect(saved.unknown.join('\n')).toContain('gone-quiet: Error: gone-quiet(over budget)');
    expect(r.errors.join('\n')).toContain('cloud-census(over budget)');
    // repairs that did not fit are named, and the next run takes them
    expect(readFileSync(join(root, 'host-registry/heal.jsonl'), 'utf8')).toContain('"action":"deferred"');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const minute = 60_000; // 출처: #52042 one minute in ms
const never = () => new Promise<never>(() => {});
const actor = (host: string, meta: Record<string, unknown>) => ({ event: 'world-actor' as const, at: new Date().toISOString(), by: 'SIM',
  actor: { id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const, meta } });
async function world(body: (root: string, ledger: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'host-sanity-'));
  try { await body(root, resourceLedgerPath(root)); } finally { rmSync(root, { recursive: true, force: true }); }
}
const quiet = (root: string) => ({ panes: () => [], federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }) });

test('as many silent hosts as lanes do not take the turn of the others', () => world(async (root, ledger) => {
  const lanes = loadReadinessPolicy().sweep.concurrency, silent = Array.from({ length: lanes }, (_, i) => 'a-silent-' + i);
  recordWorldEvents([...silent, 'z-well'].map(h => actor(h, { registryState: 'active', registryHealth: 'ready', tags: ['billing:owned'] })), ledger);
  const short = 600, budgetMs = short;
  await sanityTick({ root, ledger, apply: true, scheduled: true, budgetMs, io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, ...quiet(root),
    body: async h => h === 'z-well' ? { at: Date.now(), pins: {}, idleCpuShare: 0, effectiveFreeCores: 4 } : never() });
  const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
  expect(Object.keys(saved.bodies)).toEqual(['z-well']);
  expect(saved.unknown.filter((u: string) => u.includes('over budget'))).toHaveLength(lanes);
}));

test('a run that finds the lock held ends inside its budget and leaves the lock and the report to its holder', () => world(async (root, ledger) => {
  recordWorldEvents([actor('worker-a', { registryState: 'active', registryHealth: 'ready', tags: [] })], ledger);
  const dir = join(root, 'host-registry'), lock = join(dir, 'sanity.json.lock');
  mkdirSync(dir, { recursive: true });
  writeFileSync(lock, process.ppid + ':another-run\n');
  const short = 400, budgetMs = short;
  const r = await sanityTick({ root, ledger, apply: true, budgetMs, ...quiet(root) });
  expect(r).toMatchObject({ skipped: true });
  expect(r.unknown[0]).toContain('sanity-lock(over budget)');
  expect(readFileSync(lock, 'utf8')).toContain('another-run');
}));

test('a run that never gets the lock leaves its line, and an incident once no report came for long; the next full run closes it', () => world(async (root, ledger) => {
  recordWorldEvents([actor('worker-a', { registryState: 'active', registryHealth: 'ready', tags: [] })], ledger);
  const dir = join(root, 'host-registry'), file = join(dir, 'sanity.json'), io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
  const short = 400, budgetMs = short, now = new Date();
  const run = () => sanityTick({ root, ledger, now, io, apply: true, budgetMs, ...quiet(root) });
  const blocked = () => readIncidents(io).filter(i => i.key === 'heal:sanity-blocked').map(i => i.state);
  const line = () => readFileSync(join(dir, 'heal.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(l => l.kind === 'sanity-lock');
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ at: now.toISOString() }));
  writeFileSync(file + '.lock', process.ppid + ':another-run\n');
  await run();
  expect(line()).toMatchObject([{ action: 'skipped', detail: process.ppid + ':another-run' }]);
  expect(blocked()).toEqual([]); // the holder reported a moment ago
  writeFileSync(file, JSON.stringify({ at: '2026-12-01T00:00:00.000Z' }));
  await run();
  expect(blocked()).toHaveLength(1);
  expect(blocked()).not.toContain('resolved');
  rmSync(file + '.lock');
  await run();
  expect(blocked()).toEqual(['resolved']);
}));

test('the real tick changes no state on an old readiness row, and does on the same row when it is fresh', () => world(async (root, ledger) => {
  const io = { stateRoot: root, policy: loadIncidentPolicy().policy! }, now = new Date();
  const health = () => foldWorld(readResourceLedger(ledger), now).actors.find(a => a.id === 'host:worker-a')!.meta.registryHealth;
  const gaps = () => readIncidents(io).filter(i => i.key === 'host-sanity:readiness-gap').length;
  const tick = async (at: string) => {
    recordWorldEvents([actor('worker-a', { registryState: 'active', registryHealth: 'ready', tags: ['billing:owned'], readiness: { at, verdict: 'not-ready', passed: [], failed: ['ssh'] } })], ledger);
    return sanityTick({ root, ledger, now, io, apply: true, ...quiet(root) });
  };
  const old = await tick('2026-12-01T00:00:00.000Z');
  expect(old.unknown.join()).toContain('readiness worker-a: Stale report');
  expect([health(), gaps()]).toEqual(['ready', 0]);
  await tick(now.toISOString());
  expect([health(), gaps()]).toEqual(['degraded', 1]);
}));

test('a server this step closed is opened again by a ready check measured after the closing; one somebody else closed is not', () => world(async (root, ledger) => {
  const io = { stateRoot: root, policy: loadIncidentPolicy().policy! }, t0 = Date.now() - 600_000, iso = (min: number) => new Date(t0 + min * 60_000).toISOString();
  const meta = (host: string) => foldWorld(readResourceLedger(ledger), new Date()).actors.find(a => a.id === 'host:' + host)!.meta;
  const row = (min: number, verdict: string) => ({ at: iso(min), verdict, passed: [], failed: verdict === 'ready' ? [] : ['disk'] });
  const put = (host: string, min: number, m: Record<string, unknown>) => recordWorldEvents([{ ...actor(host, m), at: iso(min) }], ledger);
  const tick = (min: number) => sanityTick({ root, ledger, now: new Date(t0 + min * 60_000), io, apply: true, ...quiet(root) });
  const base = { registryState: 'active', tags: ['billing:owned'] };
  put('ours', 0, { ...base, registryHealth: 'ready', readiness: row(0, 'not-ready') });
  put('theirs', 0, { ...base, registryHealth: 'degraded', registryReason: 'DIRECTOR: no new work', readiness: row(0, 'ready') });
  await tick(1);
  expect([meta('ours').registryHealth, meta('ours').registryReason]).toEqual(['degraded', 'readiness-gap disk']);
  put('ours', 2, { readiness: row(0.5, 'ready') }); // measured before the closing: no evidence
  await tick(3);
  expect(meta('ours').registryHealth).toBe('degraded');
  put('ours', 4, { readiness: row(4, 'ready') });
  const reopenedTick = await tick(5);
  if (!('reopened' in reopenedTick)) throw new Error(`expected reopened in sanityTick result, got ${JSON.stringify(reopenedTick)}`);
  expect(reopenedTick.reopened).toEqual(['ours']);
  expect([meta('ours').registryHealth, meta('theirs').registryHealth]).toEqual(['ready', 'degraded']);
}));

test('a readiness row past the age limit is unknown: it opens no gap and degrades nobody', () => {
  const row = { at: '2026-12-23T00:00:00.000Z', verdict: 'not-ready', failed: ['ssh'], passed: [] };
  const s = { policy: { roles: {}, disk_passes: 3 }, disks: new Map(),
    registry: [{ host: 'worker-a', state: 'active', roles: [], tags: [], readiness: row }] } as unknown as Sources;
  expect(hostLedgerSanity(s)).toMatchObject([{ kind: 'readiness-gap', host: 'worker-a', action: 'degrade' }]);
  expect(hostLedgerSanity({ ...s, stale: new Set(['worker-a']) })).toEqual([]);
});

test('a mirror copy allowed longer than the run starts, is cut at the run, and does not hold the other repairs', () => world(async root => {
  mkdirSync(join(root, 'host-registry'), { recursive: true });
  const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
  const at = new Date(), asked: number[] = [], errors: string[] = [], short = 300, total = short;
  const longer = 10 * total, day = 1440;
  const s = { policy: { mirror_seed_timeout_ms: longer, max_age_min: day }, disks: new Map(),
    registry: [{ host: 'gate-a', state: 'active', health: 'healthy', roles: [], tags: [], readiness: { at: at.toISOString(), verdict: 'ready', failed: [], passed: [] } }] } as unknown as Sources;
  const findings: Finding[] = [{ kind: 'readiness-gap', host: 'gate-a', detail: 'gate_mirror' }, { kind: 'disk-gc-stuck', host: 'gate-a', detail: '3 > 2 MiB' }];
  await repairSanity(s, findings, root, resourceLedgerPath(root), at, { io, busy: () => false,
    mirror: (async (_h: string, o: { timeoutMs: number }) => { asked.push(o.timeoutMs); return never(); }) as never }, errors, stepBudget(total), total);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toBeLessThanOrEqual(total);
  const rows = readFileSync(join(root, 'host-registry/heal.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  expect(rows.map(r => [r.kind, r.action])).toEqual([['disk-gc-stuck', 'incident'], ['readiness-gap', 'failed']]);
  expect(errors.join()).toContain('over budget');
  // a copy starts from nothing each run: one the run is too short for has an owner from its first cut, and closes when a copy arrives
  const cut = () => readIncidents(io).filter(i => i.key === 'heal:mirror-cut:gate-a').map(i => i.state === 'resolved');
  expect(cut()).toEqual([false]);
  await repairSanity(s, findings, root, resourceLedgerPath(root), at, { io, busy: () => false, mirror: (async () => 'mirror-seeded') as never }, errors, stepBudget(total), total);
  expect(cut()).toEqual([true]);
}));

test('a prescription ledger held by somebody else is named, the run is done, and the second time in a row opens one repair goal', () => world(async (root, ledger) => {
  const row = actor('dual', { registryState: 'active', registryHealth: 'ready', tags: ['billing:owned'] });
  recordWorldEvents([{ ...row, at: new Date(Date.now() - minute).toISOString(), actor: { ...row.actor, id: 'vm:dual', kind: 'vm' as const } }, row], ledger);
  const rx = join(root, 'elan/guardian/rx.jsonl'), budgetMs = minute, goals: string[] = [];
  const run = async () => { const r = await sanityTick({ root, ledger, apply: true, budgetMs, io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, ...quiet(root),
    goal: item => { goals.push(item); return 'CELL-' + goals.length; } }); return [r.outcome, r.errors.some(e => e.includes('rx.jsonl.lock'))]; };
  mkdirSync(join(root, 'elan/guardian'), { recursive: true });
  writeFileSync(rx + '.lock', process.ppid + '\n');
  expect([await run(), [...goals]]).toEqual([['ok', true], []]);
  expect(await run()).toEqual(['ok', true]);
  const opened = [...goals];
  expect(opened).toEqual(['registered-not-declared']);
  rmSync(rx + '.lock');
  expect([await run(), goals]).toEqual([['ok', false], opened]);
  expect(JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8')).failedItems).toEqual({});
  expect(readFileSync(rx, 'utf8')).toContain('host-sanity:registered-not-declared:dual');
}), minute); // 출처: #52042 two runs that each wait out one ledger lock

test('one server that cannot be retired is named, the others are worked, the run is done, and only a second time opens its repair goal', () => world(async (root, ledger) => {
  const now = new Date(), goals: string[] = [], retired: string[] = [], names = ['spot-bad', 'spot-good'];
  recordWorldEvents(names.map(h => ({ ...actor(h, { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] }), at: new Date(+now - minute).toISOString() })), ledger);
  recordWorldEvents([actor('worker', { registryState: 'active', registryHealth: 'ready', tags: ['billing:owned'], readiness: { at: now.toISOString(), verdict: 'not-ready', passed: [], failed: ['disk'] } })], ledger);
  mkdirSync(join(root, 'host-registry/reconcile'), { recursive: true });
  const seen = names.map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
  writeFileSync(join(root, 'host-registry/reconcile/last.json'), JSON.stringify({ at: now.toISOString(), measured: ['gcp'], unavailable: [], matches: seen,
    drift: seen.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
  const run = () => sanityTick({ root, ledger, now, apply: true, io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, ...quiet(root), goal: item => { goals.push(item); return 'CELL-1'; },
    retire: async h => { if (h === 'spot-bad') throw Error('Spot fleet identity mismatch'); retired.push(h); } });
  const first = await run();
  expect([first.outcome, first.errors, retired, goals]).toEqual(['ok', ['spot-bad: Error: Spot fleet identity mismatch'], ['spot-good'], []]);
  expect(foldWorld(readResourceLedger(ledger), now).actors.find(a => a.id === 'host:worker')!.meta.registryHealth).toBe('degraded');
  expect((await run()).outcome).toBe('ok');
  await run();
  expect([goals, retired]).toEqual([['spot-bad'], ['spot-good']]);
  expect(JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8')).failedItems).toEqual({ 'spot-bad': { why: 'Error: Spot fleet identity mismatch', runs: 3, cell: 'CELL-1' } });
}));

test('a ready fleet refusal holds only that host for five minutes, preserves the error, then retries automatically', () => world(async (root, ledger) => {
  const start = new Date(), names = ['spot-gcp-12270059-61de5490', 'spot-good'], calls: string[] = [];
  recordWorldEvents(names.map(host => ({ ...actor(host, { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] }), at: start.toISOString() })), ledger);
  const matches = names.map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
  mkdirSync(join(root, 'host-registry/reconcile'), { recursive: true });
  writeFileSync(join(root, 'host-registry/reconcile/last.json'), JSON.stringify({ at: start.toISOString(), measured: ['gcp'], unavailable: [], matches,
    drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
  let ready = true;
  const run = (elapsed: number) => sanityTick({ root, ledger, now: new Date(+start + elapsed), apply: true, budgetMs: 2000,
    io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, ...quiet(root),
    retire: async host => { calls.push(host); if (host === names[0] && ready) throw Error('unknown: the fleet list still uses it (ready)'); } });
  const failure = 'spot-gcp-12270059-61de5490: Error: unknown: the fleet list still uses it (ready)';
  expect((await run(0)).errors).toEqual([failure]);
  expect(calls).toEqual(['spot-gcp-12270059-61de5490', 'spot-good']);
  expect((await run(299999)).errors).toEqual([failure]);
  expect(calls).toEqual(['spot-gcp-12270059-61de5490', 'spot-good']);
  ready = false;
  expect((await run(300000)).errors).toEqual([]);
  expect(calls).toEqual(['spot-gcp-12270059-61de5490', 'spot-good', 'spot-gcp-12270059-61de5490']);
  expect(JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8')).pending).toEqual([]);
}));

// HEAL-NEVER-CLOSES-A-PERSONS-TAB (12-25): 235 closes of the CEO's own Claude tab were asked for, and only refused at the els door.
test('a tab a person or a Claude session lives in is never a duplicate of the seat whose folder it opened', async () => {
  await world(async (root, ledger) => {
    const pane = (address: string, extra: Record<string, unknown>) => ({ host: 'hq', reach: 'local', state: 'working', cwd: '/seats/OP', address, ...extra });
    const organ = pane('hq:w/t1/organ', { kind: 'eln', command: ['bun', 'bin/elanous.mjs', 'loop', 'view', 'op-organ'], viewerCount: 0 });
    const claude = pane('hq:w/t2/claude', { kind: 'claude', command: ['/bin/zsh'], viewerCount: 0 });
    const watched = pane('hq:w/t3/watched', { kind: 'eln', command: ['eln'], viewerCount: 1 });
    const typed = pane('hq:w/t4/typed', { kind: 'eln', command: ['eln'], viewerCount: 0, personKeyAt: 1 });
    const body = pane('hq:w/t5/body', { kind: 'eln', command: ['eln', '--name', 'op'], viewerCount: 0 });
    const twin = pane('hq:w/t6/twin', { kind: 'eln', command: ['eln', '--name', 'op'], viewerCount: 0 });
    const asked: string[] = [];
    const found = async (panes: ReturnType<typeof pane>[]) => (await sanityTick({ root, ledger, apply: true,
      io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => panes,
      federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
      repair: { census: async () => { throw Error('no cloud'); }, seats: join(root, 'seats.json'), close: async (_host: string, guard: { target: string }) => { asked.push(guard.target); return true; } } as never,
    })).findings.filter(f => f.kind === 'seat-ambiguous').map(f => f.detail);
    for (const person of [claude, watched, typed]) expect(await found([organ, body, person])).toEqual([]);
    expect(asked).toEqual([]);
    expect(await found([body, twin, claude])).toEqual(['hq/OP hq:w/t5/body hq:w/t6/twin']); // two real bodies are still named
  });
});

test('the pane list the sanity step reads says who lives in each pane', async () => {
  await world(async (root, ledger) => {
    const bin = join(root, 'bin'); mkdirSync(bin);
    const row = (pane: string, extra: object) => ({ host: 'hq', reach: 'local', state: 'working', cwd: '/seats/OP', address: 'hq:w/t/' + pane, ...extra });
    const listing = { panes: [row('body', { kind: 'eln', viewerCount: 0 }), row('claude', { kind: 'claude', viewerCount: 1 }), row('silent', {})] };
    writeFileSync(join(bin, 'els'), `#!/bin/sh\n[ "$1" = ls ] && [ "$2" = --json ] && echo '${JSON.stringify(listing)}'\n`, { mode: 0o755 });
    const path = process.env.PATH; process.env.PATH = bin + ':' + path;
    try {
      const r = await sanityTick({ root, ledger, federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }) });
      expect(r.unknown.filter(x => x.startsWith('panes'))).toEqual([]);
      expect(r.findings.filter(f => f.kind === 'seat-ambiguous')).toEqual([]);
    } finally { process.env.PATH = path; }
  });
});
