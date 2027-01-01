import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { contractHash, writeProofRecord, type CellProof, type CellReading, type SceneResult } from '../../../kit/cell-proof/index.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { contractSceneNames } from '../../../kit/goal-contract/door-address.js';
import { contractUnregisteredScenes } from '../../../kit/requirement-judge/contract-evidence.js';
import { preflightBatchGoal } from '../../../worker/fleet-batch-preflight.js';
import { greenStatus } from '../../../kit/grid/green-status.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../scenario.js';

const id = 'JUDGE-BOOKKEEPING-IS-SOLVED-BY-ITSELF';
const proof = { kind: 'sim' as const, ref: `supervisors/${id}`, status: 'new' as const };
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'graph', status: 'exists' },
  core: [{ id: 'C1', claim: 'the folder follows its proof rows', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'an address is ambiguous', expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'a contract is written', proof }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'A cell does not wait for bookkeeping', async run(ctx) {
  setElanousConfigDir(ctx.universeRoot);
  try {
    addItem('9.9.9', { id: 'SYNTHETIC-ADDRESS', title: 'Synthetic address', contract });
    const stored = listChecklist('9.9.9').items.find(row => row.id === 'SYNTHETIC-ADDRESS')?.contract;
    ctx.recorder.event('bookkeeping.contract-written', { device: stored?.sim?.device });
    if (stored?.sim?.device !== 'supervisors') return { ok: false, diff: `C1 expected supervisors; observed ${stored?.sim?.device ?? 'no contract'}` };
    const missingScenes = stored ? contractUnregisteredScenes(stored, undefined, 'SYNTHETIC-ADDRESS') : ['no contract'];
    if (missingScenes.length) return { ok: false, diff: `C1 expected the judge to find the registered scene; observed ${missingScenes.join(', ')}` };
    const intake = preflightBatchGoal({ id: 'SYNTHETIC-ADDRESS', goal: 'Synthetic address', contract, deliverable: 'data' }, process.cwd());
    if (!('value' in intake.contract) || intake.contract.value.sim?.device !== 'supervisors')
      return { ok: false, diff: `C1 expected fleet intake to select supervisors; observed ${JSON.stringify(intake.contract)}` };
    const cellContract = (cell: string, ref: string): GoalContract => {
      const p = { ...proof, ref };
      return { ...contract, sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: `the ${cell} entry is checked`, security4: 'none', proof: p }],
        edges: [{ id: 'E1', case: `the ${cell} entry has an ambiguous address`, expect: 'fixed', proof: p }],
        universe: [{ id: 'U1', universe: 'test', event: `write ${cell}`, proof: p }] };
    };
    const unique = 'REPAIR-48544', ambiguousCell = 'BROWSER-AGENT-PLAYTEST-NEXT';
    addItem('9.9.9', { id: unique, title: 'Unique scene name', contract: cellContract(unique, `supervisors/${unique}`) });
    const uniqueStored = listChecklist('9.9.9').items.find(row => row.id === unique)?.contract;
    if (uniqueStored?.core[0]?.proof.ref !== `supervisors/GOAL-${unique}-PROOF` || uniqueStored.core[0].proof.planned !== `supervisors/${unique}`)
      return { ok: false, diff: `U1 expected the registered unique name and original address; observed ${JSON.stringify(uniqueStored?.core[0]?.proof)}` };
    const messages: string[] = [];
    const warn = console.warn;
    try { console.warn = (...args: unknown[]) => messages.push(args.map(String).join(' '));
      addItem('9.9.9', { id: ambiguousCell, title: 'Ambiguous scene name', contract: cellContract(ambiguousCell, `supervisors/${ambiguousCell}`) });
    } finally { console.warn = warn; }
    const ambiguousStored = listChecklist('9.9.9').items.find(row => row.id === ambiguousCell)?.contract;
    if (ambiguousStored?.core[0]?.proof.ref !== `supervisors/${ambiguousCell}` || messages.length !== 1)
      return { ok: false, diff: `U1 expected unchanged ambiguous name and one explanation; observed ${JSON.stringify(ambiguousStored?.core[0]?.proof)} and ${messages.length} explanations` };
    messages.length = 0;
    const registry = (world: string) => world === 'supervisors' ? new Set(['GOAL-X-PROOF', 'X-PROOF']) : undefined;
    const missing = { ...contract, core: contract.core.map(row => ({ ...row, proof: { ...proof, ref: 'supervisors/X' } })), edges: [], universe: [] };
    const ambiguous = contractSceneNames(missing, 'X', registry, ['supervisors'], m => messages.push(m));
    const absent = contractSceneNames(missing, 'X', () => undefined, ['supervisors'], m => messages.push(m));
    if (ambiguous !== missing || absent !== missing || messages.length !== 2)
      return { ok: false, diff: `E1 expected unchanged contracts and two explanations; observed changed=${ambiguous !== missing || absent !== missing}, explanations=${messages.length}` };
    // The outside world supplies already-existing sealed measurements and PR facts; the real resident judges them.
    const repo = join(ctx.universeRoot, 'outside-repo'), state = join(ctx.universeRoot, 'judge-state');
    mkdirSync(join(repo, 'src/kit'), { recursive: true });
    const git = (...args: string[]) => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status) throw new Error(r.stderr); return r.stdout.trim(); };
    git('init', '-q'); writeFileSync(join(repo, 'src/kit/product.ts'), 'before'); git('add', '.'); git('commit', '-qm', 'before'); const parent = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'src/kit/product.ts'), 'after'); git('add', '.'); git('commit', '-qm', 'synthetic landing (#81234)'); const main = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', main);
    const makeCell = (cell: string, open: boolean) => {
      const promise: GoalContract = { ...contract, core: contract.core.map(row => ({ ...row, claim: `${cell} result` })), edges: contract.edges.map(row => ({ ...row, case: `${cell} boundary` })), universe: contract.universe!.map(row => ({ ...row, event: `${cell} event` })) };
      const hash = contractHash(promise), files = { 'scene.ts': 'fixture' };
      const run = (green: boolean): SceneResult => ({ scene: proof.ref, green, crash: false, line: green ? '' : 'Expected change; observed missing change', seconds: 1 });
      const measured: CellProof = { v: 1, kind: 'proof', cell, version: '9.9.9', contractHash: hash, pr: 81234, commit: main, parent, main, scenes: [proof.ref], reverted: ['src/kit/product.ts'], kept: [], askHash: 'outside-fixture', outcome: 'proved', cause: '', with: [run(true)], without: [run(false)], onmain: [run(true)], seconds: 3, sceneFiles: files, productFiles: { 'src/kit/product.ts': 'fixture' } };
      const reading: CellReading = { v: 1, kind: 'reading', cell, contractHash: hash, proofCommit: main, sceneFiles: files, verdict: 'enough', fu: [], at: '2026-12-26T00:00:00Z', readers: [1, 2].map(n => ({ brain: 'outside', conversation: `reading-${n}`, verdict: 'enough', goal: { covers: 'whole', text: '' }, rows: ['C1', 'E1', 'U1'].map(row => ({ row, seen: true, line: 'checked', hole: 'none', text: '' })) })) };
      writeProofRecord(state, measured); writeProofRecord(state, reading);
      const cellRow: CellIn = { id: cell, title: cell, status: 'yellow', contract: promise, evidence: '#81234' };
      const fact: PrFacts = { pr: 81234, merged: true, landedHead: main, files: ['src/kit/product.ts'], securityFindings: [], receipt: null, binding: { declared: [cell], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: !open, reviewOpenCore: open ? ['unfixed defect'] : [], securityClear: true };
      return { cellRow, fact };
    };
    const fixtures = [makeCell('ADDRESS-ONLY', false), makeCell('ADDRESS-AND-REVIEW', true)];
    // Each synthetic cell has its own landing binding; run the resident separately and join its observations.
    const reportRows = [];
    for (const { cellRow, fact } of fixtures) {
      const facts = new Map([[fact.pr, fact]]);
      const ports = { memory: fileMemory(join(state, cellRow.id)), cellReviewContext: { stateRoot: state, repo, main, undoRoot: () => state }, merged: new Set([fact.pr]), freshFacts: () => facts,
        readCell: (which: string) => which === cellRow.id ? cellRow : null, sign: () => { throw new Error('unexpected signature'); }, expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, simSummaries: () => [], prSimSummaries: () => [], simSourceAt: () => null, doorHoldMs: 0 } as unknown as ButlerPorts;
      const report = await runTick({ now: new Date('2026-12-26T00:00:00Z'), version: '9.9.9', cells: [cellRow], prFacts: facts, holds: [], blocks: [], hands: [] } as ButlerView, ports);
      ctx.recorder.event('bookkeeping.judge', { cell: cellRow.id, reasons: report.signRefused, bookkeeping: report.bookkeeping });
      if (report.partial) return { ok: false, diff: `C2 expected a complete judge tick; observed partial for ${cellRow.id}` };
      reportRows.push(...report.bookkeeping ?? []);
    }
    const reportPath = join(ctx.universeRoot, 'loop-agents/judge-butler'); mkdirSync(reportPath, { recursive: true });
    writeFileSync(join(reportPath, 'last-tick.json'), JSON.stringify({ bookkeeping: reportRows }));
    const status = greenStatus({ root: ctx.universeRoot, stampRoot: ctx.universeRoot, now: 0, history: () => [], values: () => ({ width: 0, plan_min: 1 }) });
    const count = (status as unknown as { bookkeeping?: unknown }).bookkeeping;
    if (count === undefined || count === null) return { ok: false, diff: 'C2 expected counts from accepted cells and their complete open reasons; observed no bookkeeping count in green status' };
    const expected = { total: 1, causes: { number: [], 'follow-up': [], address: ['ADDRESS-ONLY'] } };
    if (JSON.stringify(count) !== JSON.stringify(expected)) return { ok: false, diff: `C2 expected ${JSON.stringify(expected)}; observed ${JSON.stringify(count)} from ${JSON.stringify(reportRows)}` };
    return { ok: true };
  } catch (error) { return { ok: false, diff: `Expected the synthetic cell write to complete; observed ${String(error)}` }; }
  finally { resetElanousConfigDir(); }
} }];
