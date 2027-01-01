// 12-28: for 11 hours the judge asked for no test run of a landed pull request. These requests stood behind the sign line, and the line used all the time. 159
// cells waited on receipts whose gate had stopped at a merge conflict. Real: the judge's round, the rule for a measurement on main, the memory on disk.
// Synthetic: the landings, the desk, the slow reads, the sign deadline.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { judgeCell, type CellIn, type PrFacts } from '../../../judge-butler/done-when.js';
import { judgeReceipt } from '../../../land-graph/judge-receipt.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'RECEIPTS-ASKED-BEFORE-THE-LINE', MAIN = 'f'.repeat(40), MAX = 2;
const file = 'src/kit/requirement-judge/contract-evidence.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'Test runs of landed pull requests are asked for before the sign line, a few per round', async run(ctx) {
  const failures: string[] = [], want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
  const root = mkdtempSync(join(ctx.universeRoot, 'receipts-first-')), asks: Array<{ pr: string; on: string }> = [], start = Math.floor(Date.now() / 60_000) * 60_000;
  // S = ready to be signed, slow to read · M = its gate stopped at a conflict with main · H = no receipt at the landed head · X = a money cell with a conflict.
  const rows = [...['S1', 'S2', 'S3', 'S4', 'S5', 'S6'].map((id, i) => ({ id, pr: 301 + i })), ...['M1', 'M2', 'M3', 'M4', 'M5'].map((id, i) => ({ id, pr: 401 + i })),
    ...['H1', 'H2', 'H3'].map((id, i) => ({ id, pr: 501 + i })), { id: 'X1', pr: 601 }].map(r => ({ ...r, head: String(r.pr).repeat(14).slice(0, 40) }));
  const cells = rows.map(({ id, pr }): CellIn => ({ id, title: id === 'X1' ? 'The payment is booked once' : `The lamp ${id} is lit`, status: 'yellow',
    evidence: `#${pr}\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0` }));
  const facts = new Map<number, PrFacts>(rows.map(({ id, pr, head }) => {
    const passed = { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' };
    return [pr, { pr, merged: true, landedHead: head, files: [file], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: id[0] === 'S' ? passed : id[0] === 'H' ? null : { ...passed, focused: null, focusedExit: null, mergeMainError: true } } as PrFacts];
  }));
  let t = start; // the round's clock: only a slow read moves it, so the machine that runs the scene does not matter
  const portsOf = (dir: string, facts: Map<number, PrFacts>, cells: readonly CellIn[]): ButlerPorts => ({ memory: fileMemory(join(root, dir)), merged: new Set(facts.keys()), readCell: (id: string) => cells.find(c => c.id === id)!,
      clockMs: () => t, freshFacts: () => { t += 700; return facts; }, // a git read on a loaded machine
      sign: () => {}, desk: { submit: (kind: string, params: Record<string, string>) => { if (kind === 'pregate-light') asks.push({ pr: params.pr!, on: params.on_main ?? 'head' }); return { key: `${kind}-${params.pr}`, reused: false, status: 'queued' }; }, collect: () => [] },
      expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null } as unknown as ButlerPorts);
  const round = (minute: number) => {
    t = start + minute * 60_000;
    return withPolicies({ receipt_ask_first_max: MAX }, () => runTick({ now: new Date(start + minute * 60_000), version: '9.9.9', main: MAIN, cells, prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: t + 2_000 }, portsOf('state', facts, cells)));
  };
  const count = (): readonly [number, number] => [asks.filter(a => a.on === 'head').length, asks.filter(a => a.on === MAIN).length], per: number[][] = [];
  let last: unknown;
  for (const minute of [0, 10, 20]) { const before = count(); last = await round(minute); const after = count(); per.push([after[0] - before[0], after[1] - before[1]]); }
  ctx.recorder.event('judge.receipts-first', { per, asks: asks.length });
  want('a few of each kind are asked for in every round, at the head and on main', [[2, 2], [1, 2], [0, 1]], per);
  want('every waiting pull request is asked for once', ['401', '402', '403', '404', '405', '501', '502', '503'], asks.map(a => a.pr).sort());
  want('a cell about money gets no measurement on main', false, asks.some(a => a.pr === '601'));
  want('the round tells what it asked for', { asked: 1, left: 0 }, (last as { receiptAsks?: unknown }).receiptAsks);
  // 12-29: the round of 05:51 held 60 requests, as many as its ceiling, and requests at the landed head are planned first. 67 landings that may be measured on main waited.
  // More requests at the head than the ceiling: the runs on main have their turn in the same round all the same.
  asks.length = 0; t = start;
  const many = [...Array.from({ length: 6 }, (_, i) => ({ id: `K${i + 1}`, pr: 701 + i })), { id: 'N1', pr: 801 }, { id: 'N2', pr: 802 }];
  const manyCells = many.map(({ id, pr }): CellIn => ({ ...cells[0]!, id, title: `The lamp ${id} is lit`, evidence: cells[0]!.evidence!.replaceAll('S1', id).replace('#301', `#${pr}`) }));
  const manyFacts = new Map<number, PrFacts>(many.map(({ id, pr }) => {
    const head = String(pr).repeat(14).slice(0, 40), model = facts.get(id[0] === 'K' ? 501 : 401)!;
    return [pr, { ...model, pr, landedHead: head, binding: { ...model.binding!, declared: [id] }, receipt: model.receipt && { ...model.receipt, head } }];
  }));
  await withPolicies({ receipt_ask_first_max: MAX, desk_submit_per_tick: 4 }, () => runTick({ now: new Date(start), version: '9.9.9', main: MAIN, cells: manyCells, prFacts: manyFacts, holds: [], blocks: [], hands: [], signDeadlineMs: t + 2_000 },
    portsOf('full', manyFacts, manyCells)));
  want('a full list at the head leaves the runs on main their turn, and the ceiling holds', { head: 2, main: ['801', '802'] },
    { head: asks.filter(a => a.on === 'head').length, main: asks.filter(a => a.on === MAIN).map(a => a.pr).sort() });
  // The refusal names the step the landing check stopped at.
  const why = (failed: string) => judgeCell(cells.find(c => c.id === 'M1')!, new Map([[401, { ...facts.get(401)!, receipt: judgeReceipt(401, { dir: root, head: facts.get(401)!.landedHead!, host: 'h', focused: [file], rawDir: '', focusedExit: null,
    red: { failed: [{ name: failed, exit: 1 }], failure: failed } } as unknown as Parameters<typeof judgeReceipt>[1], 'unreadable') }]])).why;
  want('a conflict is named', '#401 no test result: the landing check stopped at merge-main (the landed commit could not be merged with a later main)', why('merge-main'));
  want('another step is named', '#401 no test result: the landing check stopped at rules-and-ratchets', why('rules-and-ratchets'));
  return failures.length ? simWorldFailure(failures.join(' ')) : { ok: true };
} }];
