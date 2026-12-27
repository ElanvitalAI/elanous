import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { askHash, contractHash, proofsFile, writeProofRecord } from '../../../kit/cell-proof/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const start = Date.parse('2026-12-27T00:00:00Z');
const version = '0.4.7';
const scene = 'judge/JUDGE-SIGN-TIME-STARTS-AFTER-PLANNING';
const proof = { kind: 'sim', ref: scene, status: 'exists' } as const;

function recordProof(root: string, main: string, cell: string, pr: number, contract: GoalContract) {
  const at = new Date(start).toISOString();
  const sceneFiles = { 'src/ux-sim/sim-world/judge/judge-sign-time-starts-after-planning.ts': main };
  const product = 'src/judge-butler/body.ts';
  const ask = { v: 1, cell, version, contractHash: contractHash(contract), pr, commit: main, main, parent: main,
    scenes: [scene], reverted: [product], kept: [] } as const;
  const pass = { scene, green: true, crash: false, line: '', seconds: 1 };
  writeProofRecord(root, { ...ask, kind: 'proof', askHash: askHash(ask), at, sceneFiles, productFiles: { [product]: main },
    outcome: 'proved', cause: '', seconds: 3, with: [pass], onmain: [pass], without: [{ ...pass, green: false, line: 'Signing ran out of time' }] });
  writeProofRecord(root, { v: 1, kind: 'reading', cell, contractHash: ask.contractHash, proofCommit: main, at, sceneFiles, fu: [], verdict: 'enough',
    readers: ['one', 'two'].map(conversation => ({ brain: 'reader', conversation, verdict: 'enough', goal: { covers: 'whole', text: '' },
      rows: ['C1', 'E1', 'U1'].map(row => ({ row, seen: true, line: 'Signing ran out of time', hole: 'none', text: '' })) })) });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-TRIES-PROVEN-CELLS-FIRST',
  title: 'The judge finishes proven cells before spending the remaining time on other cells',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const main = gitAt(repo)(['rev-parse', 'HEAD']).stdout.trim();
    async function round(name: string, ordinary: number, proven: number, open = false) {
      const root = join(ctx.universeRoot, name);
      if (name === 'unreadable') mkdirSync(proofsFile(root), { recursive: true });
      const cells = new Map<string, CellIn>(), facts = new Map<number, PrFacts>();
      for (let i = 1; i <= ordinary + proven; i++) {
        const id = `TIME-${i}`, pr = 43000 + i;
        const contract: GoalContract | undefined = i <= ordinary ? undefined : {
          contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
          core: [{ id: 'C1', claim: `Sign after planning for #${pr}`, security4: 'none', proof }],
          edges: [{ id: 'E1', case: `Time ends for #${pr}`, expect: 'pinned', proof }],
          universe: [{ id: 'U1', universe: 'test', event: `Plan #${pr}`, proof }],
        };
        if (contract) recordProof(root, main, id, pr, contract);
        cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, contract });
        facts.set(pr, { pr, merged: true, landedHead: main, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [],
          binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          reviewCoreClear: !contract || !open, securityClear: true, receipt: contract ? null : {
            head: main, dir: `PREGATE-GREEN/${pr}-${main.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } });
      }
      let clock = start;
      const tried: string[] = [], signed: string[] = [];
      let signedBeforeOthers: number | undefined;
      const ports: ButlerPorts = {
        memory: fileMemory(root), cellReviewContext: { stateRoot: root, repo, main, undoRoot: () => root },
        merged: new Set(facts.keys()), clockMs: () => clock,
        readCell(id) {
          // Reading the next cell costs one second. Rechecking the same cell costs nothing.
          if (!tried.includes(id)) clock = start + tried.length * 1000;
          return cells.get(id) ?? null;
        },
        simSummaries: () => [], prSimSummaries: () => [],
        freshFacts(cell) {
          if (!tried.includes(cell.id)) {
            tried.push(cell.id);
            if (!cell.contract) signedBeforeOthers ??= signed.length;
          }
          // The earlier cells looked ready during planning. Their receipts no longer stand.
          const pr = Number(cell.evidence!.match(/#(\d+)/)![1]);
          return new Map([[pr, { ...facts.get(pr)!, receipt: null }]]);
        },
        sign(id, evidence, _expected, by, commit) {
          commit(() => {
            signed.push(id);
            cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: by.decidedBy });
          });
        },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      };
      const view: ButlerView = { now: new Date(start), version, cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [],
        signDeadlineMs: start + 5000 };
      const result = await runTick(view, ports);
      return { tried, signed, signedBeforeOthers, refused: result.signRefused, deferred: result.budget?.deferredSigns };
    }
    const short = await round('short', 40, 3);
    const review = await round('review', 2, 1, true);
    const none = await round('none', 3, 0);
    const unreadable = await round('unreadable', 3, 0);
    const ok = short.tried.length === 5 && short.deferred === 38 && short.signedBeforeOthers === 3 && short.signed.slice().sort().join() === 'TIME-41,TIME-42,TIME-43'
      && review.tried[0] === 'TIME-3' && !review.signed.length && review.refused.some(r => r.cell === 'TIME-3' && r.why.includes('review_core'))
      && [none, unreadable].every(r => r.tried.join() === 'TIME-1,TIME-2,TIME-3');
    const seen = { short, review, none, unreadable };
    ctx.recorder.event('judge.proven-first', seen);
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(seen) };
  },
}];
