// The PR numbers and follow-up IDs come from local landed commit subjects. Board text,
// PR bodies, proof records and review outcomes below are synthetic, not historical records.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { contractHash, writeProofRecord, type CellProof, type CellReading, type SceneResult } from '../../../kit/cell-proof/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { bindingOf } from '../../../land-graph/pr-binding.js';
import { bindsCell } from '../../../land-graph/cell-link.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REF = 'supervisors/LATER-REPAIR-COUNTS-FOR-THE-CELL-IT-SERVES';
const rows = [
  [56858, 'M5-UNION-SCALE-OUT-PACK', 'PROMISE-KEPT-M5-UNION-SCALE-OUT-PACK'],
  [57093, 'WORKTREE-DEPS-RECOVERY-GATE-DEAD-OWNER', 'FU-EDGE-WORKTREE-DEPS-RECOVERY-GATE-DEAD-OWNER-E2'],
  [57088, 'CELL-MEASURED-ON-ANY-SERVER', 'FU-EDGE-CELL-MEASURED-ON-ANY-SERVER-E1'],
  [56940, 'SCENES-LOOK-AT-THE-CORE-07', 'PROMISE-KEPT-SCENES-LOOK-AT-THE-CORE-07'],
  [56953, 'COST-CAP-NOTICE-CLOSES-AFTER-MIDNIGHT', 'PROMISE-KEPT-COST-CAP-NOTICE-CLOSES-AFTER-MIDNIGHT'],
  [57063, 'HANDS-OFF-ONE-FINISHER', 'PROMISE-KEPT-HANDS-OFF-ONE-FINISHER'],
  [57040, 'SUBAGENT-FED-KPI-SECTION', 'PROMISE-KEPT-SUBAGENT-FED-KPI-SECTION'],
] as const;
const proof = { kind: 'sim', ref: REF, status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'The landing is measured', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'An unrelated landing is refused', expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'A follow-up lands', proof }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LATER-REPAIR-COUNTS-FOR-THE-CELL-IT-SERVES', title: 'Follow-up landing counts for the cell it serves',
  async run(ctx) {
    const failures: string[] = [];
    const want = (label: string, expected: unknown, observed: unknown) => { if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
    try {
      const repo = join(ctx.universeRoot, 'repo'); mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status) throw new Error(r.stderr); return r.stdout.trim(); };
      git('init', '-q'); mkdirSync(join(repo, 'src/kit'), { recursive: true });
      writeFileSync(join(repo, 'src/kit/product.ts'), 'export const product = false;\n'); git('add', '.'); git('commit', '-qm', 'before'); const parent = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, 'src/kit/product.ts'), 'export const product = true;\n'); git('add', '.'); git('commit', '-qm', 'landing (#56858)'); const main = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', main);
      const board = rows.flatMap(([, id, follow]) => [{ id }, { id: follow, body: `Cells: ${id}` }]);
      const run = async (pr: number, id: string, follow: string, options: { open?: boolean; body?: string; missing?: boolean; merged?: boolean } = {}) => {
        const state = join(ctx.universeRoot, `state-${pr}-${options.open ? 'open' : options.missing ? 'missing' : options.merged === false ? 'unmerged' : 'normal'}`);
        const b = bindingOf(pr, { title: follow, body: `칸: ${follow}` }, { cells: options.missing ? board.filter(c => c.id !== follow) : options.body === undefined ? board : board.map(c => c.id === follow ? { ...c, body: options.body } : c) })!;
        const fact: PrFacts = { pr, merged: options.merged !== false, landedHead: main, files: ['src/kit/product.ts'], securityFindings: [], receipt: null, binding: b,
          reviewCoreClear: !options.open, reviewOpenCore: options.open ? ['open defect in product'] : [], securityClear: true };
        const facts = new Map([[pr, fact]]);
        const r = (green: boolean): SceneResult => ({ scene: REF, green, crash: false, line: green ? '' : 'C1 expected binding, observed refusal', seconds: 1 });
        const hash = contractHash(contract), sceneFiles = { 'scene.ts': 'one' };
        const measured: CellProof = { v: 1, kind: 'proof', cell: id, version: '9.9.9', contractHash: hash, pr, commit: main, parent, main, scenes: [REF], reverted: ['src/kit/product.ts'], kept: [],
          askHash: 'synthetic', outcome: 'proved', cause: '', with: [r(true)], without: [r(false)], onmain: [r(true)], seconds: 3, sceneFiles, productFiles: { 'src/kit/product.ts': 'one' } };
        const reading: CellReading = { v: 1, kind: 'reading', cell: id, contractHash: hash, proofCommit: main, sceneFiles, verdict: 'enough', fu: [], at: '2026-12-26T00:00:00Z', readers: [1, 2].map(n => ({ brain: 'reader', conversation: `reader-${n}`, verdict: 'enough', goal: { covers: 'whole', text: '' }, rows: ['C1', 'E1', 'U1'].map(row => ({ row, seen: true, line: 'checked', hole: 'none', text: '' })) })) };
        writeProofRecord(state, measured); writeProofRecord(state, reading);
        let cell: CellIn = { id, status: 'yellow', title: id, contract, evidence: `#${pr}` }; let signed = 0;
        const ports = { memory: fileMemory(state), cellReviewContext: { stateRoot: state, repo, main, undoRoot: () => state }, merged: new Set(options.merged === false ? [] : [pr]), freshFacts: () => facts,
          readCell: (which: string) => which === id ? cell : board.find(c => c.id === which) ?? null,
          sign: (_id: string, evidence: string, _expected: unknown, _by: unknown, write: (save: () => void) => void) => write(() => { signed++; cell = { ...cell, status: 'green', evidence }; }),
          expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, simSummaries: () => [], prSimSummaries: () => [], simSourceAt: () => null, doorHoldMs: 0,
          judgeCriterion: async () => { throw new Error('scene proof should not need criterion reader'); } } as unknown as ButlerPorts;
        const result = await runTick({ now: new Date('2026-12-26T00:00:00Z'), version: '9.9.9', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] } as unknown as ButlerView, ports);
        return { signed, bound: bindsCell(b, id).ok, why: [...result.signRefused, ...result.notSigned].map(x => x.why), evidence: cell.evidence };
      };
      for (const [pr, id, follow] of rows) {
        const got = await run(pr, id, follow);
        ctx.recorder.event('landing', { pr, cell: id, bound: got.bound, signed: got.signed });
        want(`U1 #${pr} binding`, true, got.bound); want(`C1 #${pr} scene-proof signature`, 1, got.signed);
        want(`#${pr} proof named in signature`, true, got.evidence?.includes(`scene proof of #${pr}`) ?? false);
      }
      const [pr, id, follow] = rows[0];
      const open = await run(pr, id, follow, { open: true }); want('C2 landing with open finding remains bound', true, open.bound); want('C2 open review finding signature', 0, open.signed); want('C2 refusal names the open finding', true, open.why.some(x => /finding|review/iu.test(x)));
      const control = await run(pr, id, follow); want('E1 registered follow-up control is bound', true, control.bound);
      const missing = await run(pr, id, follow, { missing: true }); want('E1 absent board follow-up binding', false, missing.bound); want('E1 absent board follow-up signature', 0, missing.signed);
      const unmerged = await run(pr, id, follow, { merged: false }); want('unmerged follow-up signature', 0, unmerged.signed);
      for (const n of [54281, 50284]) {
        const got = await run(n, id, follow, { body: `This running text mentions ${id}.` });
        ctx.recorder.event('running-text-only', { pr: n, bound: got.bound });
        want(`#${n} running-text-only binding`, false, got.bound); want(`#${n} running-text-only signature`, 0, got.signed);
      }
      return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
    } catch (e) { return simWorldFailure(`expected scene to complete; observed ${String(e)}`); }
  },
}];
