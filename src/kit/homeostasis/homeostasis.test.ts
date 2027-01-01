// CORE-ELAN-DUTY-SLA-RECOVERY — the pure half of the kit with literal expectations (judge · ladder · fold · lease · playbook parse)
// and the repo contract: the three adopters parse, their playbooks parse and serve their duty, their recipes are in knowhow.md.
import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bandHigh, foldPlan, judgeDuty, ladderStep, pickHeal, type LadderState } from './judge.js';
import { acquireLease, leaseHolder, releaseLease, renewLease } from './lease.js';
import { loadAgentHomeostasis, parseHomeostasis, parseKitPolicy, readKitPolicyRaw } from './spec.js';
import { parsePlaybook, runPlaybook } from './playbook.js';
import { gateRow } from './gate.js';
import { judgePulse, pickProbeHost } from './probe.js';
import { kitPorts } from './live.js';
import { readFact, readQueue } from './ledger.js';
import { readResourceLedger, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';

const REPO = resolve(import.meta.dir, '../../..');
const MIN = 60_000; // 출처: 내부 문서 `HOMEOSTASIS-KIT`
const T = Date.parse('2026-12-05T00:00:00.000Z');

test('judgeDuty: ok · late · slow (progress) · unmeasured (missing / skew)', () => {
  const d = { id: 'disk', maxLagMin: 30, progressWindowMin: 10 }; // 출처: 내부 문서 `HOMEOSTASIS-KIT`
  expect(judgeDuty(d, { atMs: T - 20 * MIN, why: 'ok' }, null, T).state).toBe('ok');
  expect(judgeDuty(d, { atMs: T - 40 * MIN, why: 'ok' }, null, T)).toEqual({ id: 'disk', state: 'late', lagMin: 40, maxLagMin: 30, why: 'lag 40m > 30m' }); // 출처: 내부 문서 `HOMEOSTASIS-KIT`
  expect(judgeDuty(d, { atMs: T - 40 * MIN, why: 'ok' }, { atMs: T - 5 * MIN, why: 'ok' }, T).state).toBe('slow');
  expect(judgeDuty(d, { atMs: null, why: 'skew' }, null, T)).toEqual({ id: 'disk', state: 'unmeasured', lagMin: null, maxLagMin: 30, why: 'fact skew' }); // 출처: 내부 문서 `HOMEOSTASIS-KIT`
});

test('bandHigh: base until min_samples · then max(base, mean + k·sd) — never below the set-point', () => {
  expect(bandHigh({ base: 20, k: 3, minSamples: 3 }, [1, 2])).toEqual({ high: 20, adaptive: false }); // 출처: 내부 문서 `HOMEOSTASIS-KIT`
  expect(bandHigh({ base: 20, k: 3, minSamples: 3 }, [30, 30, 30])).toEqual({ high: 30, adaptive: true }); // 출처: 내부 문서 `HOMEOSTASIS-KIT`
  expect(bandHigh({ base: 20, k: 3, minSamples: 3 }, [1, 1, 1])).toEqual({ high: 20, adaptive: true }); // 출처: 내부 문서 `HOMEOSTASIS-KIT`
});

test('pickHeal: cancel-turn first · re-tick · request-restart once after_failed re-ticks · never past max_restarts', () => {
  const spec = loadAgentHomeostasis('guardian').spec!;
  const v = (ids: string[]) => ids.map(id => ({ id, value: 99, high: 1, adaptive: false, state: 'high' as const }));
  expect(pickHeal(spec, v(['turn_running_min', 'tick_lag_min']), { last: {}, reticks: 0, restarts: 0 }, T)).toBe('cancel-turn');
  expect(pickHeal(spec, v(['tick_lag_min']), { last: {}, reticks: 0, restarts: 0 }, T)).toBe('re-tick');
  expect(pickHeal(spec, v(['tick_lag_min']), { last: {}, reticks: 2, restarts: 0 }, T)).toBe('request-restart');
  expect(pickHeal(spec, v(['tick_lag_min']), { last: {}, reticks: 2, restarts: 2 }, T)).toBe('re-tick');
  expect(pickHeal(spec, v(['inbox_depth']), { last: {}, reticks: 0, restarts: 0 }, T)).toBe('fold-backlog');
});

test('foldPlan: above cap keeps newest N and every protected row', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ id: 10 - i, protected: i === 7 }));
  expect(foldPlan(rows, { cap: 5, keepNewest: 2, maxPerRun: 100 })).toEqual({ fold: [8, 7, 6, 5, 4, 2, 1], protectedKept: 1, kept: 3 }); // 출처: 내부 문서 `HOMEOSTASIS-KIT`
  expect(foldPlan(rows, { cap: 50, keepNewest: 2, maxPerRun: 100 }).fold).toEqual([]); // 출처: 내부 문서 `HOMEOSTASIS-KIT`
});

test('ladderStep: self-heal → (budget) deputy → hysteresis handback · unmeasured never climbs', () => {
  const L = { selfHealBudgetMin: 15, deputyBudgetMin: 45, humanRepeatMin: 240, handbackHealthySamples: 3, handbackMinIntervalMin: 60, leaseMin: 20 };
  const late = { id: 'd', state: 'late' as const, lagMin: 40, maxLagMin: 30, why: '' }; // 출처: 내부 문서 `HOMEOSTASIS-KIT`
  const at = (m: number) => new Date(T + m * MIN);
  let s: LadderState | null = null; const acts: string[] = [];
  const step = (m: number, recovered: boolean, duty = late) => { const r = ladderStep(s, { duty, recovered, canDeputy: true, restartsExhausted: false }, L, at(m)); s = r.next; acts.push(r.actions.join('+')); };
  step(0, false); step(10, false); step(16, false); step(20, true); step(23, true); step(26, true);
  expect(acts).toEqual(['self-heal', 'self-heal', 'deputy-takeover', 'deputy-run', 'deputy-run', 'handback+resolve']);
  const un = { id: 'd', state: 'unmeasured' as const, lagMin: null, maxLagMin: 30, why: '' }; // 출처: 내부 문서 `HOMEOSTASIS-KIT`
  const u1 = ladderStep(null, { duty: un, recovered: false, canDeputy: true, restartsExhausted: false }, L, at(0));
  const u2 = ladderStep(u1.next, { duty: un, recovered: false, canDeputy: true, restartsExhausted: false }, L, at(30));
  expect([u1.actions, u2.actions]).toEqual([['unmeasured-card'], []]);
});

test('ladderStep self-cleaning (11:41): deputy budget spent → the restart door first · the decision card only after the restart had its budget', () => {
  const L = { selfHealBudgetMin: 15, deputyBudgetMin: 45, humanRepeatMin: 240, handbackHealthySamples: 3, handbackMinIntervalMin: 60, leaseMin: 20 }; // 출처: graphs/policies/homeostasis.yaml ladder
  const late = { id: 'd', state: 'late' as const, lagMin: 40, maxLagMin: 30, why: '' }; // 출처: 내부 문서 `HOMEOSTASIS-KIT`
  const at = (m: number) => new Date(T + m * MIN);
  const run = (canDeputy: boolean, mins: number[]) => { let s: LadderState | null = null; return mins.map(m => { const r = ladderStep(s, { duty: late, recovered: false, canDeputy, restartsExhausted: false }, L, at(m)); s = r.next; return r.actions.join('+'); }); };
  expect(run(true, [0, 15, 55, 60, 70, 75, 80])).toEqual(['self-heal', 'deputy-takeover', 'deputy-run', 'deputy-run+restart', 'deputy-run', 'deputy-run+human-card', 'deputy-run']);
  expect(run(false, [0, 15, 20, 30, 35])).toEqual(['self-heal', 'restart', 'self-heal', 'human-card', '']);
});

test('duty fact producer ⊕ reader agree (COORD-HOMEOSTASIS-NO-FALSE-ALARM ③): the kit\'s playbook-done row → the agent.yaml observe reads it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'homeo-dutyfact-'));
  const spec = loadAgentHomeostasis('guardian').spec!;
  const at = '2026-12-05T02:40:32.265Z'; // 출처: live emergency.jsonl 02:40:32 credential-expiry playbook-done
  for (const id of ['credential-expiry', 'disk-pressure']) {
    const d = spec.duties.find(x => x.id === id)!;
    expect(readFact(d.observe, dir, join(dir, 'loop-agents', 'guardian'), Date.parse(at), 5).why).toBe('missing');
    kitPorts(dir).row({ at, kind: 'playbook-done', playbook: `guardian-${id}`, duty: id, owner: 'guardian', by: 'GUARDIAN' });
    kitPorts(dir).row({ at: '2026-12-05T02:41:00.000Z', kind: 'playbook-done', duty: id, owner: 'guardian', by: 'RUN-DOCTOR' }); // a deputy run is not the owner's fact
    for (let i = 0; i < 400; i++) kitPorts(dir).row({ at, kind: 'node', host: `h${i}`, detail: 'x'.repeat(200) });          // the shared log keeps growing
    expect(readFact(d.observe, dir, join(dir, 'loop-agents', 'guardian'), Date.parse(at) + MIN, 5)).toEqual({ atMs: Date.parse(at), why: 'ok' });
  }
  rmSync(dir, { recursive: true, force: true });
});

test('lease fail-closed: an unreadable newest version blocks a new grant for one ttl after its write (review r7)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'homeo-lease-corrupt-'));
  try {
    const now = new Date(T);
    expect(acquireLease(dir, 'g.d', 'X', 20, now)).toEqual({ ok: true, gen: 1, renewed: false });
    for (const [name, text] of [['g.d.v2.json', '{"holder":"X","until":'], ['g.d.v3.json', '{"holder":"X","until":"soon","gen":1}']] as const) {
      writeFileSync(join(dir, name), text); utimesSync(join(dir, name), now, now);
      const r = acquireLease(dir, 'g.d', 'Y', 20, new Date(T + 5 * MIN));
      expect(r).toEqual({ ok: false, holder: '(unreadable lease)', until: new Date(T + 20 * MIN).toISOString() });
    }
    expect(acquireLease(dir, 'g.d', 'Y', 20, new Date(T + 21 * MIN))).toEqual({ ok: true, gen: 4, renewed: false });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('queue: a consumed ledger that exists but cannot be stat-ed (EACCES) is unparsable, never «nothing consumed» (review r7)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'homeo-queue-eacces-'));
  const locked = join(dir, 'locked');
  try {
    writeFileSync(join(dir, 'rx.jsonl'), `${JSON.stringify({ finding: 'F-1', deadline: '2026-12-05T00:00:00.000Z', state: 'open' })}\n`);
    mkdirSync(locked); writeFileSync(join(locked, 'consumed.jsonl'), `${JSON.stringify({ finding: 'F-1' })}\n`); chmodSync(locked, 0o000);
    const o = { kind: 'queue' as const, file: '{state}/rx.jsonl', consumed: '{state}/locked/consumed.jsonl', id: 'finding', deadline: 'deadline' };
    const r = readQueue(o, dir, dir, T + MIN);
    if (process.getuid?.() === 0) expect(r.why).toBe('ok'); else expect([r.why, r.open.length]).toEqual(['unparsable', 0]);
  } finally { chmodSync(locked, 0o700); rmSync(dir, { recursive: true, force: true }); }
});

test('queue: 200000 overdue open prescriptions → the oldest deadline without an argument-limit RangeError (review r8)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'homeo-queue-big-'));
  try {
    const n = 200_000; // 출처: review r8 — beyond the engine's spread-argument limit
    const rows: string[] = []; for (let i = 0; i < n; i++) rows.push(JSON.stringify({ finding: `F-${i}`, deadline: new Date(T - (i + 1) * MIN).toISOString(), state: 'open' }));
    writeFileSync(join(dir, 'rx.jsonl'), `${rows.join('\n')}\n`);
    const o = { kind: 'queue' as const, file: '{state}/rx.jsonl', consumed: '{state}/consumed.jsonl', id: 'finding', deadline: 'deadline' };
    const r = readQueue(o, dir, dir, T);
    expect([r.why, r.open.length, r.oldestOverdueMs]).toEqual(['ok', n, T - n * MIN]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('lease: one holder · renew · release · expired takeover · fenced tokens', () => {
  const dir = mkdtempSync(join(tmpdir(), 'homeo-lease-'));
  try {
    // the token (gen) is the version that granted the holder: v1 grant X · v2 v3 renew X (token kept 1) · v4 grant Y · v5 release · v6 grant Z
    expect(acquireLease(dir, 'a.b', 'X', 20, new Date(T))).toEqual({ ok: true, gen: 1, renewed: false });
    expect(acquireLease(dir, 'a.b', 'Y', 20, new Date(T + MIN)).ok).toBe(false);
    expect(acquireLease(dir, 'a.b', 'X', 20, new Date(T + MIN)).ok).toBe(false); // no token-less re-entry — even the same holder name
    expect(renewLease(dir, 'a.b', 'X', 1, 20, new Date(T + MIN))).toEqual({ ok: true, gen: 1, renewed: true }); // the grant token is kept
    expect(renewLease(dir, 'a.b', 'X', 1, 20, new Date(T + MIN))).toEqual({ ok: true, gen: 1, renewed: true });
    expect(acquireLease(dir, 'a.b', 'Y', 20, new Date(T + 30 * MIN))).toEqual({ ok: true, gen: 4, renewed: false });
    expect(renewLease(dir, 'a.b', 'X', 1, 20, new Date(T + 30 * MIN)).ok).toBe(false);
    expect(releaseLease(dir, 'a.b', 'X', 1)).toBe(false);
    expect(releaseLease(dir, 'a.b', 'Y', 1)).toBe(false);
    expect(releaseLease(dir, 'a.b', 'Y', 4)).toBe(true);
    expect(leaseHolder(dir, 'a.b', new Date(T + 31 * MIN))).toBe(null);
    expect(acquireLease(dir, 'a.b', 'Z', 20, new Date(T + 32 * MIN))).toEqual({ ok: true, gen: 6, renewed: false });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('probe: host pick skips HQ · preemptible · unapproved paid · judge verdicts', () => {
  const h = (host: string, o: Partial<{ hq: boolean; preemptible: boolean; paid: boolean; paidApproved: boolean; roles: string[]; priority: number }> = {}) => ({ host, hq: false, health: 'healthy', paid: false, paidApproved: false, preemptible: false, roles: [], priority: 5, ...o });
  expect(pickProbeHost([h('host-a', { hq: true, roles: ['test'] }), h('spot1', { preemptible: true, roles: ['test'] }), h('paid-1', { paid: true, roles: ['test'] }), h('host-r', { roles: ['review'] }), h('probe-1', { roles: ['test'] })], ['test', 'gate', 'review'])).toBe('probe-1');
  const pulse = { schema: 'homeostasis.hq-pulse/1' as const, hq: 'host-a', at: new Date(T).toISOString(), agents: { guardian: { hbAt: new Date(T).toISOString(), status: 'ok', late: [] } } };
  expect(judgePulse(pulse, T + 30 * MIN, 20, 120).verdict).toBe('hq-stalled');
  expect(judgePulse(pulse, T + MIN, 20, 120).verdict).toBe('ok');
});

test('repo contract: GUARDIAN · RUN-DOCTOR · TRAIN-MANAGER adopt homeostasis with a registered trigger · every playbook parses', () => {
  for (const id of ['guardian', 'run-doctor', 'train-manager']) {
    const g = gateRow(id);
    expect({ id, adopted: g.adopted, ok: g.ok, errors: g.errors }).toEqual({ id, adopted: true, ok: true, errors: [] });
    expect(g.warnings.filter(w => w.includes('not in graphs/loop-agents'))).toEqual([]);
  }
  expect(loadAgentHomeostasis('guardian').spec!.duties.map(d => d.id)).toEqual(['pulse', 'disk-pressure', 'host-facts', 'credential-expiry', 'consume-prescriptions']);
  expect(loadAgentHomeostasis('guardian').spec!.deputy).toBe('run-doctor');
  expect(loadAgentHomeostasis('guardian').spec!.trigger).toBe('guardian');
  const dir = join(REPO, 'graphs', 'loop-agents', 'guardian', 'homeostasis');
  for (const f of readdirSync(dir)) expect({ f, errors: parsePlaybook(readFileSync(join(dir, f), 'utf8')).errors }).toEqual({ f, errors: [] });
  expect(parsePlaybook(readFileSync(join(REPO, 'graphs', 'policies', 'homeostasis-default-playbook.yaml'), 'utf8')).errors).toEqual([]);
  // `hand workspace gc` without a scope refuses (exit 1): one such door in the disk duty kept it from ever counting as done
  const gc = readdirSync(dir).flatMap(f => parsePlaybook(readFileSync(join(dir, f), 'utf8')).pb!.nodes.filter(n => n.op === 'doors.run').flatMap(n => n.doors)).filter(d => d.slice(0, 3).join(' ') === 'hand workspace gc');
  expect(gc.length).toBeGreaterThan(0);
  for (const d of gc) expect({ d, scoped: d.some(a => a === '--worktrees' || a === '--test-folders' || a === '--seat') }).toEqual({ d, scoped: true });
  expect(parseKitPolicy(readKitPolicyRaw()).errors).toEqual([]);
});

test('every hygiene class the consumer maps points at a playbook that exists (08:54 §1b)', () => {
  const pb = parsePlaybook(readFileSync(join(REPO, 'graphs/loop-agents/guardian/homeostasis/consume-prescriptions.yaml'), 'utf8')).pb!;
  const map = pb.nodes.find(n => n.op === 'prescriptions.consume')!.map;
  expect(Object.keys(map).sort()).toEqual(['brain-key', 'credential', 'disk', 'disk-pressure', 'disk-pressure-gc', 'hand-duty-to-deputy', 'hold-out-of-placement', 'host-exclude', 'host-unreachable', 'land-host-reroute', 'leaked-process', 'ledger-git', 'load', 'move-heavy-work', 'prune', 'reap-exact-pid', 'request-restart', 'restart-tick', 'restart-via-product-door', 'restore-ledger', 'service', 'swap-brain']);
  for (const p of Object.values(map)) expect(parsePlaybook(readFileSync(join(REPO, p), 'utf8')).errors).toEqual([]);
});

test('fed-auditor shorthand (#42822 agent.yaml) parses under the same contract — observed_by · RUN-DOCTOR address · extra keys', () => {
  const block = {
    table: 'coord-homeostasis', role: 'diagnose', restorer: 'GUARDIAN', deputy: 'RUN-DOCTOR',
    emits: ['homeostasis.prescription'],
    duties: [{ id: 'probe-30m', observed_by: '{stateRoot}/loop-agents/fed-auditor/homeostasis/facts.jsonl', max_lag_min: 70, deputy: 'OP' }], // 출처: #42822
  };
  const r = parseHomeostasis('fed-auditor', 'FED-AUDITOR', block, readKitPolicyRaw(), {});
  expect(r.errors).toEqual([]);
  expect(r.spec?.deputy).toBe('run-doctor');
  expect(r.spec?.duties.map(d => [d.id, d.observe.kind, d.observe.file])).toEqual([['probe-30m', 'jsonl', '{state}/loop-agents/fed-auditor/homeostasis/facts.jsonl']]);
});

test('confirmed reach cannot clear a hold that changed after the probe', () => {
  const root = mkdtempSync(join(tmpdir(), 'homeostasis-reach-'));
  try {
    const p = kitPorts(root);
    const host = 'sim-reach-host';
    const observed = 'homeostasis:hold-out-of-placement ?% (by GUARDIAN)';
    const replacement = 'homeostasis:disk-pressure (by GUARDIAN)';
    expect(p.setHealth(host, 'unhealthy', observed)).toBe(true);
    expect(p.setHealth(host, 'unhealthy', replacement)).toBe(true);
    const path = resourceLedgerPath(root);
    const before = readResourceLedger(path);
    expect(p.setHealth(host, 'healthy', 'recovered', observed)).toBe(false);
    expect(readResourceLedger(path)).toEqual(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('periodic disk duty releases only its recovered disk or load hold with a ledger receipt', () => {
  for (const [duty, disk, load, released] of [
    ['disk-pressure', 70, 2, true], ['disk-pressure', 85, 0.1, false],
    ['move-heavy-work', 70, 0.3, true], ['move-heavy-work', 70, 0.8, false],
    ['move-heavy-work', 70, null, false], ['host-facts', 70, 0.1, false],
  ] as const) {
    const root = mkdtempSync(join(tmpdir(), 'homeostasis-release-'));
    try {
      const p = kitPorts(root); const host = 'test-host'; const note = `homeostasis:${duty} 99% (by GUARDIAN)`;
      expect(p.setHealth(host, 'unhealthy', note)).toBe(true);
      const rows: Record<string, unknown>[] = [];
      const ports = { ...p, hosts: () => [{ host, hq: false, health: 'reserved', note, holdNote: note }], diskSpace: () => ({ totalGb: 1000, freeGb: disk === 85 ? 105 : 300 }), loadRatio: () => load, row: (row: Record<string, unknown>) => rows.push(row), readState: () => ({ unreachable: {}, excluded: [] }), writeState: () => {} };
      runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', null, ports, { owner: 'guardian', duty: 'disk-pressure', by: 'GUARDIAN', degraded: false, forbidArgv: [] });
      const worldRows = readResourceLedger(resourceLedgerPath(root));
      const last = worldRows.filter(r => r.event === 'world-actor').at(-1) as any;
      expect(last.actor.meta.maintenance === null).toBe(released);
      expect(rows.some(r => r.kind === 'hold-release' && r.outcome === 'done')).toBe(released);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('host.include without a snapshot holdNote cannot clear a hold added after the snapshot', () => {
  const root = mkdtempSync(join(tmpdir(), 'homeostasis-no-hold-race-'));
  try {
    const p = kitPorts(root);
    const host = 'test-host';
    const lateHold = 'homeostasis:load 208% (by GUARDIAN)';
    const rows: Record<string, unknown>[] = [];
    let state = { unreachable: {}, excluded: [host] };
    const ports = {
      ...p,
      hosts: () => [{ host, hq: false, health: 'healthy', note: '' }],
      diskSpace: () => {
        p.setHealth(host, 'unhealthy', lateHold);
        return { totalGb: 1000, freeGb: 300 };
      },
      loadRatio: () => 0.2,
      row: (row: Record<string, unknown>) => { rows.push(row); p.row(row); },
      readState: () => state,
      writeState: (next: typeof state) => { state = next; },
    };
    const res = runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', null, ports, { owner: 'guardian', duty: 'disk-pressure', by: 'GUARDIAN', degraded: false, forbidArgv: [] });
    expect(res.failed.length).toBeGreaterThan(0);
    expect(state.excluded).toEqual([host]);
    const worldRows = readResourceLedger(resourceLedgerPath(root));
    const last = worldRows.filter(r => r.event === 'world-actor').at(-1) as any;
    expect(last.actor.meta.maintenance?.note).toBe(lateHold);

    // Without a competing hold in the ledger, host.include clears the exclusion.
    const cleanPorts = {
      ...p,
      hosts: () => [{ host, hq: false, health: 'healthy', note: '' }],
      diskSpace: () => ({ totalGb: 1000, freeGb: 300 }),
      loadRatio: () => 0.2,
      row: (row: Record<string, unknown>) => { rows.push(row); p.row(row); },
      readState: () => state,
      writeState: (next: typeof state) => { state = next; },
    };
    expect(p.setHealth(host, 'healthy', 'cleared-before-run')).toBe(true);
    const cleanRes = runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', null, cleanPorts, { owner: 'guardian', duty: 'disk-pressure', by: 'GUARDIAN', degraded: false, forbidArgv: [] });
    expect(cleanRes.failed).toEqual([]);
    expect(state.excluded).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('periodic load hold release failure propagates to playbook-done and skips duty fact update', () => {
  const root = mkdtempSync(join(tmpdir(), 'homeostasis-load-fail-'));
  try {
    const p = kitPorts(root);
    const host = 'test-host';
    const note = 'homeostasis:move-heavy-work 208% (by GUARDIAN)';
    expect(p.setHealth(host, 'unhealthy', note)).toBe(true);
    const rows: Record<string, unknown>[] = [];
    const ports = {
      ...p,
      hosts: () => [{ host, hq: false, health: 'reserved', note, holdNote: note }],
      diskSpace: () => ({ totalGb: 1000, freeGb: 300 }),
      loadRatio: () => {
        // Mutate the hold after hosts() snapshot so setHealth under write lock returns false.
        p.setHealth(host, 'unhealthy', 'homeostasis:move-heavy-work 250% (by GUARDIAN)');
        return 0.3;
      },
      row: (row: Record<string, unknown>) => { rows.push(row); p.row(row); },
      readState: () => ({ unreachable: {}, excluded: [host] }),
      writeState: () => {},
    };
    const res = runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', null, ports, { owner: 'guardian', duty: 'disk-pressure', by: 'GUARDIAN', degraded: false, forbidArgv: [] });
    expect(rows.some(r => r.kind === 'hold-release' && r.duty === 'load' && r.outcome === 'fail')).toBe(true);
    expect(res.failed.length).toBeGreaterThan(0);
    const doneRow = rows.find(r => r.kind === 'playbook-done') as any;
    expect(doneRow?.ok).toBe(false);
    expect(doneRow?.failed?.length).toBeGreaterThan(0);
    expect(existsSync(join(root, 'homeostasis', 'duty-facts', 'guardian.disk-pressure.GUARDIAN.json'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('macOS fseventsd read failure is recorded separately without failing playbook-done or skipping duty fact update', () => {
  const root = mkdtempSync(join(tmpdir(), 'homeostasis-fseventsd-unreadable-'));
  try {
    const p = kitPorts(root);
    const rows: Record<string, unknown>[] = [];
    const ports = {
      ...p,
      hosts: () => [{ host: 'mac-node', hq: false, tags: ['os:macos'], health: 'healthy', note: null }],
      diskSpace: () => ({ totalGb: 1000, freeGb: 300 }),
      fileWatcherMemory: () => null,
      card: () => {},
      row: (row: Record<string, unknown>) => { rows.push(row); p.row(row); },
    };
    const res = runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', 'K-GUARDIAN-DUTY-DISK', ports, {
      owner: 'guardian',
      duty: 'disk-pressure',
      by: 'GUARDIAN',
      degraded: false,
      forbidArgv: [],
    });
    expect(res.failed).toEqual([]);
    expect(rows.some(r => r.kind === 'file-watcher-memory' && r.host === 'mac-node' && r.outcome === 'unreadable')).toBe(true);
    const doneRow = rows.find(r => r.kind === 'playbook-done') as { ok?: boolean; failed?: string[] } | undefined;
    expect(doneRow?.ok).toBe(true);
    expect(doneRow?.failed).toEqual([]);
    expect(existsSync(join(root, 'homeostasis', 'duty-facts', 'guardian.disk-pressure.GUARDIAN.json'))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('host-exclude reach hold releases via host-facts probe and records a confirmed world-sweep heartbeat', () => {
  const root = mkdtempSync(join(tmpdir(), 'homeostasis-host-exclude-'));
  try {
    const p = kitPorts(root);
    const host = 'sim-exclude-host';
    const note = 'homeostasis:host-exclude ?% (by GUARDIAN)';
    expect(p.setHealth(host, 'unhealthy', note)).toBe(true);
    let state = { unreachable: { [host]: 3 }, excluded: [host] };
    const ports = {
      ...p,
      hosts: () => [{ host, hq: false, health: 'reserved', note, holdNote: note }],
      reachable: () => true,
      card: () => {},
      readState: () => state,
      writeState: (next: typeof state) => { state = next; },
    };
    const res = runPlaybook('graphs/loop-agents/guardian/homeostasis/host-facts.yaml', null, ports, { owner: 'guardian', duty: 'host-facts', by: 'GUARDIAN', degraded: false, forbidArgv: [] });
    expect(res.failed).toEqual([]);
    expect(state.excluded).toEqual([]);
    const worldRows = readResourceLedger(resourceLedgerPath(root));
    const lastActor = worldRows.filter(r => r.event === 'world-actor').at(-1) as { actor: { meta: { health: string; maintenance: unknown } } } | undefined;
    expect(lastActor?.actor.meta.health).toBe('healthy');
    expect(lastActor?.actor.meta.maintenance).toBeNull();
    const sweeps = worldRows.filter(r => r.event === 'world-sweep') as Array<{ beats?: Record<string, string> }>;
    expect(sweeps.some(s => typeof s.beats?.[`host:${host}`] === 'string')).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
