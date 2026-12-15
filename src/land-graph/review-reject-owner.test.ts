import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendReceiptRow, readReceiptPrCard } from '../kit/receipt/index.js';
import { contractFromGoal } from '../kit/goal-contract/index.js';
import { testFileGap } from '../kit/goal-contract/test-file-gap.js';
import { parseGoalsText } from '../cli/fleet-cli.js';
import type { PrInfo } from './land-graph.js';
import { decideOwner, focusedTests, loadRepairOwnerPolicy, parseRepairOwnerPolicy, repairGoalRow, repairOwnerHandlers, repairOwnerLine, type CoreRepair, type OwnerFacts, type OwnerOutcome, type RepairCardRow, type RepairOwnerPorts, type RepairStage } from './review-reject-owner.js';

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
    expect(decideOwner(facts({}, { headRef: 'OP/x', title: '[OP] CELL-X — y' }, 90), policy, now)).toMatchObject({ kind: 'assign', cls: 'op' });
    expect(decideOwner(facts({}, { headRef: 'misc-branch', title: '[OP] CELL-X — y' }, 90), policy, now).kind).toBe('assign');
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
  async function run(o: { gate: 'green' | 'yellow'; failWrites?: readonly string[]; launchOk?: boolean; rows?: RepairCardRow[] }) {
    const dir = mkdtempSync(join(tmpdir(), 'rro-act-'));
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
      launch: (_argv, goalsFile) => { launches.push(goalsFile); return o.launchOk === false ? { ok: false, detail: 'sim: no slot' } : { ok: true, pid: 77 }; },
      close: async () => true,
    };
    try {
      const h = repairOwnerHandlers({ ports, stateRoot: dir, now: () => now, repairs: () => [repair], owners });
      const ctx = {} as Parameters<typeof h[string]>[0];
      await h['review-reject-owner-plan']!(ctx);
      await h['review-reject-owner-act']!(ctx);
      return { rows: rows.map(r => r.status), launches: launches.length, owners: owners.map(x => x.status), rowsRef: rows };
    } finally { rmSync(dir, { recursive: true, force: true }); }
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
  test('a failed spawn writes launch-failed — not held, the next run decides the PR again', async () => {
    const first = await run({ gate: 'green', launchOk: false });
    expect(first).toMatchObject({ rows: ['launching', 'launch-failed'], launches: 1, owners: ['launch-failed'] });
    expect(await run({ gate: 'green', rows: first.rowsRef })).toMatchObject({ rows: ['launching', 'launch-failed', 'launching', 'launched'], launches: 1 });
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
    expect(decideOwner(facts({ pushedAt: new Date(now.getTime() - 10 * 60_000).toISOString() }, op, 120), policy, now).kind).toBe('alive');
    expect(decideOwner(facts({ pushedAt: new Date(now.getTime() - 200 * 60_000).toISOString() }, op, 120), policy, now).kind).toBe('assign');
    expect(decideOwner(facts({ pushedAt: null }, op, 120), policy, now).kind).toBe('assign');
  });
  test('E1: existingRequest folds duplicates into the oldest dir of that head · another head has none', async () => {
    const { existingRequest } = await import('./review-reject-owner.js');
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
    const root = mkdtempSync(join(tmpdir(), 'rro-req-'));
    try {
      for (const st of ['20261215045900', '20261215044900']) mkdirSync(join(root, policy.launch.dir, `rro-46601-aaaaaaaa-${st}`), { recursive: true });
      expect(existingRequest(root, policy, 46601, 'a'.repeat(40))).toEqual({ batch: 'rro-46601-aaaaaaaa-20261215044900', launched: false });
      writeFileSync(join(root, policy.launch.dir, 'rro-46601-aaaaaaaa-20261215045900', 'batch.log'), '');
      expect(existingRequest(root, policy, 46601, 'a'.repeat(40))?.launched).toBe(true);
      expect(existingRequest(root, policy, 46601, 'b'.repeat(40))).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
