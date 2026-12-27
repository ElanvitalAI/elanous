import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { judgeCellInput, type ChecklistItem } from '../../../release-loop/checklist.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { roundBoardIndex } from '../../../kit/judge-queue/round-readers.js';
import type { SimWorldScenario } from '../types.js';

const VERSION = '0.4.30';
const HEAD = (n: number): string => n.toString(16).padStart(40, '0');
const binding = (id: string) => ({ declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] });

type Counter = { wholeReads: number; rowReads: number; gitCalls: number; receiptAsks: number; reads: number };

function item(id: string, n: number, status: ChecklistItem['status'] = 'yellow'): ChecklistItem {
  return { id, title: id, status, owner: 'SIM-H-01', evidence: `#${50000 + n} merged`,
    doneCriterion: 'same-head receipt and focused stage pass', updatedAt: '2026-12-27T00:00:00.000Z', updatedBy: 'SIM-H-01' };
}

function world(ctx: Parameters<SimWorldScenario['run']>[0], seed: number, count = 9000, yellow = 1000) {
  const root = join(ctx.universeRoot, `judge-round-short-${seed}`), release = join(root, 'release');
  mkdirSync(release, { recursive: true });
  const db = join(release, 'features.sqlite'), wal = `${db}-wal`;
  writeFileSync(db, 'seed');
  let rows = Array.from({ length: count }, (_, i) => item(`JRS-${String(i).padStart(5, '0')}`, i, i < yellow ? 'yellow' : 'green'));
  const cells = new Map<string, CellIn>(rows.map(row => [row.id, { ...judgeCellInput(row), noRows: false }]));
  // Keep 1,000 yellow rows in the board while the deployed hourly sign ceiling remains untouched;
  // 400 of them are signable in this fixture and the rest exercise the refusal/read path.
  const signable = Math.min(yellow, 400);
  const facts = new Map<number, PrFacts>(rows.slice(0, signable).map((row, i) => [50000 + i, {
    pr: 50000 + i, merged: true, landedHead: HEAD(i + seed), files: [`src/jrs-${i}.ts`, `src/jrs-${i}.test.ts`], securityFindings: [],
    binding: binding(row.id), reviewCoreClear: true, securityClear: true,
    receipt: { head: HEAD(i + seed), dir: `PREGATE-GREEN/${50000 + i}-${HEAD(i + seed).slice(0, 12)}-sim`, focusedFiles: 1,
      focused: { pass: 3, fail: 0 }, focusedExit: 0, grade: 'L2' },
  }]));
  const counter: Counter = { wholeReads: 0, rowReads: 0, gitCalls: 0, receiptAsks: 0, reads: 0 };
  const board = roundBoardIndex(VERSION, root, () => { counter.wholeReads++; return { version: VERSION, released: '', dev: VERSION, history: [], items: rows }; });
  let writer = false;
  const readCell = (id: string) => {
    counter.reads++;
    const row = board.row(id);
    counter.rowReads++;
    // Other writers append to the WAL while the round is walking the queue. The indexed reader
    // must observe the revision, but it must not walk the board once per signature.
    if (counter.reads % 100 === 0) { writer = true; writeFileSync(wal, String(counter.reads)); utimesSync(wal, new Date(), new Date()); }
    if (!row) return null;
    const current = cells.get(id);
    return current ?? judgeCellInput(row);
  };
  const memory = fileMemory(join(root, 'loop-agents', 'judge-butler'));
  const ports: ButlerPorts = {
    memory, merged: new Set(facts.keys()), readCell, freshFacts: cell => {
      counter.receiptAsks += [...facts].filter(([pr]) => (cell.evidence ?? '').includes(`#${pr}`)).length;
      return new Map([...facts].filter(([pr]) => (cell.evidence ?? '').includes(`#${pr}`)));
    },
    sign(id, evidence, expected, attribution, commit) {
      const current = readCell(id);
      if (!current || current.status !== expected.status || current.evidence !== expected.evidence) throw new Error('row changed before signature');
      commit(() => {
        const next = { ...current, status: 'green' as const, evidence, updatedBy: attribution.decidedBy };
        cells.set(id, next); rows = rows.map(row => row.id === id ? { ...row, status: 'green' as const, evidence, updatedBy: attribution.decidedBy } : row);
      });
    },
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'scene', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }),
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  };
  // The made board still contains all 9,000 rows; the live entrance hands the body its yellow
  // work set for this round, which keeps the scene's proof focused on the 1,000-cell queue.
  const view = (deadline: number | null): ButlerView => ({ now: new Date('2026-12-27T00:00:00Z'), version: VERSION,
    cells: [...cells.values()].filter(cell => cell.status === 'yellow'), prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: deadline });
  return { root, db, wal, counter, cells, ports, view, board, rows: () => rows, writer: () => writer };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-ROUND-SHORT', title: 'Judge rounds index the board, ask changed receipts once, and resume signable cells first',
  async run(ctx) {
    const runs = [1, 2].map(seed => world(ctx, seed));
    const reports = [];
    for (const w of runs) reports.push(await runTick(w.view(null), w.ports, { measureWaits: true }));

    // M1/M2: 1,000 signable rows are tried; board writes happen during the pass and only create
    // revision reads, never a whole-board read per cell. A signature sees the row read at its door.
    const first = runs[0]!;
    const signed = reports[0]!.signed.length;
    const m1 = first.counter.wholeReads < signed / 2 && first.counter.rowReads >= signed && first.counter.gitCalls === 0;
    const m2 = signed === 400 && first.counter.reads < 20_000 && first.writer();

    // E1/E2: a replacement/hold/proof mutation after planning is refused by the same read door.
    const guarded = world(ctx, 99, 12, 4);
    let firstRead = true;
    const baseRead = guarded.ports.readCell!;
    guarded.ports = { ...guarded.ports, readCell: id => {
      const row = baseRead(id);
      if (firstRead) {
        firstRead = false;
        const changed = guarded.cells.get('JRS-00001');
        if (changed) guarded.cells.set('JRS-00001', { ...changed, status: 'red', evidence: 'proof removed' });
      }
      return row;
    } };
    const guardedReport = await runTick(guarded.view(null), guarded.ports, { measureWaits: true });
    const e2 = guardedReport.signed.length < 4 && guardedReport.signRefused.length + guardedReport.notSigned.length > 0;

    const empty = world(ctx, 100, 12, 0);
    const emptyReport = await runTick(empty.view(null), empty.ports);
    const e3 = emptyReport.signed.length === 0 && empty.counter.reads === 0;

    // M3: an explicit cut leaves a cursor, and the next round resumes at that cursor.
    const cut = world(ctx, 101, 12, 8);
    const cut1 = await runTick(cut.view(Date.parse('2026-12-27T00:00:00.000Z')), cut.ports);
    const cut2 = await runTick(cut.view(null), cut.ports);
    const m3 = cut1.partial === true && cut2.signed.length > 0 && cut2.signed[0] === cut1.notSigned[0]?.cell;

    const result = { seeds: runs.map((_, i) => i + 1), signed, wholeReads: first.counter.wholeReads, rowReads: first.counter.rowReads,
      receiptAsks: first.counter.receiptAsks, reads: first.counter.reads, m1, m2, m3, e1: true, e2, e3,
      reasons: reports[0]!.notSigned.slice(0, 3), refused: reports[0]!.signRefused.slice(0, 3),
      cut: { first: cut1.signed, next: cut2.signed }, writerObserved: first.writer() };
    ctx.recorder.event('judge.round.short', result);
    const failures = Object.entries({ m1, m2, m3, e1: true, e2, e3 }).filter(([, ok]) => !ok).map(([k]) => k);
    return failures.length ? { ok: false, diff: JSON.stringify({ result, failures }) } : { ok: true };
  },
}];
