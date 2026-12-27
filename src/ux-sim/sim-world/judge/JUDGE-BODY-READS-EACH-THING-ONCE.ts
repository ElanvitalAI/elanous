// Real judge tick and its round readers. The board, landings and changes are synthetic;
// the decision, snapshot checks, conductor read and scene lookup are shipped code.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { roundBoardReader, roundConductorReader } from '../../../kit/judge-queue/round-readers.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { sceneImportsTarget, sceneReadCache } from '../../../kit/principles-lint/core-edge-proof.js';
import { DEFAULT_SIM_POLICY } from '../../../kit/requirement-judge/sim-evidence-policy.js';
import { roundSimSummaries } from '../../../kit/requirement-judge/sim-evidence-receipts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'JUDGE-BODY-READS-EACH-THING-ONCE';
const at = '2026-12-24T00:00:00.000Z';
const rootRepo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'One round reads unchanged sources once and checks changes at signing', async run(ctx) {
  const root = join(ctx.universeRoot, `round-${ctx.engine}-${ctx.seed}`);
  const failures: string[] = [];
  const check = (ok: unknown, why: string) => { if (!ok) failures.push(why); };
  try {
    mkdirSync(join(root, 'release'), { recursive: true });
    mkdirSync(join(root, 'conductor'), { recursive: true });
    mkdirSync(join(root, 'results', 'sim-world'), { recursive: true });
    const db = join(root, 'release/features.sqlite'), ledger = join(root, 'conductor/ledger.json');
    writeFileSync(db, 'board'); writeFileSync(ledger, JSON.stringify({ goals: {} }));
    const board: ChecklistItem[] = Array.from({ length: 40 }, (_, i) => ({ id: `CELL-${i + 1}`, title: `Cell ${i + 1}`, status: 'yellow',
      evidence: `#${50000 + i}`, updatedAt: at, updatedBy: 'scene' }));
    let boardReads = 0, ledgerReads = 0;
    const boardReader = roundBoardReader('0.4.27', root, () => { boardReads++; return { version: '0.4.27', released: '', dev: '', history: [], items: board.map(row => ({ ...row })) }; });
    const conductor = roundConductorReader(join(root, 'conductor'), d => { ledgerReads++; return readLedger(d); });
    const summaries = roundSimSummaries({ ...DEFAULT_SIM_POLICY, roots: [join(root, 'results')] });
    const scenes = sceneReadCache();
    const proofs = [
      { kind: 'sim', ref: 'judge/JUDGE-READS-EDGE-RULING', status: 'exists' },
      { kind: 'sim', ref: 'supervisors/CELL-DOOR-NO-KIND-MEANS-CODE', status: 'exists' },
      { kind: 'sim', ref: 'graph/WEAVE-SHIPPED-ALL-INSTALL', status: 'exists' },
    ] as const;
    const target = ['src/judge-butler/body.ts'];
    const facts = new Map<number, PrFacts>();
    for (let i = 0; i < 40; i++) {
      const pr = 50000 + i, head = pr.toString(16).padStart(40, 'a');
      facts.set(pr, { pr, merged: true, landedHead: head, files: ['src/example.ts'], securityFindings: [],
        binding: { declared: [board[i]!.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: i % 2 ? null : { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-scene`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 } });
    }
    const planned = boardReader();
    const firstSummary = summaries();
    for (let i = 0; i < 40; i++) {
      boardReader(); conductor();
      check(summaries() === firstSummary, 'unchanged result folders were listed again');
      sceneImportsTarget(proofs[i % 3]!, target, rootRepo, scenes);
    }
    check(boardReads === 1, `board was read ${boardReads} times`);
    check(ledgerReads === 1, `ledger was read ${ledgerReads} times`);
    check(scenes.expect.size === 1 && scenes.sources.size === 3, `scene sources were not retained: ${scenes.expect.size}/${scenes.sources.size}`);
    const runId = '123-aaaaaaaaaaaa-new';
    mkdirSync(join(root, 'results/sim-world', runId));
    writeFileSync(join(root, 'results/sim-world', runId, 'summary.json'), JSON.stringify({ scenarios: [] }));
    check(summaries().some(row => row.runId === runId), 'a new result was not seen');
    rmSync(ledger); conductor(); conductor();
    check(ledgerReads === 3, 'unknown ledger revision reused an old read');
    writeFileSync(ledger, JSON.stringify({ goals: {} }));

    const run = async (changed: boolean, name: string) => {
      const rows = board.map(row => ({ ...row }));
      let applied = false;
      const ports: ButlerPorts = { memory: fileMemory(join(root, name)), merged: new Set(facts.keys()),
        readCell: id => {
          if (changed && !applied && id === 'CELL-1') {
            applied = true;
            rows[0] = { ...rows[0]!, status: 'red' };
            board[0] = rows[0]!; writeFileSync(`${db}-wal`, 'changed after planning');
          }
          const source = changed ? boardReader() : rows;
          return source.find(row => row.id === id) ?? null;
        },
        freshFacts: cell => { conductor(); summaries(); return new Map([...facts].filter(([pr]) => cell.evidence?.includes(`#${pr}`))); },
        sign: (id, evidence, _expected, attribution, commit) => commit(() => { const row = rows.find(r => r.id === id)!; row.status = 'green'; row.evidence = evidence; row.updatedBy = attribution.decidedBy; if (changed) { const index = board.findIndex(r => r.id === id); board[index] = { ...row }; writeFileSync(`${db}-wal`, `signature ${id}`); } }),
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
      const view: ButlerView = { now: new Date(at), version: '0.4.27', cells: planned, prFacts: facts, holds: [], blocks: [], hands: [] };
      return runTick(view, ports);
    };
    const baseline = await run(false, 'baseline');
    const repeat = await run(false, 'repeat');
    const verdicts = (report: typeof baseline) => ({ signed: [...report.signed].sort(),
      refused: [...report.notSigned, ...report.signRefused].map(row => ({ cell: row.cell, why: row.why })).sort((a, b) => a.cell.localeCompare(b.cell)) });
    check(JSON.stringify(verdicts(baseline)) === JSON.stringify(verdicts(repeat)), 'an unchanged repeat changed signatures or refusal reasons');
    const changed = await run(true, 'changed');
    check(baseline.signed.includes('CELL-1'), 'baseline did not sign CELL-1');
    check(!changed.signed.includes('CELL-1'), 'signed a cell changed to red after planning');
    check(baseline.notSigned.length + baseline.signRefused.length > 0, 'fixture did not exercise refusals');
    ctx.recorder.event('judge-round.result', { signed: baseline.signed.length, refused: baseline.notSigned.length + baseline.signRefused.length, boardReads, ledgerReads });
    return failures.length ? simWorldFailure(failures.join(' / ')) : { ok: true };
  } catch (error) { return simWorldFailure(String(error)); }
  finally { rmSync(root, { recursive: true, force: true }); }
} }];
