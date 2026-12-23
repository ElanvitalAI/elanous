/**
 * SIM device — condition triggers on a virtual clock with fake ledgers (대표 11-25 «condition-based triggers must go in»).
 * Scenarios: predicate flips → exactly one run · flapping predicate → cooldown holds · never-true → maxWait fires once ·
 * failure → retry → card · release rocket L-1/L-2 (notes merged + red 0 + 5 GO on the cut sha → advance once; a missing
 * GO at the phase clock → NO-GO card, never a silent advance; an explicit NO-GO → recovery card, no run).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { evaluatePredicate, parsePredicate, type ConditionProbes } from './trigger-conditions.js';
import { listFires, openTriggerRegistry, registerTrigger, tickTriggers, type ConditionDecl, type TriggerDecl,
  type TriggerTickDeps } from './trigger-registry.js';

let dir: string;
let db: Database;
let clock: Date;
let runs: Array<{ window: string; reason?: string }>;
let cards: string[];
let failRuns: boolean;
// Fake ledgers.
let merged: Set<number>;
let cells: Array<{ id: string; status: string; owner?: string | null }>;
let idle: Array<{ seat: string; sinceMs: number | null }>;
let landed: number;
let pollRows: string[];
let json: Record<string, unknown>;

const probes: ConditionProbes = {
  now: () => clock,
  watch: async (w) => { const pr = Number(w.split(':')[1]); return w.startsWith('pr-merged:') && merged.has(pr) ? `PR #${pr} merged` : null; },
  mtimeMs: () => null,
  readJson: (path) => json[path],
  readLines: () => pollRows,
  cells: async () => cells,
  idleSeats: async () => idle,
  landedCount: async () => landed,
  handsUpCount: async () => 0,
  publishedVersions: async () => [],
  installedVersion: async () => null,
};

function deps(): TriggerTickDeps {
  return {
    now: () => clock, probes,
    vars: { seatState: join(dir, 'seat'), stateRoot: join(dir, 'state') },
    runGraph: async (_d, input, runId) => {
      runs.push({ window: input.window, ...(input.reason ? { reason: input.reason } : {}) });
      return failRuns ? { status: 'failed', runId, error: 'synthetic node failure' } : { status: 'done', runId };
    },
    postCard: async (owner, body) => { cards.push(`${owner}|${body}`); return `card-${cards.length}`; },
    scheduleAction: async () => {},
  };
}

function trigger(graphId: string, condition: ConditionDecl, overrides: Partial<TriggerDecl> = {}): TriggerDecl {
  // 출처: RFC-loop-agents-graph-runner-topology §19b — sim policy literals (independent of DEFAULT_POLICY).
  return { graphId, file: 'graphs/triggers/sim.yaml', owner: 'SIM-OWNER', condition, goal: { kind: 'ledger-line', path: '{stateRoot}/none', contains: 'x' },
    goalDeadlineMin: 30, maxAttempts: 2, backoffSec: [60], cutoverAfter: 2, staleAfterMin: 30, ...overrides };
}

const at = (iso: string) => { clock = new Date(iso); };
async function tick() { return tickTriggers(db, deps()); }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'trigger-cond-sim-'));
  mkdirSync(join(dir, 'seat'), { recursive: true });
  db = openTriggerRegistry(join(dir, 'state'));
  runs = []; cards = []; failRuns = false;
  merged = new Set(); cells = []; idle = []; landed = 100; pollRows = []; json = {};
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

describe('SIM condition triggers', () => {
  test('edge recheck and expiration: false → true once, then tombstone', async () => {
    const start = new Date('2026-11-25T09:00:00Z');
    registerTrigger(db, trigger('edge', { predicate: { kind: 'watch', watch: 'pr-merged:42' }, edgeRecheckMin: 2,
      expiresAt: new Date(start.getTime() + 6 * 60_000).toISOString(), cooldownMin: 0, onMaxWait: 'fire' }), { now: start });
    at('2026-11-25T09:00:00Z'); await tick();
    merged.add(42);
    at('2026-11-25T09:01:00Z'); await tick(); expect(runs).toHaveLength(0);
    at('2026-11-25T09:02:00Z'); await tick(); expect(runs).toHaveLength(1);
    at('2026-11-25T09:04:00Z'); await tick(); expect(runs).toHaveLength(1);
    clock = new Date(start.getTime() + 6 * 60_000); expect((await tick()).some(e => e.event === 'expired')).toBe(true);
    clock = new Date(start.getTime() + 8 * 60_000); expect((await tick()).some(e => e.event === 'expired')).toBe(false);
    expect(runs).toHaveLength(1);
  });

  test('edge held by cooldown fires when cooldown ends without another transition', async () => {
    registerTrigger(db, trigger('edge-cooldown', { predicate: { kind: 'watch', watch: 'pr-merged:42' }, edgeRecheckMin: 1,
      cooldownMin: 5, onMaxWait: 'fire' }), { now: new Date('2026-11-25T09:00:00Z') });
    at('2026-11-25T09:00:00Z'); await tick();
    merged.add(42); at('2026-11-25T09:01:00Z'); await tick();
    merged.delete(42); at('2026-11-25T09:02:00Z'); await tick();
    merged.add(42); at('2026-11-25T09:03:00Z'); await tick(); expect(runs).toHaveLength(1);
    at('2026-11-25T09:06:00Z'); await tick(); expect(runs).toHaveLength(2);
  });
  test('predicate flips → exactly one run, however many ticks it stays true', async () => {
    registerTrigger(db, trigger('idle', { predicate: { kind: 'idle-with-open-cell', status: 'yellow', idleMin: 10 }, cooldownMin: 10, onMaxWait: 'fire' }),
      { now: new Date('2026-11-25T09:00:00Z') });
    cells = [{ id: 'C-1', status: 'yellow', owner: 'TC' }];
    idle = [{ seat: 'TC', sinceMs: Date.parse('2026-11-25T09:00:00Z') }];
    at('2026-11-25T09:05:00Z'); await tick(); // idle only 5 min
    expect(runs).toHaveLength(0);
    for (const t of ['09:10:00', '09:12:00', '09:14:00', '09:30:00', '09:50:00']) { at(`2026-11-25T${t}Z`); await tick(); }
    expect(runs).toHaveLength(1);
    expect(runs[0]!.reason).toBe('condition: idle with yellow cells: TC');
  });

  test('flapping predicate → cooldown holds; the next change after the cooldown fires once', async () => {
    registerTrigger(db, trigger('bulletin', { predicate: { kind: 'state-changed', parts: ['landed-count'] }, cooldownMin: 15, onMaxWait: 'fire' }),
      { now: new Date('2026-11-25T09:00:00Z') });
    at('2026-11-25T09:00:00Z'); await tick();
    const held = [];
    for (const [t, n] of [['09:02', 101], ['09:04', 102], ['09:06', 101], ['09:08', 103]] as const) {
      landed = n; at(`2026-11-25T${t}:00Z`); held.push(...await tick());
    }
    expect(runs).toHaveLength(1);
    expect(held.filter(e => e.event === 'cooldown-held')).toHaveLength(4);
    at('2026-11-25T09:16:00Z'); await tick();
    at('2026-11-25T09:18:00Z'); await tick(); // same state, no new key
    expect(runs).toHaveLength(2);
  });

  test('never-true predicate → maxWait fires once per wait period', async () => {
    registerTrigger(db, trigger('retro', { predicate: { kind: 'watch', watch: 'pr-merged:999' }, cooldownMin: 0, maxWaitMin: 30, onMaxWait: 'fire' }),
      { now: new Date('2026-11-25T09:00:00Z') });
    for (let m = 2; m < 30; m += 2) { at(`2026-11-25T09:${String(m).padStart(2, '0')}:00Z`); await tick(); }
    expect(runs).toHaveLength(0);
    for (const t of ['09:30:00', '09:32:00', '09:40:00', '09:58:00']) { at(`2026-11-25T${t}Z`); await tick(); }
    expect(runs).toHaveLength(1);
    expect(runs[0]!.reason).toBe('max-wait: pr-merged:999 not yet');
    at('2026-11-25T10:00:00Z'); await tick();
    expect(runs).toHaveLength(2);
  });

  test('condition fire that fails → retry → exception card to the owner', async () => {
    failRuns = true;
    merged.add(7);
    registerTrigger(db, trigger('flaky', { predicate: { kind: 'watch', watch: 'pr-merged:7' }, cooldownMin: 0, onMaxWait: 'fire' }),
      { now: new Date('2026-11-25T09:00:00Z') });
    at('2026-11-25T09:00:00Z'); await tick();
    at('2026-11-25T09:01:00Z'); await tick();
    at('2026-11-25T09:03:00Z'); await tick();
    expect(runs).toHaveLength(2);
    expect(listFires(db, 'flaky')[0]!.status).toBe('exception');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toContain('SIM-OWNER|[graph-trigger exception] flaky');
  });

  describe('release rocket L-1/L-2 (cut + 5 GO on the cut sha)', () => {
    const CUT = '{stateRoot}/cut.json';
    const VOTERS = ['REL', 'JUD', 'RES', 'UX', 'TC'];
    const l2: ConditionDecl = {
      predicate: { kind: 'all', of: [
        { kind: 'watch', watch: 'pr-merged:40200' }, // release notes PR
        { kind: 'cell-count', status: 'red', equals: 0 },
        { kind: 'poll-go', ledger: '{stateRoot}/poll.jsonl', poll: 'L-2', voters: VOTERS, sha: { path: CUT, field: 'cutSha' } },
      ] },
      cooldownMin: 0, maxWaitAt: '2026-11-26T08:30:00Z', onMaxWait: 'card',
    };
    const vote = (voter: string, answer: string, sha = 'abc123def456', evidence = 'receipt ok') =>
      pollRows.push(JSON.stringify({ poll: 'L-2', voter, answer, sha, evidence }));
    beforeEach(() => {
      registerTrigger(db, trigger('release-l2', l2, { goalDeadlineMin: 600 }), { now: new Date('2026-11-26T07:00:00Z') });
      json[join(dir, 'state', 'cut.json')] = { cutSha: 'abc123def456' };
      cells = [{ id: 'A', status: 'green' }, { id: 'B', status: 'red' }];
    });

    test('notes merged + red 0 + 5 GO bound to the cut sha → advance exactly once', async () => {
      at('2026-11-26T07:10:00Z'); await tick();
      merged.add(40200); cells = [{ id: 'A', status: 'green' }, { id: 'B', status: 'green' }];
      for (const v of VOTERS.slice(0, 4)) vote(v, 'GO');
      vote('TC', 'GO', 'abc123def456', ''); // no evidence ≠ GO
      at('2026-11-26T07:20:00Z'); await tick();
      vote('TC', 'GO', 'ffff00000000'); // another sha ≠ GO
      at('2026-11-26T07:22:00Z'); await tick();
      expect(runs).toHaveLength(0);
      vote('TC', 'GO');
      for (const t of ['07:24:00', '07:26:00', '08:00:00', '08:40:00']) { at(`2026-11-26T${t}Z`); await tick(); }
      expect(runs).toHaveLength(1);
      expect(runs[0]!.reason).toContain('poll L-2 @abc123def456: GO REL,JUD,RES,UX,TC');
      expect(cards).toHaveLength(0);
    });

    test('a GO missing at the phase clock → one NO-GO card, never a silent advance', async () => {
      merged.add(40200); cells = [{ id: 'A', status: 'green' }];
      for (const v of VOTERS.slice(0, 4)) vote(v, 'GO');
      for (const t of ['08:00:00', '08:30:00', '08:32:00', '09:30:00']) { at(`2026-11-26T${t}Z`); await tick(); }
      expect(runs).toHaveLength(0);
      expect(cards).toHaveLength(1);
      expect(cards[0]).toContain('SIM-OWNER|[graph-trigger max-wait] release-l2: condition not met by 2026-11-26T08:30:00Z');
      expect(cards[0]).toContain('missing/unbound TC');
    });

    test('a claim committed without its fire row recovers on restart and the phase clock fires once', async () => {
      // The old claimConditionFire wrote last_fire_at, then inserted the fire row. A process that stopped in
      // between left a claim and no run; maxWaitAt then returned forever from `state.last_fire_at`.
      const goalPath = join(dir, 'state', 'phase-goal.txt');
      writeFileSync(goalPath, 'phase-advanced');
      registerTrigger(db, trigger('phase', { predicate: { kind: 'watch', watch: 'pr-merged:999' }, cooldownMin: 0,
        maxWaitAt: '2026-11-26T08:30:00Z', onMaxWait: 'fire' },
        { goal: { kind: 'ledger-line', path: goalPath, contains: 'phase-advanced' }, maxAttempts: 1 }),
        { now: new Date('2026-11-26T07:00:00Z'), update: true });
      db.query('INSERT OR IGNORE INTO graph_trigger_conditions (graph_id) VALUES (?)').run('phase');
      const planted = db.query(`UPDATE graph_trigger_conditions SET fired_key = ?, last_fire_at = ? WHERE graph_id = ?`)
        .run('max-wait@2026-11-26T08:30:00.000Z', '2026-11-26T08:30:00.000Z', 'phase');
      expect(planted.changes).toBe(1);
      expect(listFires(db, 'phase')).toHaveLength(0);
      // Simulate process restart after the interrupted claim.
      db.close();
      db = openTriggerRegistry(join(dir, 'state'));
      at('2026-11-26T08:30:00Z'); await tick();
      expect(runs).toHaveLength(1);
      expect(runs[0]!.reason).toContain('max-wait:');
      at('2026-11-26T09:30:00Z'); await tick();
      at('2026-11-26T10:30:00Z'); await tick();
      expect(runs).toHaveLength(1);
      expect(listFires(db, 'phase')).toHaveLength(1);
    });

    test('a graph with prior fire history still recovers a later orphan claim on restart', async () => {
      const goalPath = join(dir, 'state', 'phase-history-goal.txt');
      writeFileSync(goalPath, 'phase-advanced');
      registerTrigger(db, trigger('phase-history', { predicate: { kind: 'watch', watch: 'pr-merged:999' }, cooldownMin: 0,
        maxWaitAt: '2026-11-26T08:30:00Z', onMaxWait: 'fire' },
        { goal: { kind: 'ledger-line', path: goalPath, contains: 'phase-advanced' }, maxAttempts: 1 }),
        { now: new Date('2026-11-26T07:00:00Z'), update: true });
      // Prior completed fire an hour before the maxWaitAt deadline.
      db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at, reason, cause)
        VALUES (?, ?, 'live', 'done', 1, ?, 'prior fire', 'predicate')`)
        .run('phase-history', '2026-11-26T07:30:00.000Z', '2026-11-26T07:31:00.000Z');
      db.query('INSERT OR IGNORE INTO graph_trigger_conditions (graph_id) VALUES (?)').run('phase-history');
      const planted = db.query(`UPDATE graph_trigger_conditions SET fired_key = ?, last_fire_at = ? WHERE graph_id = ?`)
        .run('max-wait@2026-11-26T08:30:00.000Z', '2026-11-26T08:30:00.000Z', 'phase-history');
      expect(planted.changes).toBe(1);
      db.close();
      db = openTriggerRegistry(join(dir, 'state'));
      at('2026-11-26T08:30:00Z'); await tick();
      expect(runs).toHaveLength(1);
      expect(listFires(db, 'phase-history')).toHaveLength(2);
      // A subsequent restart must not release the real fire or run a second time.
      db.close();
      db = openTriggerRegistry(join(dir, 'state'));
      at('2026-11-26T09:30:00Z'); await tick();
      expect(runs).toHaveLength(1);
      expect(listFires(db, 'phase-history')).toHaveLength(2);
    });

    test('late recovery stamps fire updated_at with tick time so a concurrent tick does not mark it stale', async () => {
      const goalPath = join(dir, 'state', 'phase-late-goal.txt');
      registerTrigger(db, trigger('phase-late', { predicate: { kind: 'watch', watch: 'pr-merged:999' }, cooldownMin: 0,
        maxWaitAt: '2026-11-26T08:30:00Z', onMaxWait: 'fire' },
        { goal: { kind: 'ledger-line', path: goalPath, contains: 'phase-advanced' }, goalDeadlineMin: 1, maxAttempts: 2 }),
        { now: new Date('2026-11-26T07:00:00Z'), update: true });
      db.query('INSERT OR IGNORE INTO graph_trigger_conditions (graph_id) VALUES (?)').run('phase-late');
      const planted = db.query(`UPDATE graph_trigger_conditions SET fired_key = ?, last_fire_at = ? WHERE graph_id = ?`)
        .run('max-wait@2026-11-26T08:30:00.000Z', '2026-11-26T08:30:00.000Z', 'phase-late');
      expect(planted.changes).toBe(1);
      db.close();
      db = openTriggerRegistry(join(dir, 'state'));

      let enteredRun!: () => void;
      const inRun = new Promise<void>(resolve => { enteredRun = resolve; });
      let releaseRun!: () => void;
      const holdRun = new Promise<void>(resolve => { releaseRun = resolve; });
      const lateDeps = (t: string): TriggerTickDeps => ({
        ...deps(),
        now: () => new Date(t),
        runGraph: async (_d, input, runId) => {
          runs.push({ window: input.window, ...(input.reason ? { reason: input.reason } : {}) });
          enteredRun();
          await holdRun;
          writeFileSync(goalPath, 'phase-advanced');
          return { status: 'done', runId };
        },
      });
      // Recover 90m late (well past goalDeadlineMin + RUNNING_GRACE_MIN relative to 08:30).
      const firstTick = tickTriggers(db, lateDeps('2026-11-26T10:00:00Z'), { only: 'phase-late' });
      await inRun;
      // Concurrent tick while first dispatch is in flight must not mistake the fresh running row for stale.
      await tickTriggers(db, lateDeps('2026-11-26T10:00:05Z'), { only: 'phase-late' });
      releaseRun();
      await firstTick;
      await tickTriggers(db, lateDeps('2026-11-26T10:01:00Z'), { only: 'phase-late' });
      const fires = listFires(db, 'phase-late');
      expect(runs).toHaveLength(1);
      expect(fires).toHaveLength(1);
      expect(fires[0]!.status).toBe('done');
    });

    test('an explicit NO-GO → recovery card once, no run', async () => {
      merged.add(40200); cells = [];
      for (const v of VOTERS.slice(0, 4)) vote(v, 'GO');
      vote('TC', 'NO-GO');
      at('2026-11-26T07:30:00Z'); await tick();
      at('2026-11-26T07:32:00Z'); await tick();
      expect(runs).toHaveLength(0);
      expect(cards).toHaveLength(1);
      expect(cards[0]).toContain('[graph-trigger NO-GO] release-l2: NO-GO from TC on L-2 @abc123def456');
    });
  });
});

describe('predicate parsing', () => {
  test('poll-go and every Phase 2 release kind parse; unknown kinds are refused', async () => {
    expect(parsePredicate({ kind: 'poll-go', ledger: 'p', poll: 'L-3', voters: ['op'], sha: 'abc' }))
      .toEqual({ kind: 'poll-go', ledger: 'p', poll: 'L-3', voters: ['OP'], sha: 'abc' });
    expect(parsePredicate({ kind: 'version-published', version: '0.3.36' })).toEqual({ kind: 'version-published', version: '0.3.36' });
    expect(parsePredicate({ kind: 'installed-version', equals: '0.3.36' })).toEqual({ kind: 'installed-version', equals: '0.3.36' });
    expect(parsePredicate({ kind: 'json-field', path: 'r.json', field: 'verdict', equals: 'PASS' }).kind).toBe('json-field');
    expect(() => parsePredicate({ kind: 'minute-at-least', minute: 75 })).toThrow('minute must be 0–59');
    at('2026-11-25T09:00:00Z');
    const r = await evaluatePredicate({ kind: 'installed-version', equals: '0.3.36' }, probes, { expand: s => s, sinceIso: '' });
    expect([r.met, r.evidence]).toEqual([false, 'installed unknown (want 0.3.36)']);
  });
});

describe('TRIGGER-PRED-ABSENCE-MISMATCH — absent / mismatch parse and evaluate', () => {
  test('absent and mismatch parse from YAML shapes; bad declarations are refused at register time', () => {
    expect(parsePredicate({ kind: 'absent', source: { mail: { from: 'sim-seat', kind: 'report' } }, within_min: 20, while: { quantity: { value: 'hands-up-count' }, at_least: 1 } }))
      .toEqual({ kind: 'absent', source: { mail: { from: 'SIM-SEAT', kind: 'report' } }, withinMin: 20, graceMin: 20, unknownAlarmAfter: 3, whileAtLeast: { quantity: { value: 'hands-up-count' }, atLeast: 1 } });
    expect(parsePredicate({ kind: 'absent', name: 'v', source: { ledger: 'l.jsonl', match: { channel: 'c' } }, within_min: 60, while: { kind: 'minute-at-least', minute: 0 } }))
      .toEqual({ kind: 'absent', name: 'v', source: { ledger: 'l.jsonl', match: { channel: 'c' }, atField: 'at' }, withinMin: 60, graceMin: 60, unknownAlarmAfter: 3, while: { kind: 'minute-at-least', minute: 0 } });
    expect(parsePredicate({ kind: 'absent', source: { file: 'f' }, within_min: 30, grace_min: 45, unknown_alarm_after: 5 }))
      .toEqual({ kind: 'absent', source: { file: 'f' }, withinMin: 30, graceMin: 45, unknownAlarmAfter: 5 });
    expect(() => parsePredicate({ kind: 'absent', source: { file: 'f' }, within_min: 30, unknown_alarm_after: 0 })).toThrow('condition.unknown_alarm_after must be ≥ 1');
    expect(parsePredicate({ kind: 'mismatch', a: { json: 'a.json', field: 'n' }, b: { git: { dir: { path: 'm.json', field: 'mirror' }, ref: 'refs/heads/main' } } }))
      .toEqual({ kind: 'mismatch', a: { json: 'a.json', field: 'n' }, b: { git: { dir: { path: 'm.json', field: 'mirror' }, ref: 'refs/heads/main' } }, tolerance: 0, forEvals: 1, bucket: 1 });
    expect(() => parsePredicate({ kind: 'absent', source: { file: 'f', json: 'j' }, within_min: 5 })).toThrow('condition.source needs exactly one of ledger | file | json | mail');
    expect(() => parsePredicate({ kind: 'absent', source: { file: 'f' }, within_min: 0 })).toThrow('condition.within_min must be ≥ 1');
    expect(() => parsePredicate({ kind: 'mismatch', a: { value: 'npm' }, b: { value: 'landed-count' } })).toThrow('condition.a.value must be landed-count|hands-up-count|installed-version|seats-with-pane');
    expect(() => parsePredicate({ kind: 'mismatch', a: { value: 'landed-count' }, b: { value: 'landed-count' }, for: 0 })).toThrow('condition.for must be an integer ≥ 1');
    expect(() => parsePredicate({ kind: 'mismatch', a: { value: 'landed-count' }, b: { value: 'landed-count' }, bucket: 0 })).toThrow('condition.bucket must be > 0');
  });

  test('absent: key = source + silence start; never seen waits out the grace (from the first watch); a newer occurrence is a new key', async () => {
    at('2026-11-29T01:00:00Z');
    pollRows = [JSON.stringify({ channel: 'c', at: '2026-11-29T00:10:00Z' }), JSON.stringify({ channel: 'other', at: '2026-11-29T00:50:00Z' }), 'not json'];
    const pred = parsePredicate({ kind: 'absent', name: 'v', source: { ledger: 'l.jsonl', match: { channel: 'c' } }, within_min: 30 });
    const r = await evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '' });
    expect([r.met, r.key, r.evidence]).toEqual([true, 'absent:v@2026-11-29T00:10:00.000Z', 'absent v: last 2026-11-29T00:10:00.000Z (50m ago) · window 30m']);
    pollRows = [];
    const memo: Record<string, unknown> = {};
    const never = await evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '', memo });
    expect([never.met, never.key, never.evidence]).toEqual([false, 'absent:v@never', 'absent v: never seen (watching since 2026-11-29T01:00:00.000Z · grace 30m)']);
    at('2026-11-29T01:30:00Z');
    const graced = await evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '', memo });
    expect([graced.met, graced.key]).toEqual([true, 'absent:v@never']);
    pollRows = [JSON.stringify({ channel: 'c', at: '2026-11-29T01:15:00Z' })];
    const fresh = await evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '', memo });
    expect([fresh.met, fresh.key]).toEqual([false, 'absent:v@2026-11-29T01:15:00.000Z']);
  });

  test('mismatch: the streak lives in the memo · equal resets · unmeasured is not a disagreement', async () => {
    at('2026-11-29T01:00:00Z');
    const pred = parsePredicate({ kind: 'mismatch', name: 'p', a: { json: 'a', field: 'n' }, b: { json: 'b', field: 'n' }, for: 2 });
    const memo: Record<string, unknown> = {};
    const evalWith = async (a: unknown, b: unknown) => { json = { a: { n: a }, b: { n: b } }; return evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '', memo }); };
    const one = await evalWith(0, 24);
    expect([one.met, one.evidence]).toEqual([false, 'mismatch p: a=0 b=24 (tolerance 0) · streak 1/2']);
    at('2026-11-29T01:02:00Z');
    const two = await evalWith(0, 24);
    expect([two.met, two.key]).toEqual([true, 'mismatch:p:0|24@2026-11-29T01:00:00.000Z']);
    const same = await evalWith(24, 24);
    expect([same.met, same.evidence, memo]).toEqual([false, 'mismatch p: a=24 b=24 (tolerance 0) · streak 0/2', { 'mismatch:p': { streak: 0 } }]);
    const gone = await evalWith(undefined, 24);
    expect([gone.met, gone.key, gone.evidence]).toEqual([false, 'mismatch:p@unmeasured', 'mismatch p: a=unmeasured b=24 — unmeasured, not a disagreement']);
    // no memo (a one-off evaluation): a streak of one
    json = { a: { n: 1 }, b: { n: 2 } };
    const lone = await evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '' });
    expect([lone.met, lone.evidence]).toEqual([false, 'mismatch p: a=1 b=2 (tolerance 0) · streak 1/2']);
  });
});

describe('TRIGGER-ABSENT-BOUNDARY — time normalisation', () => {
  test('ISO with Z / offset · epoch ms · epoch seconds → one instant; zone-less text and garbage → no time', async () => {
    const { instant } = await import('./trigger-conditions.js');
    expect([instant('2026-11-29T00:00:00Z'), instant('2026-11-29T09:00:00+09:00'), instant('2026-11-29T09:00:00+0900'), instant(1795910400000), instant(1795910400)])
      .toEqual([1795910400000, 1795910400000, 1795910400000, 1795910400000, 1795910400000]);
    expect([instant('2026-11-29 09:00:00'), instant('2026-11-29T09:00:00'), instant('soon'), instant(0), instant(null)]).toEqual([null, null, null, null, null]);
  });
});

describe('forecast exhaustion', () => {
  test('gh budget crosses 15 minute horizon once; unknown and reset rebaseline', async () => {
    const p = parsePredicate({ kind: 'forecast', name: 'gh-budget', series: { json: 'gh', field: 'used' }, cap: 100, horizon_min: 15 });
    const memo: Record<string, unknown> = {};
    const sample = async (time: string, used: number | undefined) => {
      at(`2026-11-29T${time}:00Z`); json = { gh: { used } };
      return evaluatePredicate(p, probes, { expand: s => s, sinceIso: '', memo });
    };
    expect((await sample('09:00', 65)).met).toBe(false);
    expect((await sample('09:05', 75)).met).toBe(true); // 12.5m remaining
    const first = await sample('09:06', 77);
    expect(first.met).toBe(true); expect(first.key).toContain('09:05:00.000Z');
    expect((await sample('09:07', undefined)).met).toBe(false);
    expect((await sample('09:08', 79)).met).toBe(false);
    expect((await sample('09:09', 1)).met).toBe(false); // quota reset
    expect((await sample('09:10', 1)).met).toBe(false); // flat
  });
  test('rejects invalid declarations', () => {
    expect(() => parsePredicate({ kind: 'forecast', series: { json: 'x', field: 'n' }, cap: 1, horizon_min: 0 })).toThrow();
    expect(() => parsePredicate({ kind: 'forecast', series: { json: 'x', field: 'n' }, cap: Infinity, horizon_min: 15 })).toThrow();
  });
});

describe('TRIGGER-PREDICATES-V2 — aliases (expected-missing · disagree) & D/E/F/G predicates', () => {
  test('expected-missing and disagree aliases parse to absent and mismatch', () => {
    const a = parsePredicate({ kind: 'expected-missing', within_min: 15, source: { file: '/tmp/a' } }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
    const b = parsePredicate({ kind: 'disagree', a: { json: 'x', field: 'a' }, b: { json: 'x', field: 'b' }, tolerance: 2, for: 2 }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
    expect(a.kind).toBe('absent');
    expect(b.kind).toBe('mismatch');
  });

  test('D idle-capacity: low load + deep queue for N consecutive evals fires once; unmeasured resets streak', async () => {
    const p = parsePredicate({
      kind: 'idle-capacity',
      name: 'gate-pool',
      load: { json: 'pool', field: 'load' },
      max_load: 0.5, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      queue: { json: 'pool', field: 'queue' },
      min_queue: 3, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      for: 2, // 출처: 내부 문서 `GRAPH-SCHEDULER`
    });
    const memo: Record<string, unknown> = {};
    const step = async (time: string, load?: number, queue?: number) => {
      at(`2026-11-29T${time}:00Z`);
      json = { pool: { load, queue } };
      return evaluatePredicate(p, probes, { expand: s => s, sinceIso: '', memo });
    };
    expect((await step('10:00', 0.3, 5)).met).toBe(false); // streak 1/2
    const r2 = await step('10:02', 0.4, 6);
    expect(r2.met).toBe(true);
    expect(r2.key).toBe('idle-capacity:gate-pool@2026-11-29T10:00:00.000Z');
    const r3 = await step('10:04', 0.2, 7);
    expect(r3.met).toBe(true);
    expect(r3.key).toBe(r2.key); // same episode dedupes
    expect((await step('10:06', undefined, 7)).met).toBe(false); // unmeasured resets
    expect((await step('10:08', 0.3, 5)).met).toBe(false); // streak 1/2 again
    const r6 = await step('10:10', 0.3, 5);
    expect(r6.met).toBe(true);
    expect(r6.key).toBe('idle-capacity:gate-pool@2026-11-29T10:08:00.000Z');
  });

  test('E slope: fires on upward rate crossing threshold, ignores flat/downward, re-arms after recovery', async () => {
    const p = parsePredicate({
      kind: 'slope',
      name: 'err-rate',
      series: { json: 'metrics', field: 'errors' },
      direction: 'up',
      threshold: 2, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      max_gap_min: 15, // 출처: 내부 문서 `GRAPH-SCHEDULER`
    });
    const memo: Record<string, unknown> = {};
    const step = async (time: string, errors?: number) => {
      at(`2026-11-29T${time}:00Z`);
      json = { metrics: { errors } };
      return evaluatePredicate(p, probes, { expand: s => s, sinceIso: '', memo });
    };
    expect((await step('11:00', 10)).met).toBe(false); // baseline
    expect((await step('11:05', 15)).met).toBe(false); // 1/min < 2
    const spike = await step('11:10', 30); // 3/min >= 2
    expect(spike.met).toBe(true);
    expect(spike.key).toBe('slope:err-rate@2026-11-29T11:10:00.000Z');
    const cont = await step('11:12', 36); // 3/min continues same episode
    expect(cont.met).toBe(true);
    expect(cont.key).toBe(spike.key);
    expect((await step('11:14', 36)).met).toBe(false); // flat clears episode
    const spike2 = await step('11:16', 44); // 4/min -> new episode
    expect(spike2.met).toBe(true);
    expect(spike2.key).toBe('slope:err-rate@2026-11-29T11:16:00.000Z');
  });

  test('F relate-changed: baseline silent, fires once per source digest change and names dependents', async () => {
    const p = parsePredicate({
      kind: 'relate-changed',
      name: 'cadence-policy',
      sources: [{ json: 'pol', field: 'version' }],
      dependents: ['release-rocket', 'release-graph'],
    });
    const memo: Record<string, unknown> = {};
    const step = async (time: string, version: string) => {
      at(`2026-11-29T${time}:00Z`);
      json = { pol: { version } };
      return evaluatePredicate(p, probes, { expand: s => s, sinceIso: '', memo });
    };
    expect((await step('12:00', 'v1')).met).toBe(false); // baseline
    expect((await step('12:02', 'v1')).met).toBe(false); // unchanged
    const changed = await step('12:04', 'v2');
    expect(changed.met).toBe(true);
    expect(changed.evidence).toContain('release-rocket, release-graph');
    expect((await step('12:06', 'v2')).met).toBe(false); // unchanged after change
  });

  test('G presence: classifies active vs sleeping vs away in KST and fails closed on unknown', async () => {
    const p = parsePredicate({
      kind: 'presence',
      name: 'owner',
      source: { json: 'owner', field: 'lastActiveAt' },
      active_within_min: 30, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      sleep_hours_kst: [23, 7], // 출처: 내부 문서 `GRAPH-SCHEDULER`
      expect: 'sleeping',
    });
    const memo: Record<string, unknown> = {};
    // 2026-11-29T16:00Z = 2026-11-30 01:00 KST (inside sleep window [23, 7])
    at('2026-11-29T16:00:00Z');
    json = { owner: { lastActiveAt: '2026-11-29T15:50:00Z' } }; // active 10m ago
    expect((await evaluatePredicate(p, probes, { expand: s => s, sinceIso: '', memo })).met).toBe(false);

    at('2026-11-29T16:30:00Z'); // 40m since activity & 01:30 KST -> sleeping
    const asleep = await evaluatePredicate(p, probes, { expand: s => s, sinceIso: '', memo });
    expect(asleep.met).toBe(true);
    expect(asleep.key).toBe('presence:owner:sleeping@2026-11-29T16:30:00.000Z');

    // Zone-less timestamp -> unknown (fail-closed, never sleeping)
    json = { owner: { lastActiveAt: '2026-11-29 15:50:00' } };
    const unk = await evaluatePredicate(p, probes, { expand: s => s, sinceIso: '', memo });
    expect(unk.met).toBe(false);
    expect(unk.unknown).toBe(true);
  });

  test('rejects invalid D/E/F/G predicate declarations', () => {
    expect(() => parsePredicate({ kind: 'idle-capacity', load: { json: 'a', field: 'l' }, max_load: -1, queue: { json: 'a', field: 'q' }, min_queue: 1 })).toThrow();
    expect(() => parsePredicate({ kind: 'slope', series: { json: 'a', field: 'v' }, direction: 'sideways', threshold: 1 })).toThrow();
    expect(() => parsePredicate({ kind: 'relate-changed', sources: [], dependents: ['a'] })).toThrow();
    expect(() => parsePredicate({ kind: 'presence', source: { file: '/x' }, expect: 'unknown' })).toThrow();
    expect(() => parsePredicate({ kind: 'presence', source: { file: '/x' }, sleep_hours_kst: [5, 5], expect: 'sleeping' })).toThrow();
  });
});
