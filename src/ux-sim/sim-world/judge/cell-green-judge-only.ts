import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, setItem, setItems, setItemIfSnapshot, type ChecklistItem } from '../../../release-loop/checklist.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { BoardJudgmentInput, SplitJudgment } from '../../../kit/requirement-judge/index.js';
import type { SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/P0-FIX-MERGE-PULLS-RAIL', status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'The repair cell closes after the install', security4: 'none', proof }], sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: 'Before the install, the cell remains yellow', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'A landing emits a rail request', proof }] };
// A fake brain answers only these three questions, citing the actual assertion in the referenced scene.
const rowQuotes: Record<string, string> = {
  C1: 'return JSON.stringify(result) === JSON.stringify(expectedRepairRailReplay)',
  E1: 'return JSON.stringify(result) === JSON.stringify(expectedRepairRailReplay)',
  U1: 'return JSON.stringify(result) === JSON.stringify(expectedRepairRailReplay)',
};
const judgeCriterion = async (input: BoardJudgmentInput): Promise<SplitJudgment> => {
  const row = input.requirements[0];
  const quote = row && rowQuotes[row.id];
  if (!input.sceneReview || input.requirements.length !== 1 || !row || !quote || !input.evidence.some(e => e.id === 'SCENE' && e.text.includes(quote)))
    return { trusted: false, status: 'yellow', card: { to: 'JUD', reason: 'Unexpected scene review' } };
  return { trusted: true, policyVersion: 'test', requirements: [{ id: row.id, classification: 'must', fulfilled: true, evidenceIds: ['SCENE'], reason: quote }] };
};
const version = '9.9.9';
const id = 'SIM-CONTRACT-GUARD';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-GREEN-JUDGE-ONLY', title: 'Contract green requires judge signature',
  async run(ctx) {
    const old = getElanousConfigDirOverride();
    const root = join(ctx.universeRoot, 'board');
    setElanousConfigDir(root);
    try {
      addItem(version, { id, title: 'Guarded contract', contract });
      setItem(version, id, { evidence: '#40494' }, 'OP');
      const cli = await simCli(['release', 'checklist', '--version', version, 'set', id, '--status', 'green'], { stateRoot: root, configRoot: root, env: { ELANOUS_TRACK: 'OP' }, allowPaths: [['release', 'checklist']] });
      const msg = cli.stdout + cli.stderr;
      if (cli.exitCode === 0 || !msg.includes('judge-butler signature') || listChecklist(version).items.find(x => x.id === id)?.status !== 'yellow') throw Error(`CLI refusal: ${cli.exitCode} ${msg}`);
      for (const actor of ['OP', 'REVIEW-1', 'harness', 'JUDGE-BUTLER']) for (const status of ['green', 'done'] as const) {
        let refused = false; try { setItems(version, [id], { status }, actor); } catch (e) { refused = String(e).includes('judge-butler signature'); }
        if (!refused) throw Error(`writer ${actor}/${status} accepted`);
      }
      const h = 'a'.repeat(40), scene = 'P0-FIX-MERGE-PULLS-RAIL';
      const pf = new Map([[40494, { pr: 40494, merged: true, landedHead: h, files: ['src/release-loop/checklist.ts'], securityFindings: [], securityClear: true, reviewCoreClear: true,
        receipt: { head: h, dir: `PREGATE-GREEN/40494-${h.slice(0,12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 },
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } satisfies PrFacts]]);
      const summaries = [1,2,3,4,5].map(seed => ({ runId: `40494-${h.slice(0,12)}-s${seed}-${scene}`, summary: { scenarios: ['legacy','graph'].map(engine => ({ world: 'supervisors', scenario: scene, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })) as never;
      const read = () => listChecklist(version).items.find(x => x.id === id)!;
      const ports: ButlerPorts = { memory: fileMemory(join(ctx.universeRoot, 'memory')), merged: new Set([40494]), readCell: read, freshFacts: () => pf, simSummaries: () => summaries,
        // The synthetic receipt is bound to the actual referenced scene source.
        simSourceAt: (head, path, pr) => head === h && pr === 40494 && path === 'src/ux-sim/sim-world/supervisors/p0-fix-merge-pulls-rail.ts'
          ? readFileSync(resolve(import.meta.dir, '../supervisors/p0-fix-merge-pulls-rail.ts'), 'utf8') : null,
        judgeCriterion,
        sign: (cell, evidence, expected, attribution) => { setItemIfSnapshot(version, cell, { status: 'green', evidence }, 'JUDGE-BUTLER', expected as Pick<ChecklistItem, 'title' | 'status' | 'evidence' | 'doneCriterion' | 'contract' | 'doneProof'>, attribution); },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
      const result = await runTick({ now: new Date('2026-12-12T00:00:00Z'), version, cells: [read()], prFacts: pf, holds: [], blocks: [], hands: [] }, ports);
      if (result.signed.join(',') !== id || read().status !== 'green' || read().updatedBy !== 'JUDGE-BUTLER') throw Error(`judge failed: ${JSON.stringify(result)}`);
      setItem(version, id, { status: 'yellow' }, 'OP');
      if (read().status !== 'yellow') throw Error('yellow refused');
      addItem(version, { id: 'SIM-LEGACY', title: 'Legacy' });
      setItem(version, 'SIM-LEGACY', { status: 'done' }, 'OP');
      addItem(version, { id: 'LAND-REPAIR-SIM', title: 'Repair', contract });
      setItem(version, 'LAND-REPAIR-SIM', { status: 'done' }, 'OP');
      if (listChecklist(version).items.filter(x => ['SIM-LEGACY','LAND-REPAIR-SIM'].includes(x.id)).some(x => x.status !== 'done')) throw Error('owner done refused');
      ctx.recorder.event('judge-signature', { cli: 'refused', writers: 'refused', signature: 'green', revert: 'yellow', legacy: 'done' });
      return { ok: true };
    } catch (e) { return { ok: false, reason: String(e), diff: String(e) }; }
    finally { if (old) setElanousConfigDir(old); else resetElanousConfigDir(); }
  },
}];

export const proofScenario: readonly SimWorldScenario[] = [{ ...simWorldScenarios[0]!, id: 'GOAL-CELL-GREEN-JUDGE-ONLY-PROOF' }];
