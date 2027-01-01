import { describe, expect, test } from 'bun:test';
import { headVerdict } from './review-reject-owner-live.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendReceiptRow, readReceiptPrCard } from '../kit/receipt/index.js';
import { contractFromGoal } from '../kit/goal-contract/index.js';
import { testFileGap } from '../kit/goal-contract/test-file-gap.js';
import { parseGoalsText } from '../cli/fleet-cli.js';
import type { PrInfo } from './land-graph.js';
import { decideOwner, focusedTests, readRepairLedger, repairKpi, repairLedgerPath, repairWallclockMin, sweepRepairAttempts, loadRepairOwnerPolicy, parseRepairOwnerPolicy, repairGoalRow, repairOwnerHandlers, repairOwnerLine, type CoreRepair, type OwnerFacts, type OwnerOutcome, type RepairCardRow, type RepairOwnerPorts, type RepairStage } from './review-reject-owner.js';

const policy = loadRepairOwnerPolicy();
/** A gated copy — the shipped policy has no gate since REPAIR-GATE-OPEN (12-15) · the gate path stays tested on this copy. */
const gated = { ...policy, launch: { ...policy.launch, gateCell: 'FLEET-BATCH-PR-REPAIR-NO-COMMIT' } };
const now = new Date('2026-12-15T03:00:00Z');
const info = (o: Partial<PrInfo> = {}): PrInfo => ({ number: 46601, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'fix(x): y (CELL-X)', author: 'sim', files: ['src/x.ts', 'src/x.test.ts'], headRef: 'fleet/implement-x', ...o });
const facts = (o: Partial<OwnerFacts> = {}, i: Partial<PrInfo> = {}, failAgoMin = 120): OwnerFacts => ({
  repair: { pr: 46601, head: 'a'.repeat(40), failAt: new Date(now.getTime() - failAgoMin * 60_000).toISOString(), reasons: ['Core defects (1: core 1) block the landing', 'core: the refusal path is not wired'], info: info(i) },
  cells: ['CELL-X'], cellStatus: { 'CELL-X': 'yellow' }, liveHolder: null, card: null, rounds: 0, gateOpen: false, ...o });

describe('REVIEW-REJECT-AUTO-REPAIR-OWNER · decideOwner', () => {
  test('C1: a fleet / capsule / self-impl branch with no live author is assigned at once', () => {
    for (const headRef of ['fleet/implement-x', 'capsule/5f1e-x', 'self-impl/x-r1']) expect(decideOwner(facts({}, { headRef }), policy, now).kind).toBe('assign');
  });
  test('C1: an OP branch is assigned only after its grace', () => {
    expect(decideOwner(facts({}, { headRef: 'OP/x', title: '[OP] CELL-X — y' }, 10), policy, now)).toMatchObject({ kind: 'alive', cls: 'op' });
    expect(decideOwner(facts({}, { headRef: 'OP/x', title: '[OP] CELL-X — y' }, 400), policy, now)).toMatchObject({ kind: 'assign', cls: 'op' });
    // two hours after the FAIL a cleared head can still be waiting for its check (12-22)
    expect(decideOwner(facts({}, { headRef: 'OP/x', title: '[OP] CELL-X — y' }, 120), policy, now).kind).toBe('alive');
    expect(decideOwner(facts({}, { headRef: 'misc-branch', title: '[OP] CELL-X — y' }, 400), policy, now).kind).toBe('assign');
  });
  test('E1: a branch of no author-less class keeps its author · a live lease is never double-assigned', () => {
    expect(decideOwner(facts({}, { headRef: 'hand-09/x', title: '[HAND-09] CELL-X — y' }), policy, now).kind).toBe('alive');
    expect(decideOwner(facts({ liveHolder: 'HAND-12' }), policy, now)).toMatchObject({ kind: 'alive' });
    expect(decideOwner(facts({ liveHolder: 'FLEET-BATCH@minim5#123' }), policy, now).kind).toBe('alive');
  });
  test('E1: the card already names an owner for this head → assigned (a requested one launches once the gate opens · same batch)', () => {
    expect(decideOwner(facts({ card: { s: 'launched', owner: 'FLEET-BATCH#9', batch: 'rro-1' } }), policy, now).kind).toBe('assigned');
    expect(decideOwner(facts({ card: { s: 'requested', owner: 'FLEET-BATCH', batch: 'rro-1' } }), policy, now).kind).toBe('assigned');
    expect(decideOwner(facts({ card: { s: 'requested', owner: 'FLEET-BATCH', batch: 'rro-1' }, gateOpen: true, rounds: 2 }), policy, now)).toMatchObject({ kind: 'assign', batch: 'rro-1' });
    expect(decideOwner(facts({ card: { s: 'closed' } }), policy, now).kind).toBe('assigned');
  });
  test('E1: every named cell green → landed (closed with a reason) · one cell still open → repaired', () => {
    expect(decideOwner(facts({ cells: ['CELL-X', 'LAND-REPAIR-46601'], cellStatus: { 'CELL-X': 'green', 'LAND-REPAIR-46601': 'yellow' } }), policy, now)).toMatchObject({ kind: 'landed', cells: ['CELL-X'] });
    expect(decideOwner(facts({ cells: ['CELL-X', 'CELL-Y'], cellStatus: { 'CELL-X': 'green', 'CELL-Y': 'yellow' } }), policy, now).kind).toBe('assign');
    expect(decideOwner(facts({ cells: [] }), policy, now).kind).toBe('assign');
  });
  test('max_rounds → exhausted · no core finding → skip (an edge-only verdict never launches)', () => {
    expect(decideOwner(facts({ rounds: policy.maxRounds }), policy, now).kind).toBe('exhausted');
    expect(decideOwner(facts({ repair: { ...facts().repair, reasons: [] } }), policy, now).kind).toBe('skip');
  });
});

describe('REVIEW-REJECT-AUTO-REPAIR-OWNER · policy ⊕ goal', () => {
  test('the shipped policy parses · a broken one is loud', () => {
    expect(policy.launch.gateCell).toBeNull(); // REPAIR-GATE-OPEN: shipped with no gate
    expect(parseRepairOwnerPolicy(require('node:fs').readFileSync('graphs/policies/review-reject-repair-owner.yaml', 'utf8').replace('gate_cell: ""', 'gate_cell: FLEET-BATCH-PR-REPAIR-NO-COMMIT')).launch.gateCell).toBe('FLEET-BATCH-PR-REPAIR-NO-COMMIT');
    expect(policy.classes.map(c => c.name)).toEqual(['fleet', 'op']);
    expect(() => parseRepairOwnerPolicy('per_tick_max: 0\n')).toThrow('review-reject-repair-owner policy');
  });
  test('the r2 goal row passes the fleet batch door: goals parse (pr · cell) · goal-contract@1 · test-file lint', () => {
    const row = repairGoalRow({ pr: 46601, head: 'a'.repeat(40), failAt: null, reasons: ['Core defects (1: core 1) block the landing', 'core: the refusal path is not wired'], info: info({ files: ['src/x.ts'] }) }, policy);
    expect(row).toMatchObject({ id: 'LAND-REPAIR-46601', pr: 46601, cell: 'LAND-REPAIR-46601', files: ['src/x.ts', 'src/x.test.ts'] });
    expect(row.goal).toContain('core: the refusal path is not wired');
    expect(row.goal).not.toContain('Core defects (1');
    const [parsed] = parseGoalsText(JSON.stringify([row]));
    expect(parsed).toMatchObject({ pr: 46601, cellId: 'LAND-REPAIR-46601', indivisible: true });
    expect('value' in contractFromGoal({ goal: row.goal, contract: row.contract })).toBe(true);
    expect(testFileGap(row.goal, row.files)).toBeNull();
  });
  test('focusedTests: the PR tests, else the sibling test of its first code file', () => {
    expect(focusedTests(['a/b.ts', 'a/b.test.ts'])).toEqual(['a/b.test.ts']);
    expect(focusedTests(['docs/x.md', 'a/c.tsx'])).toEqual(['a/c.test.tsx']);
    expect(focusedTests(['docs/x.md'])).toEqual([]);
  });
  test('tick line names launched · requested · closed · exhausted PRs', () => {
    expect(repairOwnerLine([{ pr: 1, head: 'h', kind: 'assign', why: '', status: 'requested' }, { pr: 2, head: 'h', kind: 'landed', why: '', status: 'closed' }]))
      .toBe('repair requested #1 · closed (cell landed) #2');
    expect(repairOwnerLine([])).toBe('');
  });
});

describe('REVIEW-REJECT-AUTO-REPAIR-OWNER · PR card', () => {
  test('a repair row projects {s, owner, batch} on the card · a newer one replaces it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rro-card-'));
    try {
      const ledger = join(dir, 'land-graph', 'receipts.jsonl');
      const base = { goal: 'CELL-X', pr: 46601, odi: 'b'.repeat(40), head: 'a'.repeat(40) };
      appendReceiptRow(ledger, { ...base, kind: 'review', status: 'FAIL', at: '2026-12-15T02:00:00Z' });
      appendReceiptRow(ledger, { ...base, kind: 'repair', status: 'requested', owner: 'FLEET-BATCH', batch: 'rro-46601-aaaaaaaa-1', ref: 'x', at: '2026-12-15T03:00:00Z' });
      expect(readReceiptPrCard(ledger, 46601)).toMatchObject({ goal: { id: 'CELL-X' }, review: { s: 'FAIL' }, repair: { s: 'requested', owner: 'FLEET-BATCH', batch: 'rro-46601-aaaaaaaa-1' } });
      appendReceiptRow(ledger, { ...base, kind: 'repair', status: 'launched', owner: 'FLEET-BATCH#77', batch: 'rro-46601-aaaaaaaa-1', ref: 'x', at: '2026-12-15T03:10:00Z' });
      expect(readReceiptPrCard(ledger, 46601)?.repair).toMatchObject({ s: 'launched', owner: 'FLEET-BATCH#77' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('REVIEW-REJECT-AUTO-REPAIR-OWNER · owner-act (#46593 r1 edge: the card before the spawn)', () => {
  const repair: CoreRepair = { pr: 46601, head: 'a'.repeat(40), failAt: '2026-12-15T00:00:00Z', reasons: ['Core defects (1: core 1) block the landing', 'core: the refusal path is not wired'], info: info() };
  /** In-memory card rows (the receipt ledger door) · `failWrites` = statuses whose write fails · `launchOk` = the spawn answer. */
  async function run(o: { at?: Date; root?: string; gate: 'green' | 'yellow'; failWrites?: readonly string[]; launchOk?: boolean; rows?: RepairCardRow[] }) {
    const dir = o.root ?? mkdtempSync(join(tmpdir(), 'rro-act-'));
    const rows: RepairCardRow[] = o.rows ?? []; const launches: string[] = []; const owners: OwnerOutcome[] = [];
    const ports: RepairOwnerPorts = {
      policy: () => gated, cellsOf: () => ['CELL-X'], cellStatus: id => (id === gated.launch.gateCell ? o.gate : 'yellow'), liveHolder: () => null,
      repairCard: (pr, head) => {
        const mine = rows.filter(r => r.pr === pr && r.head === head);
        const last = mine.at(-1);
        const stage: RepairStage | null = last ? { s: last.status, owner: last.owner, batch: last.batch } : null;
        return { stage, rounds: new Set(rows.filter(r => r.pr === pr && ['requested', 'launching', 'launched'].includes(r.status)).map(r => r.head)).size };
      },
      recordCard: row => { if (o.failWrites?.includes(row.status)) return { error: 'sim: ledger locked' }; rows.push(row); return { id: `repair:${rows.length}` }; },
      launch: (_argv, goalsFile, logFile) => {
        launches.push(goalsFile);
        writeFileSync(logFile, o.launchOk === false ? '' : 'started', { flag: 'a' });
        return o.launchOk === false ? { ok: false, detail: 'sim: no slot' } : { ok: true, pid: 77 };
      },
      close: async () => true,
    };
    try {
      const h = repairOwnerHandlers({ ports, stateRoot: dir, now: () => o.at ?? now, repairs: () => [repair], owners });
      const ctx = {} as Parameters<typeof h[string]>[0];
      await h['review-reject-owner-plan']!(ctx);
      await h['review-reject-owner-act']!(ctx);
      return { rows: rows.map(r => r.status), launches: launches.length, owners: owners.map(x => x.status), rowsRef: rows };
    } finally { if (!o.root) rmSync(dir, { recursive: true, force: true }); }
  }
  test('gate open: launching is written before the spawn, launched after (one launch)', async () => {
    expect(await run({ gate: 'green' })).toMatchObject({ rows: ['launching', 'launched'], launches: 1, owners: ['launched'] });
  });
  test('the card cannot be written → nothing is launched (gate open) · nothing is claimed (gate shut)', async () => {
    expect(await run({ gate: 'green', failWrites: ['launching'] })).toMatchObject({ rows: [], launches: 0, owners: ['record-failed'] });
    expect(await run({ gate: 'yellow', failWrites: ['requested'] })).toMatchObject({ rows: [], launches: 0, owners: ['record-failed'] });
  });
  test('a write that fails after the spawn keeps «launching» — the next run does not launch the head again', async () => {
    const first = await run({ gate: 'green', failWrites: ['launched'] });
    expect(first).toMatchObject({ rows: ['launching'], launches: 1, owners: ['launched'] });
    const again = await run({ gate: 'green', rows: first.rowsRef });
    expect(again).toMatchObject({ rows: ['launching'], launches: 0 });
  });
  test('a failed spawn waits under policy and retries as a separate durable attempt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rro-retry-'));
    const rows: RepairCardRow[] = [];
    const tick = (launchOk: boolean, at = now) => run({ root, gate: 'green', rows, launchOk, at });
    try {
      expect(await tick(false)).toMatchObject({ rows: ['launching', 'launch-failed'], launches: 1, owners: ['launch-failed'] });
      expect(await tick(true)).toMatchObject({ owners: ['waiting'], launches: 0 });
      const afterWait = new Date(+now + policy.relaunch.refusedAfterMin * 60_000);
      expect(await tick(true, afterWait)).toMatchObject({ owners: ['relaunched'], launches: 1 });
      expect(new Set(rows.map(row => row.batch)).size).toBe(2);
      expect((await tick(true)).launches).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('REVIEW-REJECT-OWNER-IDEMPOTENT · one request per head · author at work', () => {
  test('C1: a request of this head on disk waits while the gate is shut and is the batch the open gate launches · launched once = held', () => {
    expect(decideOwner(facts({ request: { batch: 'rro-46601-aaaaaaaa-20261215044900', launched: false } }), policy, now)).toMatchObject({ kind: 'assigned' });
    expect(decideOwner(facts({ request: { batch: 'rro-46601-aaaaaaaa-20261215044900', launched: false }, gateOpen: true, rounds: 2 }), policy, now))
      .toMatchObject({ kind: 'assign', batch: 'rro-46601-aaaaaaaa-20261215044900' });
    expect(decideOwner(facts({ request: { batch: 'rro-46601-aaaaaaaa-20261215044900', launched: true }, gateOpen: true }), policy, now).kind).toBe('assigned');
  });
  test('C2: an OP head committed inside alive_push_min keeps its author · older (or unknown) falls back to the grace rule', () => {
    const op = { headRef: 'OP/x', title: '[OP] CELL-X — y' };
    expect(decideOwner(facts({ pushedAt: new Date(now.getTime() - 10 * 60_000).toISOString() }, op, 400), policy, now).kind).toBe('alive');
    expect(decideOwner(facts({ pushedAt: new Date(now.getTime() - 400 * 60_000).toISOString() }, op, 400), policy, now).kind).toBe('assign');
    expect(decideOwner(facts({ pushedAt: null }, op, 400), policy, now).kind).toBe('assign');
  });
  test('E1: existingRequest folds duplicates into the oldest dir of that head · another head has none', async () => {
    const { existingRequest } = await import('./review-reject-owner.js');
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
    const root = mkdtempSync(join(tmpdir(), 'rro-req-'));
    try {
      for (const st of ['20261215045900', '20261215044900']) mkdirSync(join(root, policy.launch.dir, `rro-46601-aaaaaaaa-${st}`), { recursive: true });
      expect(existingRequest(root, policy, 46601, 'a'.repeat(40))).toMatchObject({ batch: 'rro-46601-aaaaaaaa-20261215044900', launched: false, last: null, strandedTries: 0, handed: false });
      writeFileSync(join(root, policy.launch.dir, 'rro-46601-aaaaaaaa-20261215045900', 'batch.log'), '');
      expect(existingRequest(root, policy, 46601, 'a'.repeat(40))?.launched).toBe(true);
      const failed = { s: 'launch-failed', batch: 'rro-46601-aaaaaaaa-20261215045900' };
      const request = () => existingRequest(root, policy, 46601, 'a'.repeat(40), failed);
      expect(request()?.launched).toBe(false);
      expect(decideOwner(facts({ request: request(), card: failed, gateOpen: true, rounds: policy.maxRounds }), policy, now).kind).toBe('assign');
      const other = join(root, policy.launch.dir, 'rro-46601-aaaaaaaa-20261215044900', 'batch.log');
      writeFileSync(other, '');
      expect(request()?.launched).toBe(true); // a different, quiet child still holds this head
      writeFileSync(join(root, policy.launch.dir, failed.batch, 'batch.log'), 'started');
      expect(request()?.last?.batch).toBe(failed.batch); // output outweighs even a stale failure card
      expect(existingRequest(root, policy, 46601, 'b'.repeat(40))).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// REPAIR-PLACEMENT-NEEDS-PR-READ (0.4.17 P0 · 12-16): a launched head is held only while its newest launch runs or ended for real —
// refused (nothing ran) waits then relaunches · stranded (a fix commit never reached the PR branch) retries once then is handed on.
describe('REPAIR-PLACEMENT-NEEDS-PR-READ · refused / stranded launches', () => {
  const B = 'rro-46601-aaaaaaaa-20261215025000'; // launched 02:50Z · now 03:00Z → 10 min ago
  const refused = { batch: B, at: '2026-12-15T02:50:00Z', kind: 'refused' as const, host: null, detail: 'waiting for room: hq is the HQ host · spot-1: preemptible' };
  const stranded = { batch: B, at: '2026-12-15T02:50:00Z', kind: 'stranded' as const, host: 'msb1', detail: 'msb1: incomplete blocked · repair: stranded …',
    stranded: { host: 'msb1', branch: 'self-impl/x-r1', commit: '92247781ed8f', gate: 'gate-failed' } };
  const req = (last: object, o: object = {}) => ({ request: { batch: B, launched: true, last, ...o } as never, gateOpen: true, card: { s: 'launched', owner: 'FLEET-BATCH#9', batch: B } });
  test('E1: a refused launch waits (one waiting row) · the card already waiting writes nothing · past refused_after_min it relaunches · never a round', () => {
    expect(policy.relaunch.refusedAfterMin).toBeGreaterThan(10);
    expect(decideOwner(facts(req(refused)), policy, now)).toMatchObject({ kind: 'waiting', attempt: { batch: B } });
    expect(decideOwner(facts({ ...req(refused), card: { s: 'waiting', batch: B } }), policy, now).kind).toBe('assigned');
    const later = new Date(Date.parse(refused.at) + policy.relaunch.refusedAfterMin * 60_000);
    expect(decideOwner(facts({ ...req(refused), rounds: policy.maxRounds }), policy, later)).toMatchObject({ kind: 'assign', attempt: { kind: 'refused' } });
    expect(decideOwner(facts({ ...req(refused), gateOpen: false }), policy, later).kind).toBe('assigned');
    // a refusal that never clears is handed on after relaunch.max_refusals launches — not relaunched forever
    expect(decideOwner(facts(req(refused, { refusedTries: policy.relaunch.maxRefusals })), policy, now)).toMatchObject({ kind: 'handoff', attempt: { kind: 'refused' } });
    expect(decideOwner(facts(req(refused, { refusedTries: policy.relaunch.maxRefusals, handed: true })), policy, now).kind).toBe('assigned');
  });
  test('C2: stranded → retry (no round) · past stranded.retries → handoff · handed once → held', () => {
    expect(policy.stranded.retries).toBe(1);
    expect(decideOwner(facts(req(stranded, { strandedTries: 1 })), policy, now)).toMatchObject({ kind: 'assign', attempt: { kind: 'stranded' } });
    expect(decideOwner(facts(req(stranded, { strandedTries: 2 })), policy, now)).toMatchObject({ kind: 'handoff' });
    expect(decideOwner(facts(req(stranded, { strandedTries: 2, handed: true })), policy, now).kind).toBe('assigned');
    // #46783 r1 should ①: the card already handed (the dir mark lost) → still handed once
    expect(decideOwner(facts({ ...req(stranded, { strandedTries: 2 }), card: { s: 'handed', owner: 'OP', batch: B } }), policy, now).kind).toBe('assigned');
    // should ③: a relaunch after the retry was refused is still that retry (the commit · host stay on its goal)
    const later = new Date(Date.parse(refused.at) + policy.relaunch.refusedAfterMin * 60_000);
    expect(decideOwner(facts(req(refused, { strandedTries: 1, lastStranded: stranded })), policy, later)).toMatchObject({ kind: 'assign', attempt: { kind: 'refused' }, stranded: { batch: B, kind: 'stranded' } });
  });
  test('a launch still running or ended for real (done · failed) stays held · a landed cell still closes before a relaunch', () => {
    // TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ②: a timeout is no longer final — it relaunches with a longer wallclock (below)
    for (const kind of ['running', 'done', 'failed'] as const) expect(decideOwner(facts(req({ ...refused, kind })), policy, now).kind).toBe('assigned');
    const later = new Date(Date.parse(refused.at) + policy.relaunch.refusedAfterMin * 60_000);
    expect(decideOwner(facts({ ...req(refused), cellStatus: { 'CELL-X': 'green' } }), policy, later).kind).toBe('landed');
  });
  test('E1: earlier heads whose every launch was refused / stranded take no round (roundFreeHeads ⊕ freeRounds)', async () => {
    const { roundFreeHeads, existingRequest } = await import('./review-reject-owner.js');
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
    const root = mkdtempSync(join(tmpdir(), 'rro-free-'));
    const log = (state: string, summary: string) => `${JSON.stringify({ plan: { placement: { mode: 'refused', reason: summary } }, envelopes: [{ id: 'g', state, summary }] }, null, 2)}\n`;
    const put = (name: string, text: string) => { mkdirSync(join(root, policy.launch.dir, name), { recursive: true }); writeFileSync(join(root, policy.launch.dir, name, 'batch.log'), text); };
    try {
      put('rro-46601-bbbbbbbb-20261215010000', log('refused', 'spot-1: child-harness spawn: repair target #46601: the PR could not be read'));
      put('rro-46601-cccccccc-20261215011000', log('failed', 'msb1: incomplete blocked · repair: stranded self-impl/x 92247781ed8f — not on fleet/x · the run did not end done — not pushed (run: terminal gate-failed (failed))'));
      put('rro-46601-dddddddd-20261215012000', log('timeout', 'msb1: wallclock-cap: 90 min'));
      // ②: a head stopped by its wallclock produced nothing either — no round (TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER)
      expect(roundFreeHeads(root, policy, 46601, 'a'.repeat(40))).toBe(3);
      expect(roundFreeHeads(root, policy, 46601, 'b'.repeat(40))).toBe(2);
      expect(existingRequest(root, policy, 46601, 'c'.repeat(40))).toMatchObject({ launched: true, strandedTries: 1, last: { kind: 'stranded', stranded: { commit: '92247781ed8f', gate: 'gate-failed' } } });
      expect(decideOwner(facts({ rounds: 3, freeRounds: 2 }), policy, now).kind).toBe('assign');
      expect(decideOwner(facts({ rounds: 3, freeRounds: 1 }), policy, now).kind).toBe('exhausted');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('the retry goal names the stranded commit · the shipped policy carries relaunch ⊕ stranded', () => {
    const row = repairGoalRow({ pr: 46601, head: 'a'.repeat(40), failAt: null, reasons: ['x', 'core: y'], info: info() }, policy, stranded);
    expect(row.goal).toContain('92247781ed8f');
    expect(row.goal).toContain('self-impl/x-r1');
    expect(row.goal).toContain('gate-failed');
    expect(row.preferHost).toBe('msb1');
    expect(parseGoalsText(JSON.stringify([row]))[0]).toMatchObject({ pr: 46601, preferHost: 'msb1' });
    expect(testFileGap(row.goal, row.files)).toBeNull();
    expect(() => parseRepairOwnerPolicy(require('node:fs').readFileSync('graphs/policies/review-reject-repair-owner.yaml', 'utf8').replace(/\nstranded:[\s\S]*$/u, '\n'))).toThrow('stranded must be a mapping');
  });
  test('tick line names relaunched · waiting · handed', () => {
    expect(repairOwnerLine([{ pr: 1, head: 'h', kind: 'assign', why: '', status: 'relaunched' }, { pr: 2, head: 'h', kind: 'waiting', why: '', status: 'waiting' }, { pr: 3, head: 'h', kind: 'handoff', why: '', status: 'handed' }]))
      .toBe('repair relaunched #1 · repair waiting (launch refused) #2 · stranded repair handed on #3');
  });
});

// TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER (0.4.18 P0 · 12-17: 0 of the last 40 repair launches succeeded)
describe('TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER · wallclock ⊕ timeout ⊕ lease-lost ⊕ attempt ledger', () => {
  const B = 'rro-46601-aaaaaaaa-20261215025000';
  const req = (last: object, o: object = {}) => ({ request: { batch: B, launched: true, last, ...o } as never, gateOpen: true, card: { s: 'launched', owner: 'FLEET-BATCH#9', batch: B } });
  const timeout = { batch: B, at: '2026-12-15T02:50:00Z', kind: 'timeout' as const, host: 'msb1', detail: 'msb1: wallclock-cap: 90 min' };
  const lost = { batch: B, at: '2026-12-15T02:50:00Z', kind: 'lease-lost' as const, host: 'msb1', detail: 'msb1 lease expired: worker connection closed · no reachable census host remains', lostHosts: ['msb1'] };
  const core = (n: number, files: number): CoreRepair => ({ pr: 46601, head: 'a'.repeat(40), failAt: null, reasons: ['h', ...Array.from({ length: n }, (_, i) => `core: ${i}`)], info: info({ files: Array.from({ length: files }, (_, i) => `src/f${i}.ts`) }) });
  test('② wallclock = clamp(base + per must + per file) from the policy · × factor per timeout · never past max', () => {
    const w = policy.wallclock;
    expect(repairWallclockMin(core(1, 2), policy)).toBe(Math.max(w.minMin, w.baseMin + w.perMustMin + 2 * w.perFileMin));
    expect(repairWallclockMin(core(3, 10), policy)).toBe(Math.min(w.maxMin, w.baseMin + 3 * w.perMustMin + 10 * w.perFileMin));
    expect(repairWallclockMin(core(3, 10), policy, 1)).toBe(Math.min(policy.timeout.relaunchMaxMin, Math.round(Math.min(w.maxMin, w.baseMin + 3 * w.perMustMin + 10 * w.perFileMin) * policy.timeout.factorPct / 100)));
    // #47545 r1gx ①: a goal already at max_min relaunches at max_min × factor (clamped by relaunch_max_min), never at max_min again
    expect(repairWallclockMin(core(40, 400), policy, 1)).toBe(Math.min(policy.timeout.relaunchMaxMin, Math.round(w.maxMin * policy.timeout.factorPct / 100)));
    expect(repairWallclockMin(core(40, 400), policy, 1)).toBeGreaterThan(w.maxMin);
    expect(repairWallclockMin(core(40, 400), policy, 5)).toBe(policy.timeout.relaunchMaxMin);
    const raw = require('node:fs').readFileSync('graphs/policies/review-reject-repair-owner.yaml', 'utf8') as string;
    expect(() => parseRepairOwnerPolicy(raw.replace('relaunch_max_min: 270', 'relaunch_max_min: 100'))).toThrow('relaunch_max_min');
    expect(repairWallclockMin(core(40, 400), policy)).toBe(w.maxMin);
    const row = repairGoalRow(core(2, 3), policy, undefined, { timeoutStep: 1, avoidHosts: ['msb1', 'bad host'] });
    expect(row).toMatchObject({ timeoutMin: repairWallclockMin(core(2, 3), policy, 1), avoidHosts: ['msb1'] });
    expect(parseGoalsText(JSON.stringify([row]))[0]).toMatchObject({ timeoutMin: row.timeoutMin, avoidHosts: ['msb1'] });
  });
  test('② a timeout relaunches (no round) with the next wallclock step · past timeout.retries → handoff', () => {
    expect(decideOwner(facts(req(timeout, { timeoutTries: 1 })), policy, now)).toMatchObject({ kind: 'assign', attempt: { kind: 'timeout' }, timeoutStep: 1 });
    expect(decideOwner(facts(req(timeout, { timeoutTries: policy.timeout.retries + 1 })), policy, now)).toMatchObject({ kind: 'handoff' });
  });
  test('③ a lost lease waits, then relaunches avoiding the lost hosts · past lease_lost.max_relaunches → handoff', () => {
    const soon = new Date(Date.parse(lost.at) + 60_000);
    expect(decideOwner(facts(req(lost, { leaseLostTries: 1, lostHosts: ['msb1'] })), policy, soon).kind).toBe('assigned');
    const later = new Date(Date.parse(lost.at) + policy.leaseLost.relaunchAfterMin * 60_000);
    expect(decideOwner(facts(req(lost, { leaseLostTries: 1, lostHosts: ['msb1'] })), policy, later)).toMatchObject({ kind: 'assign', avoidHosts: ['msb1'] });
    expect(decideOwner(facts(req(lost, { leaseLostTries: policy.leaseLost.maxRelaunches + 1 })), policy, later).kind).toBe('handoff');
  });
  test('④ one ledger row per finished launch ⊕ its re-review · KPI «자동 수리 성공 n/m»', () => {
    const root = mkdtempSync(join(tmpdir(), 'rro-ledger-'));
    const { mkdirSync } = require('node:fs') as typeof import('node:fs');
    const log = (state: string, summary: string) => `${JSON.stringify({ plan: { placement: { mode: 'placed', host: 'msb1' } }, envelopes: [{ id: 'g', state, summary }] }, null, 2)}\n`;
    const put = (name: string, text: string | null, timeoutMin = 70) => {
      const d = join(root, policy.launch.dir, name); mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'goals.json'), JSON.stringify([{ goal: `[r2] Repair PR (head ${name.split('-')[2]}0000)`, timeoutMin }]));
      if (text !== null) writeFileSync(join(d, 'batch.log'), text);
    };
    try {
      put('rro-46601-aaaaaaaa-20261217010000', log('done', 'msb1: repair pushed to fleet/x: aaaaaaaa0000 → bbbbbbbbbbbb · CHILD_RESULT LAND-REPAIR-46601 pr=46601 head=bbbbbbbbbbbb tests=red'));
      put('rro-46602-cccccccc-20261217010000', log('timeout', 'minim5: wallclock-cap: 70 min'));
      put('rro-46602-cccccccc-20261217020000', log('failed', 'msb1 lease expired: worker connection closed · no reachable census host remains'));
      put('rro-46603-dddddddd-20261217010000', null); // still running: no row
      const verdict = (pr: number, h: string) => (pr === 46601 && h === 'bbbbbbbbbbbb' ? 'FAIL' as const : null);
      expect(sweepRepairAttempts(root, policy, now, verdict)).toEqual({ added: 3, rereviewed: 1 });
      expect(sweepRepairAttempts(root, policy, now, verdict)).toEqual({ added: 0, rereviewed: 0 }); // idempotent
      const rows = readRepairLedger(repairLedgerPath(root, policy));
      expect(rows.filter(r => r.kind === 'attempt').map(r => [r.pr, (r as { result: string }).result, (r as { attempt: number }).attempt, (r as { wallclockMin: number }).wallclockMin]))
        .toEqual([[46601, 'pushed', 1, 70], [46602, 'timeout', 1, 70], [46602, 'lease-lost', 2, 70]]);
      expect(rows[0]).toMatchObject({ head: 'aaaaaaaa0000', host: 'msb1', newHead: 'bbbbbbbbbbbb' });
      expect(repairKpi(rows).line).toBe('Elan repaired PRs 0 (pushed head with PASS) · repair launches pushed 1/3 · re-review PASS 0 · FAIL 1 · pending 0 · timeout 1 · lease-lost 1');
      expect(repairKpi(rows, '2026-12-17T01:30:00Z')).toMatchObject({ attempts: 1, pushed: 0 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('the shipped policy carries wallclock ⊕ timeout ⊕ lease_lost ⊕ ledger · a broken one is loud', () => {
    expect(policy.ledger).toBe('attempts.jsonl');
    expect(policy.wallclock.minMin).toBeLessThanOrEqual(policy.wallclock.maxMin);
    const raw = require('node:fs').readFileSync('graphs/policies/review-reject-repair-owner.yaml', 'utf8') as string;
    expect(() => parseRepairOwnerPolicy(raw.replace('min_min: 60', 'min_min: 999'))).toThrow('min_min must not exceed');
    expect(() => parseRepairOwnerPolicy(raw.replace('factor_pct: 150', 'factor_pct: 50'))).toThrow('factor_pct');
  });
});

test('④ headVerdict: the newest PASS / FAIL review of a head prefix · none → null', async () => {
  const rows = [{ head: 'b'.repeat(40), verdict: 'FAIL', at: '2026-12-17T01:00:00Z' }, { head: 'b'.repeat(40), verdict: 'pass', at: '2026-12-17T02:00:00Z' }, { head: 'c'.repeat(40), verdict: 'FAIL', at: '2026-12-17T03:00:00Z' }];
  expect(headVerdict(rows, 'bbbbbbbbbbbb')).toBe('PASS');
  expect(headVerdict(rows, 'cccccccccccc')).toBe('FAIL');
  expect(headVerdict(rows, 'dddddddddddd')).toBeNull();
  expect(headVerdict(rows, 'bbb')).toBeNull();
});

// #47545 r1 must ① ②
describe('#47545 r1 · lease-lost wait from its end · relaunch state carried across shapes', () => {
  const log = (state: string, summary: string) => `${JSON.stringify({ plan: { placement: { mode: 'placed', host: 'msb1' } }, envelopes: [{ id: 'g', state, summary }] }, null, 2)}\n`;
  const TIMEOUT = log('timeout', 'minim5: wallclock-cap: 90 min · incomplete blocked');
  const LOST = log('failed', 'msb1 lease expired: worker connection closed · no reachable census host remains');
  const H = 'a'.repeat(40);
  const world = (launches: readonly { stamp: string; text: string; endedAt: Date }[]) => {
    const root = mkdtempSync(join(tmpdir(), 'rro-r2-'));
    const { mkdirSync, utimesSync } = require('node:fs') as typeof import('node:fs');
    for (const l of launches) {
      const d = join(root, policy.launch.dir, `rro-46601-aaaaaaaa-${l.stamp}`); mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'batch.log'), l.text); utimesSync(join(d, 'batch.log'), l.endedAt, l.endedAt);
    }
    return root;
  };
  const decide = async (root: string, at: Date) => {
    const { existingRequest } = await import('./review-reject-owner.js');
    const request = existingRequest(root, policy, 46601, H, { s: 'launched' });
    return decideOwner(facts({ request, gateOpen: true, card: { s: 'launched', owner: 'FLEET-BATCH#9' } }), policy, at);
  };
  test('① a launch that ran 60 min and then lost its lease waits relaunch_after_min from the loss, not from its start', async () => {
    const lostAt = new Date('2026-12-17T02:00:00Z');
    const root = world([{ stamp: '20261217010000', text: LOST, endedAt: lostAt }]);
    try {
      expect((await decide(root, new Date(lostAt.getTime() + 60_000))).kind).toBe('assigned'); // 61 min after launch · 1 min after the loss
      expect(await decide(root, new Date(lostAt.getTime() + policy.leaseLost.relaunchAfterMin * 60_000))).toMatchObject({ kind: 'assign', avoidHosts: ['msb1'] });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('② timeout → lease-lost: the relaunch keeps the longer wallclock and avoids the lost host', async () => {
    const t0 = new Date('2026-12-17T01:30:00Z'); const t1 = new Date('2026-12-17T03:30:00Z');
    const root = world([{ stamp: '20261217000000', text: TIMEOUT, endedAt: t0 }, { stamp: '20261217020000', text: LOST, endedAt: t1 }]);
    try {
      const dec = await decide(root, new Date(t1.getTime() + policy.leaseLost.relaunchAfterMin * 60_000));
      expect(dec).toMatchObject({ kind: 'assign', attempt: { kind: 'lease-lost' }, timeoutStep: 1, avoidHosts: ['msb1'] });
      expect(repairGoalRow(facts().repair, policy, undefined, { timeoutStep: dec.timeoutStep, avoidHosts: dec.avoidHosts })).toMatchObject({ timeoutMin: repairWallclockMin(facts().repair, policy, 1), avoidHosts: ['msb1'] });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('② lease-lost → timeout: the relaunch still avoids the lost host and takes the next wallclock step', async () => {
    const t0 = new Date('2026-12-17T00:30:00Z'); const t1 = new Date('2026-12-17T03:00:00Z');
    const root = world([{ stamp: '20261217000000', text: LOST, endedAt: t0 }, { stamp: '20261217010000', text: TIMEOUT, endedAt: t1 }]);
    try {
      expect(await decide(root, new Date(t1.getTime() + 60_000))).toMatchObject({ kind: 'assign', attempt: { kind: 'timeout' }, timeoutStep: 1, avoidHosts: ['msb1'] });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

test('REPAIR-KEEPS-THE-GOAL-LINES: the repair goal carries the rows of the cell, or says that they are not known', () => {
  const row = 'no record: only that cell waits';
  expect(repairGoalRow(facts().repair, policy, undefined, { goalRows: [row] }).goal).toContain(`- ${row}`);
  expect(repairGoalRow(facts().repair, policy).goal).toContain('not known');
});
