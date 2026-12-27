// JUDGE-ASKED-CELL-SKIPS-UNMERGED-NUMBERS — A named yellow cell is judged on its merged pull requests only
// The event goes through decideReady with the view liveContext gives. Expected and observed are compared as literals.
import { join } from 'node:path';
import type { ButlerPorts, ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { decideReady, type Request } from '../../../kit/judge-queue/flow.js';
import { evidencePrRefs } from '../../../release-loop/green-triage.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'JUDGE-ASKED-CELL-SKIPS-UNMERGED-NUMBERS';
const MERGED = 50101, CLOSED = 50102, MAIL = 88001;
const HEAD = 'a'.repeat(40);
const NOW = '2026-12-26T00:00:00.000Z';

const fact = (pr: number, merged: boolean, receipt: boolean): PrFacts => ({
  pr, merged, landedHead: merged ? HEAD : null, files: [`src/cell-${pr}.ts`], securityFindings: [],
  binding: merged ? { declared: [CELL], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } : null,
  receipt: receipt ? { head: HEAD, dir: `PREGATE-GREEN/${pr}-${HEAD.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } : null,
});

interface Seen { readonly decided: boolean; readonly signed: readonly string[]; readonly asked: readonly number[]; readonly read: readonly string[] }

/** The view liveContext gives: one yellow cell, its facts, and the ports that name which numbers are merged. */
function liveContext(root: string, evidence: string, facts: ReadonlyMap<number, PrFacts>, merged: ReadonlySet<number>, pending: ReadonlySet<number>): { view: ButlerView; ports: ButlerPorts; seen: () => Seen } {
  const cell: CellIn = { id: CELL, status: 'yellow', owner: 'OP', title: 'Judge the named cell', doneCriterion: 'focused tests pass on the landed head', evidence };
  const signed: string[] = [], asked: number[] = [], read: string[] = [];
  const ports: ButlerPorts = {
    memory: fileMemory(root), merged, pendingFacts: pr => pending.has(pr),
    readCell: id => id === CELL ? cell : null,
    freshFacts(row) {
      // The receipt line below the filter: the numbers this read is asked for.
      const wanted = evidencePrRefs(row.evidence ?? '').filter(pr => merged.has(pr));
      asked.push(...wanted);
      for (const pr of wanted) read.push(view.prFacts.get(pr)?.landedHead ? `#${pr} read` : `#${pr} could not read`);
      return facts;
    },
    sign(id, _evidence, expected, _attribution, commit) { commit(() => { if (expected.status === 'yellow') signed.push(id); }); },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  };
  const view: ButlerView = { now: new Date(NOW), version: '0.4.29', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] };
  for (const pr of evidencePrRefs(evidence).filter(n => merged.has(n) && !view.prFacts.get(n)?.landedHead)) read.push(`#${pr} could not read`);
  return { view, ports, seen: () => ({ decided: signed.length > 0, signed, asked, read }) };
}

async function ask(root: string, evidence: string, facts: ReadonlyMap<number, PrFacts>, merged: ReadonlySet<number>, pending: ReadonlySet<number> = new Set()): Promise<Seen> {
  const live = liveContext(root, evidence, facts, merged, pending);
  const request: Request = { cell: CELL, demand: 1, event: { kind: 'facts', pr: MERGED, cell: CELL } };
  const report = await decideReady(request, live.view, live.ports);
  const seen = live.seen();
  return { decided: report !== undefined && seen.decided, signed: seen.signed, asked: seen.asked, read: seen.read };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'A named yellow cell is judged on its merged pull requests only',
    async run(ctx) {
      const root = join(ctx.universeRoot, `asked-${ctx.seed}`);
      const mixed = `#${MERGED} merged\n#${CLOSED} closed\nmail #${MAIL}`;
      const facts = new Map<number, PrFacts>([[MERGED, fact(MERGED, true, true)], [CLOSED, fact(CLOSED, false, false)]]);
      const judged = await ask(join(root, 'judged'), mixed, facts, new Set([MERGED]));
      // C1: the named cell is judged, and only on the merged pull request.
      const expectedJudged = { decided: true, signed: [CELL], asked: [MERGED, MERGED], read: [`#${MERGED} read`, `#${MERGED} read`] };
      if (JSON.stringify(judged) !== JSON.stringify(expectedJudged)) return simWorldFailure(`named cell was not judged on its merged pull request only: ${JSON.stringify(judged)}`);

      // U1: an evidence event for one merged pull request, one closed one and one mail number, and the cell gets its decision.
      const evidenceEvent: Request = { cell: CELL, demand: 1, event: { kind: 'evidence', cell: CELL } };
      const arrived = liveContext(join(root, 'evidence'), mixed, facts, new Set([MERGED]), new Set());
      const evidenceReport = await decideReady(evidenceEvent, arrived.view, arrived.ports);
      const evidenceSeen = arrived.seen();
      const named = evidencePrRefs(mixed);
      if (evidenceReport === undefined || !evidenceSeen.decided || named.length !== 3 || !named.includes(MERGED) || !named.includes(CLOSED) || !named.includes(MAIL) || evidenceSeen.asked.some(pr => pr !== MERGED)) return simWorldFailure(`evidence event did not decide the cell that names one merged pull request, one closed one and one mail number: ${JSON.stringify({ report: evidenceReport !== undefined, seen: evidenceSeen, named })}`);

      // E1: a merged pull request whose landed head is not read yet still stops the answer.
      const unreadFacts = new Map<number, PrFacts>([[MERGED, { ...fact(MERGED, true, true), landedHead: null, receipt: { head: 'b'.repeat(40), dir: `PREGATE-GREEN/${MERGED}-bbbbbbbbbbbb-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } }], [CLOSED, fact(CLOSED, false, false)]]);
      const unread = await ask(join(root, 'unread'), mixed, unreadFacts, new Set([MERGED]));
      if (unread.decided || unread.signed.length || !unread.read.includes(`#${MERGED} could not read`)) return simWorldFailure(`a merged pull request without facts was let through: ${JSON.stringify(unread)}`);

      // E1: a cell with no merged pull request gets no answer.
      const none = await ask(join(root, 'none'), `#${CLOSED} closed\nmail #${MAIL}`, new Map([[CLOSED, fact(CLOSED, false, false)]]), new Set());
      if (none.decided || none.signed.length || none.asked.length) return simWorldFailure(`a cell with no merged pull request got an answer: ${JSON.stringify(none)}`);

      // A merged pull request that has no receipt still stops the answer (the receipt line uses the same filter).
      const bare = new Map<number, PrFacts>([[MERGED, fact(MERGED, true, false)], [CLOSED, fact(CLOSED, false, false)]]);
      const noReceipt = await ask(join(root, 'receipt'), mixed, bare, new Set([MERGED]));
      if (noReceipt.decided || noReceipt.signed.length) return simWorldFailure(`a merged pull request without a receipt was let through: ${JSON.stringify(noReceipt)}`);

      ctx.recorder.event('judge.asked-cell', { seed: ctx.seed, signed: judged.signed, asked: judged.asked });
      return { ok: true };
    },
  },
];
