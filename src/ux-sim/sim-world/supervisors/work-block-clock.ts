// SIM-WORLD supervisors · WORK-BLOCK-CLOCK (SUPPLY-UNBLOCK ①②③ · Claude OP 11-29 16:4x) — 16 hands sat on «일감 0» while
// ~240 open `eln work block` rows (no clock · TC 143 · JUD 15) kept their cells off the pool; work-next.jsonl skipped never
// named them, and 20 of OP's 39 blocks were «WIP-1 반환» sent through `work block`.
// Per seed (ctx.seed … ctx.seed+4) a seeded set of open blocks in a fresh state root, swept by the REAL syncBlockClock
// (kit/case-ledger underneath) with the SHIPPED clock (graphs/policies/work-pull.yaml), the REAL door view (liveBlockView over
// the universe's cell-blocks.jsonl) feeding the REAL workNext, and the REAL workBlock with the shipped kind policy:
//   C1 clock — tick 0: the 50-min block opens a case owned by the awaited coordinator (one notice) · the 100-min block is
//      released at once (resume row · one evidence line · case resolved) · the answered and the 30-min blocks get nothing
//      · tick +21m: the 50-min case climbs to OP once (no mail when OP already owns it) · the 30-min block (now 51) opens
//      · tick +46m: the first block (96) is released, its case resolved · the second (76) climbs
//   C2 door — a fresh block keeps its cell off the pull, named on the row «<cell> blocked-on <X> since <at>» · a block past
//      release_min no longer holds its cell: a hand claims it
//   C3 misuse — `--kind wip-return` / `not-mine` / `assign-check` → exit 2 with «eln work release <cell>», no write and no
//      mail · no kind → blocked as question · unknown kind → exit 2
//   C5 rows open since before the clock (days old): unanswered → released · answered ≥ release_min ago → closed · answered
//      30m ago → kept · a green / gone cell → closed — no case for the closed ones
//   C4 snapshot line — «open blocks 4: TC 2 · JUD 1 · OP 1 (≥45m old 3)»
// Expected values are literals or come from how the world was built (not from product code).
import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { blockKindRefusal, loadPullPolicy, type BlockClock } from '../../../kit/work-pull/index.js';
import { liveBlockView } from '../../../kit/work-pull/block-view.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { BLOCK_CLOCK_CASE_DOMAIN, blockCaseId, countOpenBlocks, openBlocksAllBoards, openBlocksLine, syncBlockClock, type BlockReleaseMeta, type OpenBlockIn } from '../../../fed-state/block-clock.js';
import { readCellBlockRows, workBlock, type CellBlockRow } from '../../../steward/space/cell-block.js';
import { buildResumeBlockRow, projectBlockQuestions, summarizeBlockQuestions } from '../../../kit/work-pull/block-question.js';
import { workNext, type BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const AT = Date.parse('2026-11-29T16:47:00.000Z');
const V = '9.9.9';
const MIN = 60_000;
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const ago = (min: number, from = AT): string => new Date(from - min * MIN).toISOString();
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// The world's ladder: OP = HQ · TC and JUD = coordinators under OP · HAND-* under TC, JUD-H-* under JUD.
const COORD = new Set(['OP', 'TC', 'JUD']);
const parentOf = (s: string): string => (s === 'OP' ? '' : COORD.has(s) ? 'OP' : s.startsWith('JUD-') ? 'JUD' : 'TC');
/** The owner the world expects: the awaited seat when it is a coordinator, else its coordinator. */
const expectedOwner = (on: string): string => (COORD.has(on) ? on : parentOf(on));

interface Mail { key: string; to: string; body: string }

function clockScene(seed: number, root: string, clock: BlockClock): SimWorldScenarioOutcome | Record<string, unknown> {
  const r = rng(seed);
  const awaited = ['TC', 'JUD', 'OP', 'HAND-Z', 'JUD-H-1'];
  const pick = () => awaited[Math.floor(r() * awaited.length)]!;
  const blocks: OpenBlockIn[] = [
    { version: V, cell: 'CLK-50', by: 'HAND-1', on: pick(), at: ago(50), reason: 'waits for the receipt rule', answered: false },
    { version: V, cell: 'CLK-30', by: 'HAND-2', on: pick(), at: ago(30), reason: 'waits for a decision', answered: false },
    { version: V, cell: 'CLK-100', by: 'HAND-3', on: pick(), at: ago(100), reason: 'waits for an approval', answered: false },
    { version: V, cell: 'CLK-ANS', by: 'HAND-4', on: pick(), at: ago(60), reason: 'answered already', answered: true },
  ];
  const mails: Mail[] = [];
  const released: string[] = [];
  const notes: Array<{ cell: string; line: string }> = [];
  const deps = (now: number) => ({
    stateRoot: root, now: new Date(now), clock,
    isCoordinator: (s: string) => COORD.has(s.toUpperCase()), coordinatorOf: (s: string) => parentOf(s.toUpperCase()) || null,
    post: (key: string, to: string, body: string) => { if (mails.some((m) => m.key === key)) return 1; mails.push({ key, to, body }); return mails.length; },
    release: (b: OpenBlockIn) => { released.push(b.cell); return true; },
    note: (b: OpenBlockIn, line: string) => { notes.push({ cell: b.cell, line }); return true; },
  });
  const live = (gone: readonly string[]) => blocks.filter((b) => !gone.includes(b.cell));
  // tick 0
  const t0 = syncBlockClock(blocks, deps(AT));
  if (!same(t0.opened, [blockCaseId(blocks[0]!)])) return fail('clock-open-wrong', `seed ${seed}: opened ${t0.opened.join(',')}`);
  if (!same(t0.released, [blockCaseId(blocks[2]!)]) || !same(released, ['CLK-100'])) return fail('clock-release-100', `seed ${seed}: released ${released.join(',')}`);
  const notice0 = mails.filter((m) => m.key.endsWith(':notice'));
  if (notice0.length !== 1 || notice0[0]!.to !== expectedOwner(blocks[0]!.on)) return fail('clock-notice-owner', `seed ${seed}: notices ${JSON.stringify(notice0.map((m) => m.to))} on ${blocks[0]!.on}`);
  const c50 = readCases(root, BLOCK_CLOCK_CASE_DOMAIN).find((c) => c.id === blockCaseId(blocks[0]!));
  if (!c50 || c50.owner !== expectedOwner(blocks[0]!.on) || c50.state !== 'detected') return fail('clock-case-owner', `seed ${seed}: ${JSON.stringify(c50)}`);
  const note100 = notes.find((n) => n.cell === 'CLK-100')?.line ?? '';
  const want100 = `[block-clock 2026-11-29T16:47Z] blocked-on ${blocks[2]!.on} since ${blocks[2]!.at} · 100m unanswered (≥90m) → released to the pool (parked by HAND-3)`;
  if (note100 !== want100) return fail('clock-note-line', `seed ${seed}: ${note100} ≠ ${want100}`);
  if (readCases(root, BLOCK_CLOCK_CASE_DOMAIN).find((c) => c.id === blockCaseId(blocks[2]!))?.state !== 'resolved') return fail('clock-release-case', `seed ${seed}: released case not resolved`);
  if (readCases(root, BLOCK_CLOCK_CASE_DOMAIN).some((c) => c.id === blockCaseId(blocks[3]!) || c.id === blockCaseId(blocks[1]!))) return fail('clock-case-noise', `seed ${seed}: answered/fresh block has a case`);
  // tick +21m
  const t1 = syncBlockClock(live(['CLK-100']), deps(AT + 21 * MIN));
  if (!same(t1.escalated, [blockCaseId(blocks[0]!)])) return fail('clock-escalate', `seed ${seed}: escalated ${t1.escalated.join(',')}`);
  if (!same(t1.opened, [blockCaseId(blocks[1]!)])) return fail('clock-open-late', `seed ${seed}: opened ${t1.opened.join(',')}`);
  const upMail = mails.filter((m) => m.key.endsWith(':escalated'));
  // BLOCK-CHURN-AT-DOOR ④ — the climb goes to the first ladder rung that is not the owner: an OP-owned case climbs to the
  // second rung (the shipped ladder's), never to OP itself.
  const wantTo = expectedOwner(blocks[0]!.on) === clock.escalateLadder[0] ? clock.escalateLadder[1] : clock.escalateLadder[0];
  if (upMail.length !== 1 || upMail[0]!.to !== wantTo) return fail('clock-escalate-mail', `seed ${seed}: climb mails ${JSON.stringify(upMail.map((m) => m.to))} (want [${wantTo}])`);
  // a repeat tick at the same minute writes nothing new
  const again = syncBlockClock(live(['CLK-100']), deps(AT + 21 * MIN));
  if (again.opened.length || again.escalated.length || again.released.length) return fail('clock-not-idempotent', `seed ${seed}: ${JSON.stringify(again)}`);
  // tick +46m
  const t2 = syncBlockClock(live(['CLK-100']), deps(AT + 46 * MIN));
  if (!same(t2.released, [blockCaseId(blocks[0]!)]) || !same(released, ['CLK-100', 'CLK-50'])) return fail('clock-release-50', `seed ${seed}: released ${released.join(',')}`);
  if (!same(t2.escalated, [blockCaseId(blocks[1]!)])) return fail('clock-escalate-late', `seed ${seed}: escalated ${t2.escalated.join(',')}`);
  if (readCases(root, BLOCK_CLOCK_CASE_DOMAIN).find((c) => c.id === blockCaseId(blocks[0]!))?.state !== 'resolved') return fail('clock-release-50-case', `seed ${seed}: case not resolved`);
  if (released.includes('CLK-ANS')) return fail('clock-answered-released', `seed ${seed}`);
  return { seed, on: blocks.map((b) => b.on), mails: mails.length };
}

/** C5 BLOCK-CLOCK-CLOSE-ANSWERED — rows that were open before the clock shipped (days old): unanswered → released with the
 *  evidence line · answered ≥ release_min ago → closed (no case · no line) · answered 30m ago → kept (re-offer window) ·
 *  a green cell / a cell gone from its board → closed. */
function oldRowsScene(seed: number, root: string, clock: BlockClock): SimWorldScenarioOutcome | Record<string, unknown> {
  const r = rng(seed ^ 0x01d);
  const days = 1 + Math.floor(r() * 3);
  const at = ago(days * 1440 + Math.floor(r() * 600));
  const blocks: OpenBlockIn[] = [
    { version: V, cell: 'OLD-SILENT', by: 'HAND-1', on: 'TC', at, reason: 'never answered', answered: false },
    { version: V, cell: 'OLD-ANSWERED', by: 'HAND-2', on: 'OP', at, answered: true, answeredAtMs: AT - (days * 1440 - 60) * MIN },
    { version: V, cell: 'OLD-JUST-ANSWERED', by: 'HAND-3', on: 'JUD', at, answered: true, answeredAtMs: AT - 30 * MIN },
    { version: V, cell: 'OLD-GREEN', by: 'HAND-4', on: 'TC', at, answered: false, cellClosed: true },
  ];
  const closedRows: Array<{ cell: string; reason: string }> = [];
  const notes: string[] = [];
  const res = syncBlockClock(blocks, {
    stateRoot: root, now: new Date(AT), clock, isCoordinator: (s) => COORD.has(s.toUpperCase()), coordinatorOf: (s) => parentOf(s.toUpperCase()) || null,
    post: () => 1, release: (b, reason) => { closedRows.push({ cell: b.cell, reason }); return true; }, note: (b) => { notes.push(b.cell); return true; },
  });
  const want = [{ cell: 'OLD-SILENT', reason: 'clock-release' }, { cell: 'OLD-ANSWERED', reason: 'answered-close' }, { cell: 'OLD-GREEN', reason: 'cell-closed' }];
  if (JSON.stringify([...closedRows].sort((a, b) => a.cell.localeCompare(b.cell))) !== JSON.stringify([...want].sort((a, b) => a.cell.localeCompare(b.cell))))
    return fail('old-rows-close', `seed ${seed}: ${JSON.stringify(closedRows)}`);
  if (!same(notes, ['OLD-SILENT'])) return fail('old-rows-note', `seed ${seed}: evidence lines on ${notes.join(',')}`);
  if (res.released.length !== 1 || res.closed.length !== 2) return fail('old-rows-counts', `seed ${seed}: released ${res.released.length} closed ${res.closed.length}`);
  const cases = readCases(root, BLOCK_CLOCK_CASE_DOMAIN);
  if (cases.some((c) => c.id.includes('OLD-ANSWERED') || c.id.includes('OLD-GREEN') || c.id.includes('OLD-JUST-ANSWERED'))) return fail('old-rows-case-noise', `seed ${seed}: ${cases.map((c) => c.id).join(',')}`);
  if (cases.find((c) => c.id.includes('OLD-SILENT'))?.state !== 'resolved') return fail('old-rows-silent-case', `seed ${seed}`);
  return { seed, days };
}

function doorScene(seed: number, root: string, clock: BlockClock): SimWorldScenarioOutcome | Record<string, unknown> {
  const r = rng(seed ^ 0x5eed);
  const fresh = 5 + Math.floor(r() * 30); // minutes · always < answer_min
  const old = 91 + Math.floor(r() * 300); // always ≥ release_min
  const cells: Map<string, BoardCell & { owner?: string }> = new Map([
    ['DOOR-FRESH', { id: 'DOOR-FRESH', title: 'fresh block', status: 'yellow', owner: 'TC', priority: 'P0', updatedAt: ago(400) }],
    ['DOOR-OLD', { id: 'DOOR-OLD', title: 'old block', status: 'yellow', owner: 'TC', priority: 'P1', updatedAt: ago(500) }],
  ]);
  const file = join(root, 'steward', 'cell-blocks.jsonl');
  mkdirSync(join(root, 'steward'), { recursive: true });
  const rows: CellBlockRow[] = [
    { op: 'block', at: ago(fresh), version: V, cell: 'DOOR-FRESH', by: 'HAND-1', on: 'JUD', reason: 'receipt verdict' },
    { op: 'block', at: ago(old), version: V, cell: 'DOOR-OLD', by: 'HAND-2', on: 'TC', reason: 'writer check' },
  ];
  for (const row of rows) appendFileSync(file, `${JSON.stringify(row)}\n`);
  const view = liveBlockView(V, { parentOf }, ['cell-touch'], root, clock);
  const ledger: Array<Record<string, unknown>> = [];
  const res = workNext('HAND-9', {
    now: () => AT, version: V, cells: () => [...cells.values()], scopeOf: (s) => parentOf(s) || s, lastActiveMs: () => undefined,
    isCoordinator: (s) => COORD.has(s), isJudge: () => false,
    blockOf: (c) => view.stateOf(c, 'HAND-9', AT),
    blockInfo: (c) => { const b = view.open.get(c.id); return b ? { on: b.on, by: b.by, at: b.at } : undefined; },
    swap: (id, input) => { const c = cells.get(id); if (!c) return { outcome: 'missing' }; if ((c.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' }; cells.set(id, { ...c, owner: input.to }); return { outcome: 'swapped' }; },
    record: (row) => ledger.push(row),
  });
  if (res.code !== 0 || res.cell.id !== 'DOOR-OLD') return fail('door-released-not-claimed', `seed ${seed}: code ${res.code} ${'cell' in res ? res.cell.id : res.line}`);
  const skipped = (ledger.at(-1)?.skipped as { blocked?: string[] } | undefined)?.blocked ?? [];
  const want = `DOOR-FRESH blocked-on JUD since ${ago(fresh)}`;
  if (!same(skipped, [want])) return fail('door-skipped-line', `seed ${seed}: ${JSON.stringify(skipped)} ≠ ${want}`);
  if (view.clockOf(cells.get('DOOR-OLD')!, AT) !== 'released' || view.clockOf(cells.get('DOOR-FRESH')!, AT) !== 'fresh') return fail('door-clock-stage', `seed ${seed}`);
  // control: the same door without a clock keeps the old block (the pre-clock board) → only exit 3 is possible
  const noClock = liveBlockView(V, { parentOf }, ['cell-touch'], root, null);
  if (noClock.stateOf(cells.get('DOOR-FRESH')!, 'HAND-9', AT) !== 'blocked' || noClock.stateOf({ id: 'DOOR-OLD' }, 'HAND-9', AT) !== 'blocked') return fail('door-control', `seed ${seed}: the control did not hold both`);
  return { seed, fresh, old };
}

function misuseScene(seed: number): SimWorldScenarioOutcome | Record<string, unknown> {
  const policy = loadPullPolicy();
  const cell = `MIS-${seed}`;
  const writes: string[] = [];
  const deps = {
    now: () => AT, version: V, scopeOf: (s: string) => parentOf(s) || s, blocks: () => [] as CellBlockRow[],
    cells: () => [{ id: cell, status: 'yellow', owner: 'HAND-1' }],
    swap: () => { writes.push('swap'); return { outcome: 'swapped' as const }; },
    mail: () => { writes.push('mail'); return 7; },
    record: (row: CellBlockRow) => { writes.push(`record:${row.kind}`); },
    refuseKind: (k: string, id: string) => blockKindRefusal(k, id, policy), defaultKind: policy.blockDefaultKind,
  };
  for (const kind of ['wip-return', 'not-mine', 'assign-check']) {
    const r = workBlock('HAND-1', cell, { on: 'TC', reason: 'WIP 1 — returning it', kind }, deps);
    if (r.code !== 2 || !r.line.includes(`eln work release ${cell}`)) return fail('misuse-not-refused', `seed ${seed} ${kind}: ${r.code} ${r.line}`);
  }
  if (writes.length) return fail('misuse-wrote', `seed ${seed}: ${writes.join(',')}`);
  const unknown = workBlock('HAND-1', cell, { on: 'TC', reason: 'x', kind: 'later' }, deps);
  if (unknown.code !== 2 || writes.length) return fail('misuse-unknown-kind', `seed ${seed}: ${unknown.code} ${unknown.line}`);
  const ok = workBlock('HAND-1', cell, { on: 'TC', reason: 'waits for the TC receipt rule' }, deps);
  if (ok.code !== 0 || !writes.includes('record:question')) return fail('misuse-default-kind', `seed ${seed}: ${ok.code} ${writes.join(',')}`);
  return { seed, writes: writes.length };
}

function lineScene(): SimWorldScenarioOutcome | null {
  const clock = loadPullPolicy().blockClock;
  const c = countOpenBlocks([{ on: 'TC', at: ago(50) }, { on: 'tc', at: ago(200) }, { on: 'JUD', at: ago(10) }, { on: 'OP', at: ago(46) }], AT, clock);
  const line = openBlocksLine(c);
  return line === 'open blocks 4: TC 2 · JUD 1 · OP 1 (≥45m old 3)' ? null : fail('snapshot-line', line);
}

/** C6 QA-BLOCK-QUESTION-STRUCTURED — unanswered · closed-answered · closed-unanswered · legacy unknown:
 *  structured cause · dependency target · decision owner match between ledger and query; re-run emits zero duplicates. */
function structuredQuestionScene(seed: number, root: string, clock: BlockClock): SimWorldScenarioOutcome | Record<string, unknown> {
  const file = join(root, 'steward', 'cell-blocks.jsonl');
  mkdirSync(join(root, 'steward'), { recursive: true });
  const writeRow = (row: CellBlockRow) => appendFileSync(file, `${JSON.stringify(row)}\n`);
  const makeBlock = (cell: string, minAgo: number, input: Parameters<typeof workBlock>[2]) => {
    const res = workBlock('HAND-1', cell, input, {
      now: () => AT - minAgo * MIN,
      version: V,
      cells: () => [{ id: cell, status: 'yellow', owner: 'HAND-1' }],
      scopeOf: (s) => parentOf(s) || s,
      blocks: () => readCellBlockRows(file),
      swap: () => ({ outcome: 'swapped' as const }),
      mail: () => 11,
      record: writeRow,
    });
    return res.code === 0;
  };

  if (!makeBlock('QA-UNANS', 50, { on: 'HAND-Z', reason: 'spec unclear', cause: 'spec-ambiguity', dependsOn: 'cell:SPEC-BASE', decisionOwner: 'TC' }))
    return fail('qa-block-write-unans', `seed ${seed}`);
  if (!makeBlock('QA-ANS-CLOSE', 120, { on: 'JUD', reason: 'needs receipt verdict', cause: 'receipt-verdict', dependsOn: 'pr:41200', decisionOwner: 'JUD' }))
    return fail('qa-block-write-ans', `seed ${seed}`);
  if (!makeBlock('QA-NOANS-CLOSE', 100, { on: 'OP', reason: 'upstream dependency', cause: 'dependency-wait', dependsOn: 'cell:DEP-9', decisionOwner: 'OP' }))
    return fail('qa-block-write-noans', `seed ${seed}`);
  // Legacy rows missing structured fields (and a legacy resume missing closeStatus)
  writeRow({ op: 'block', at: ago(20), version: V, cell: 'QA-LEGACY', by: 'HAND-2', on: 'TC', reason: 'legacy row' });
  writeRow({ op: 'block', at: ago(80), version: V, cell: 'QA-LEGACY-CLOSE', by: 'HAND-3', on: 'OP', reason: 'old block' });
  writeRow({ op: 'resume', at: ago(40), version: V, cell: 'QA-LEGACY-CLOSE', by: 'OP', on: 'OP', reason: 'manual-old' });

  const openBefore = openBlocksAllBoards(readCellBlockRows(file));
  const inputs: OpenBlockIn[] = openBefore.map((b) =>
    b.cell === 'QA-ANS-CLOSE'
      ? { ...b, answered: true, answeredAtMs: AT - 95 * MIN }
      : { ...b, answered: false },
  );
  const mails: Mail[] = [];
  const notes: string[] = [];
  const releaseCalls: Array<{ cell: string; reason: string; meta?: BlockReleaseMeta }> = [];
  const deps = {
    stateRoot: root,
    now: new Date(AT),
    clock,
    isCoordinator: (s: string) => COORD.has(s.toUpperCase()),
    coordinatorOf: (s: string) => parentOf(s.toUpperCase()) || null,
    post: (key: string, to: string, body: string) => {
      if (mails.some((m) => m.key === key)) return 1;
      mails.push({ key, to, body });
      return mails.length;
    },
    release: (b: OpenBlockIn, reason: string, meta?: BlockReleaseMeta) => {
      releaseCalls.push({ cell: b.cell, reason, ...(meta ? { meta } : {}) });
      writeRow(buildResumeBlockRow(b, {
        at: new Date(AT).toISOString(),
        by: clock.sender,
        reason,
        closeStatus: meta?.closeStatus ?? (reason === 'answered-close' || b.answered ? 'closed-answered' : 'closed-unanswered'),
      }));
      return true;
    },
    note: (b: OpenBlockIn) => { notes.push(b.cell); return true; },
  };

  const first = syncBlockClock(inputs, deps);
  if (first.opened.length !== 1 || first.closed.length !== 1 || first.released.length !== 1) {
    return fail('qa-clock-first', `seed ${seed}: ${JSON.stringify(first)}`);
  }
  // Case for QA-UNANS routed to decisionOwner TC even though on=HAND-Z
  const unansCase = readCases(root, BLOCK_CLOCK_CASE_DOMAIN).find((c) => c.id.includes('QA-UNANS'));
  if (!unansCase || unansCase.owner !== 'TC') return fail('qa-case-owner', `seed ${seed}: ${JSON.stringify(unansCase)}`);

  const ledgerRows = readCellBlockRows(file);
  const views = projectBlockQuestions(ledgerRows, { version: V });
  const byCell = new Map(views.map((v) => [v.cell, v] as const));

  const unans = byCell.get('QA-UNANS');
  if (!unans || unans.state !== 'unanswered' || unans.cause !== 'spec-ambiguity' || unans.dependsOn !== 'cell:SPEC-BASE' || unans.decisionOwner !== 'TC')
    return fail('qa-view-unans', `seed ${seed}: ${JSON.stringify(unans)}`);

  const ansClose = byCell.get('QA-ANS-CLOSE');
  const ansResume = [...ledgerRows].reverse().find((r) => r.op === 'resume' && r.cell === 'QA-ANS-CLOSE');
  if (!ansClose || ansClose.state !== 'closed-answered' || ansClose.cause !== 'receipt-verdict' || ansClose.dependsOn !== 'pr:41200' || ansClose.decisionOwner !== 'JUD'
    || ansResume?.closeStatus !== 'closed-answered' || ansResume?.cause !== 'receipt-verdict' || ansResume?.dependsOn !== 'pr:41200' || ansResume?.decisionOwner !== 'JUD')
    return fail('qa-view-ans-close', `seed ${seed}: view=${JSON.stringify(ansClose)} row=${JSON.stringify(ansResume)}`);

  const noAnsClose = byCell.get('QA-NOANS-CLOSE');
  const noAnsResume = [...ledgerRows].reverse().find((r) => r.op === 'resume' && r.cell === 'QA-NOANS-CLOSE');
  if (!noAnsClose || noAnsClose.state !== 'closed-unanswered' || noAnsClose.cause !== 'dependency-wait' || noAnsClose.dependsOn !== 'cell:DEP-9' || noAnsClose.decisionOwner !== 'OP'
    || noAnsResume?.closeStatus !== 'closed-unanswered' || noAnsResume?.cause !== 'dependency-wait' || noAnsResume?.dependsOn !== 'cell:DEP-9' || noAnsResume?.decisionOwner !== 'OP')
    return fail('qa-view-noans-close', `seed ${seed}: view=${JSON.stringify(noAnsClose)} row=${JSON.stringify(noAnsResume)}`);

  const legacy = byCell.get('QA-LEGACY');
  if (!legacy || legacy.state !== 'unanswered' || legacy.cause !== 'unknown' || legacy.dependsOn !== 'unknown' || legacy.decisionOwner !== 'unknown')
    return fail('qa-view-legacy', `seed ${seed}: ${JSON.stringify(legacy)}`);

  const legacyClose = byCell.get('QA-LEGACY-CLOSE');
  if (!legacyClose || legacyClose.state !== 'unknown' || legacyClose.cause !== 'unknown' || legacyClose.dependsOn !== 'unknown' || legacyClose.decisionOwner !== 'unknown')
    return fail('qa-view-legacy-close', `seed ${seed}: ${JSON.stringify(legacyClose)}`);

  const summary = summarizeBlockQuestions(ledgerRows, { version: V });
  if (summary.byState.unanswered !== 2 || summary.byState['closed-answered'] !== 1 || summary.byState['closed-unanswered'] !== 1 || summary.byState.unknown !== 1)
    return fail('qa-summary-states', `seed ${seed}: ${JSON.stringify(summary.byState)}`);

  // Re-run on re-read open blocks -> zero duplicate dispositions
  const rowCountBefore = ledgerRows.length;
  const openAfter = openBlocksAllBoards(ledgerRows).map((b) => ({ ...b, answered: false }));
  const rerun = syncBlockClock(openAfter, deps);
  if (rerun.opened.length || rerun.escalated.length || rerun.released.length || rerun.closed.length)
    return fail('qa-rerun-dup', `seed ${seed}: ${JSON.stringify(rerun)}`);
  if (readCellBlockRows(file).length !== rowCountBefore)
    return fail('qa-rerun-ledger-grew', `seed ${seed}: ${readCellBlockRows(file).length} != ${rowCountBefore}`);

  // Also verify direct in-memory re-run on already-released QA-NOANS-CLOSE does not re-release
  const directRerun = syncBlockClock(inputs.filter((b) => b.cell === 'QA-NOANS-CLOSE'), deps);
  if (directRerun.released.length || directRerun.opened.length)
    return fail('qa-direct-rerun-dup', `seed ${seed}: ${JSON.stringify(directRerun)}`);

  return { seed, states: summary.byState, rows: rowCountBefore };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const clock = loadPullPolicy().blockClock;
  if (!clock || clock.answerMin !== 45 || clock.escalateMin !== 65 || clock.releaseMin !== 90 || clock.escalateTo !== 'OP' || clock.escalateLadder.length < 2)
    return fail('policy-changed', `shipped block.clock ${JSON.stringify(clock)} — the scene's literal ages assume 45 / 65 / 90 → OP → a second rung`);
  const rows: Array<Record<string, unknown>> = [];
  for (let k = 0; k < 5; k++) {
    const seed = (ctx.seed + k) >>> 0;
    const base = join(ctx.universeRoot, `s${seed}`);
    const a = clockScene(seed, join(base, 'clock'), clock);
    if ('ok' in a && a.ok === false) return a as SimWorldScenarioOutcome;
    const b = doorScene(seed, join(base, 'door'), clock);
    if ('ok' in b && b.ok === false) return b as SimWorldScenarioOutcome;
    const o = oldRowsScene(seed, join(base, 'old'), clock);
    if ('ok' in o && o.ok === false) return o as SimWorldScenarioOutcome;
    const c = misuseScene(seed);
    if ('ok' in c && c.ok === false) return c as SimWorldScenarioOutcome;
    const q = structuredQuestionScene(seed, join(base, 'structured'), clock);
    if ('ok' in q && q.ok === false) return q as SimWorldScenarioOutcome;
    rows.push({ seed, clock: a, door: b, misuse: c, structured: q });
  }
  const l = lineScene();
  if (l) return l;
  const casesFile = join(ctx.universeRoot, `s${ctx.seed >>> 0}`, 'clock', 'cases', `${BLOCK_CLOCK_CASE_DOMAIN}.jsonl`);
  if (!existsSync(casesFile) || !readFileSync(casesFile, 'utf8').trim()) return fail('case-ledger-empty', casesFile);
  ctx.recorder.event('work-block-clock', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-WORK-BLOCK-CLOCK',
  title: 'an unanswered work block opens a case (awaited coordinator) → climbs to OP → is released to the pool at 2× · a return sent as a block is refused (eln work release) · blocked cells are named on the pull row',
  run,
}];
