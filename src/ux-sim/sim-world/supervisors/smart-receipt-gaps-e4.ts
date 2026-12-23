import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assessSimEvidence, gitSceneSourceAt, loadSimEvidencePolicy, simSceneIndex, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { SceneHeadUnavailable } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'JUDGE-EVIDENCE-CMD-MISSING-GATE';
const modulePath = 'src/ux-sim/sim-world/judge/judge-evidence-cmd-missing-gate.ts';

const scenario: SimWorldScenario = {
  id: 'SMART-RECEIPT-GAPS-E4',
  title: 'Missing scene at receipt head requests scene supply',
  async run(ctx) {
    try {
      const repo = join(ctx.universeRoot, 'repo');
      mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => {
        const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
        return r.stdout.trim();
      };
      git('init', '-q');
      git('config', 'user.name', 'Simulation');
      git('config', 'user.email', 'sim@example.invalid');
      writeFileSync(join(repo, 'base'), 'base');
      const runnablePath = 'src/ux-sim/sim-world/supervisors/smart-receipt-gaps-e4.ts';
      mkdirSync(dirname(join(repo, runnablePath)), { recursive: true });
      writeFileSync(join(repo, runnablePath), 'export const value = 1;\n');
      git('add', '.'); git('commit', '-qm', 'base');
      const missingHead = git('rev-parse', 'HEAD');
      mkdirSync(dirname(join(repo, modulePath)), { recursive: true });
      writeFileSync(join(repo, modulePath), 'export const value = 1;\n');
      git('add', '.'); git('commit', '-qm', 'supply');
      const suppliedHead = git('rev-parse', 'HEAD');
      const policy = loadSimEvidencePolicy();
      const summaries = (pr: number, head: string): SimSummaryIn[] => Array.from({ length: policy.minSeeds }, (_, i) => ({
        runId: `${pr}-${head.slice(0, 12)}-s${i + 1}-${scene}`,
        summary: { scenarios: policy.engines.map(engine => ({ world: 'judge', scenario: scene, engine, seed: i + 1, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) },
      })) as SimSummaryIn[];
      const read = gitSceneSourceAt(repo);
      const input = { cellId: 'EXAMPLE', criterion: '', e4Line: null, prs: [{ pr: 7, head: missingHead, scenes: [scene], files: ['base'] }], requiredScenes: [`judge/${scene}`] };
      const assess = () => assessSimEvidence(input, { summaries: summaries(7, missingHead), index: simSceneIndex(), policy, sourceAt: read });
      for (let i = 0; i < 2; i++) {
        const result = assess();
        assert.equal(result.need, 'missing');
        if (result.need !== 'missing') throw new Error('expected missing');
        assert.match(result.why, /scene.*missing/i);
        assert.match(result.request, /supply.*scene.*PR/i);
        assert.equal(result.runs, undefined);
        assert.deepEqual(result.supplyScenes, ['judge/JUDGE-EVIDENCE-CMD-MISSING-GATE']);
        assert.doesNotMatch(result.why, /unreadable|fetch the PR head/i);
      }
      const supplied = assessSimEvidence({ ...input, prs: [...input.prs, { pr: 8, head: suppliedHead, scenes: [scene], files: [modulePath] }] },
        { summaries: [...summaries(7, missingHead), ...summaries(8, suppliedHead)], index: simSceneIndex(), policy, sourceAt: read });
      assert.equal(supplied.need, 'met');
      const failed = assessSimEvidence(input, { summaries: summaries(7, missingHead), index: simSceneIndex(), policy,
        sourceAt: () => { throw new SceneHeadUnavailable(missingHead, 7, 'timeout'); } });
      assert.equal(failed.need, 'missing');
      assert.ok(failed.need === 'missing' && failed.infra);
      const laterFailed = assessSimEvidence({ ...input, prs: [...input.prs, { pr: 8, head: suppliedHead, scenes: [scene], files: ['base'] }] },
        { summaries: [], index: simSceneIndex(), policy, sourceAt: (head, path, pr) => {
          if (head === suppliedHead) throw new SceneHeadUnavailable(head, pr, 'read failed');
          return read(head, path, pr);
        } });
      assert.equal(laterFailed.need, 'missing');
      assert.ok(laterFailed.need === 'missing' && laterFailed.infra);
      assert.equal(laterFailed.need === 'missing' && laterFailed.supplyScenes, undefined);
      const mixed = assessSimEvidence({ ...input, requiredScenes: [`judge/${scene}`, 'supervisors/SMART-RECEIPT-GAPS-E4'] },
        { summaries: [], index: simSceneIndex(), policy, sourceAt: read });
      assert.equal(mixed.need, 'missing');
      if (mixed.need !== 'missing') throw new Error('expected missing');
      assert.deepEqual(mixed.supplyScenes, [`judge/${scene}`]);
      assert.deepEqual(mixed.runs?.scenes, [{ world: 'supervisors', scene: 'SMART-RECEIPT-GAPS-E4' }]);
      const reads: number[] = [];
      const sameHead = assessSimEvidence({ ...input, prs: [...input.prs, { pr: 8, head: missingHead, scenes: [scene], files: ['base'] }] },
        { summaries: [], index: simSceneIndex(), policy, sourceAt: (head, path, pr) => {
          reads.push(pr);
          if (pr === 8) throw new SceneHeadUnavailable(head, pr, 'read failed');
          return read(head, path, pr);
        } });
      assert.deepEqual(reads, [7, 8]);
      assert.ok(sameHead.need === 'missing' && sameHead.infra);
      assert.match(sameHead.why, /not measured/);
      assert.equal(sameHead.supplyScenes, undefined);
      const cell: CellIn & { status: string; evidence: string } = { id: 'MIXED-INFRA', title: 'MIXED-INFRA',
        doneCriterion: `${scene} SMART-RECEIPT-GAPS-E4 sim green`, status: 'yellow', owner: 'TC', evidence: '#42529 merged',
        updatedAt: '2026-12-04T00:00:00.000Z', updatedBy: 'TC' };
      const fact = { pr: 42529, merged: true, landedHead: missingHead, files: ['base'], securityFindings: [],
        receipt: { head: missingHead, dir: '/r', focusedFiles: 1, focused: { pass: 3, fail: 0 }, grade: 'L2', focusedExit: 0 },
        binding: { declared: [cell.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } as PrFacts;
      const facts = new Map([[42529, fact]]);
      const calls: string[] = [];
      const infraSummaries = [{ runId: `42529-${missingHead.slice(0, 12)}-s1-SMART-RECEIPT-GAPS-E4`, summary: { scenarios: [
        { world: 'supervisors', scenario: 'SMART-RECEIPT-GAPS-E4', engine: 'legacy', seed: 1, expected: 'green', actual: 'infra-error', verdict: 'infra-error', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 },
      ] } }] as SimSummaryIn[];
      const ports = { memory: fileMemory(join(ctx.universeRoot, 'butler-memory')), merged: new Set([42529]),
        sign: () => { throw new Error('must not sign'); }, readCell: () => ({ ...cell }), freshFacts: () => facts,
        simSourceAt: read, stageInputs: () => ({ evidenceBacklog: 0, cacheHitRatio: null, availableBodies: 1, busyBodies: 0, costLastHour: null }),
        simSummaries: () => infraSummaries, runSimScene: (world: string, name: string) => { calls.push(`${world}/${name}`); return { rc: 0, out: 'ok' }; },
        expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => null } as unknown as ButlerPorts;
      const tick = await runTick({ now: new Date(Date.UTC(2026, 11, 4)), version: '0.4.6', build: 'e'.repeat(40),
        cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports, { signOnly: cell.id });
      assert.deepEqual(calls, ['supervisors/SMART-RECEIPT-GAPS-E4']);
      assert.deepEqual(tick.signed, []);
      ctx.recorder.event('scene-supply.checked', { repeated: 2, supply: supplied.need, failedRead: failed.need, laterRead: laterFailed.need, mixed: mixed.need, sameHead: sameHead.need, retried: calls });
      return { ok: true };
    } catch (e) {
      return { ok: false, diff: e instanceof Error ? e.stack ?? e.message : String(e) };
    }
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scenario, { ...scenario, id: 'GOAL-LAND-REPAIR-51530-PROOF' }];
