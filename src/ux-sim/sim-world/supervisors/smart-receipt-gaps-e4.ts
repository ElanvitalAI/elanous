import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assessSimEvidence, gitSceneSourceAt, loadSimEvidencePolicy, simSceneIndex, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { SceneHeadUnavailable } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { collectPrFacts } from '../../../judge-butler/collector.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'JUDGE-EVIDENCE-CMD-MISSING-GATE';
const modulePath = 'src/ux-sim/sim-world/judge/judge-evidence-cmd-missing-gate.ts';

const scenario: SimWorldScenario = {
  id: 'SMART-RECEIPT-GAPS-E4',
  title: 'Missing scene at receipt head requests scene supply',
  async run(ctx) {
    const failures: string[] = [];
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
      writeFileSync(join(repo, 'second'), 'second');
      git('add', '.'); git('commit', '-qm', 'second missing head');
      const otherMissingHead = git('rev-parse', 'HEAD');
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
      const cell: CellIn & { status: string; evidence: string } = { id: 'MIXED-INFRA', title: 'MIXED-INFRA',
        doneCriterion: `${scene} SMART-RECEIPT-GAPS-E4 sim green`, status: 'yellow', owner: 'TC', evidence: '#42529 merged',
        updatedAt: '2026-12-04T00:00:00.000Z', updatedBy: 'TC' };
      const facts = collectPrFacts([42529], {
        merged: new Map([[42529, missingHead]]), landedHead: () => missingHead,
        prMeta: () => ({ head: missingHead, files: ['base'], title: 'fixture', body: `칸: ${cell.id}`, headRef: 'fixture' }),
        receipt: (_pr, head) => ({ head, dir: '/r', focusedFiles: 1, focused: { pass: 3, fail: 0 }, grade: 'L2', focusedExit: 0 }),
        security: () => [], cells: [cell],
      });
      assert.equal(facts.get(42529)?.landedHead, missingHead, `collector head: expected ${missingHead}, observed ${facts.get(42529)?.landedHead}`);
      const calls: string[] = [];
      const infraSummaries = [{ runId: `42529-${missingHead.slice(0, 12)}-s1-SMART-RECEIPT-GAPS-E4`, summary: { scenarios: [
        { world: 'supervisors', scenario: 'SMART-RECEIPT-GAPS-E4', engine: 'legacy', seed: 1, expected: 'green', actual: 'infra-error', verdict: 'infra-error', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 },
      ] } }] as SimSummaryIn[];
      const ports = { memory: fileMemory(join(ctx.universeRoot, 'butler-memory')), merged: new Set([42529]),
        sign: () => { throw new Error('must not sign'); }, readCell: () => ({ ...cell }), freshFacts: () => facts,
        simSourceAt: read, stageInputs: () => ({ evidenceBacklog: 0, cacheHitRatio: null, availableBodies: 1, busyBodies: 0, costLastHour: null }),
        simSummaries: () => infraSummaries, runSimScene: (world: string, name: string) => { calls.push(`${world}/${name}`); return { rc: 0, out: 'ok' }; },
        expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => null } as unknown as ButlerPorts;
      // C1/E1/U1: the exported tick consumes facts collected from two merged PRs, not a shadow assessment.
      const tickCase = async (label: string, mixedScenes: boolean, failPr?: number) => {
        const c = { ...cell, id: 'MIXED-INFRA', title: 'MIXED-INFRA', doneCriterion: `${scene}${mixedScenes ? ' SMART-RECEIPT-GAPS-E4' : ''} sim green`, evidence: '#42529 merged #42530 merged' };
        const heads = new Map([[42529, missingHead], [42530, otherMissingHead]]);
        const collected = collectPrFacts(heads.keys(), {
          merged: heads, landedHead: pr => heads.get(pr) ?? null,
          prMeta: pr => ({ head: heads.get(pr) ?? null, files: ['base'], title: 'fixture', body: '칸: MIXED-INFRA', headRef: 'fixture' }),
          receipt: (_pr, head) => ({ head, dir: '/r', focusedFiles: 1, focused: { pass: 3, fail: 0 }, grade: 'L2', focusedExit: 0 }),
          security: () => [], cells: [c],
        });
        const observed: string[] = []; const readsAt: number[] = [];
        const p = { ...ports, memory: fileMemory(join(ctx.universeRoot, `memory-${label}`)), merged: new Set(heads.keys()),
          readCell: () => ({ ...c }), freshFacts: () => collected, simSummaries: () => [],
          simSourceAt: (head: string, path: string, pr: number) => { readsAt.push(pr); if (pr === failPr) throw new SceneHeadUnavailable(head, pr, 'read failed'); return read(head, path, pr); },
          runSimScene: (world: string, name: string, pr: number, head: string) => { observed.push(`${world}/${name} #${pr}@${head}`); return { rc: 0, out: 'ok' }; },
        } as ButlerPorts;
        const view = { now: new Date(Date.UTC(2026, 11, 4)), version: '0.4.6', build: 'e'.repeat(40), cells: [c], prFacts: collected, holds: [], blocks: [], hands: [] };
        const invoke = () => runTick(view, p, { signOnly: c.id });
        return { invoke, observed, readsAt, collected };
      };
      const check = (ok: boolean, what: string, expected: unknown, observed: unknown) => {
        if (!ok) failures.push(`${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
      };
      const missing = await tickCase('missing', false);
      for (let n = 0; n < 2; n++) {
        const result = await missing.invoke();
        const why = [...result.notSigned, ...result.signRefused].map(x => x.why).join(' ');
        check(why.includes(scene) && /supply.*scene.*PR/i.test(why), 'C1 U1 refusal text with a missing scene', `supply ${scene} in a PR`, why);
        check(!/unreadable|fetch the PR head/i.test(why), 'C1 U1 unreadable-head wording with a missing scene', 'neither unreadable nor fetch the PR head', why);
        check(missing.observed.length === 0, 'C1 U1 run calls with a missing scene', [], missing.observed);
        check(result.signed.length === 0, 'C1 U1 signed entries with a missing scene', [], result.signed);
      }
      check(missing.readsAt.includes(42529) && missing.readsAt.includes(42530), 'C1 cited PR IDs read during the tick', [42529, 42530], missing.readsAt);
      for (const failedPr of [42529, 42530]) {
        const broken = await tickCase(`unreadable-${failedPr}`, false, failedPr);
        const result = await broken.invoke();
        const why = [...result.notSigned, ...result.signRefused].map(x => x.why).join(' ');
        const productText = new SceneHeadUnavailable(broken.collected.get(failedPr)!.landedHead!, failedPr, 'read failed').message;
        const label = failedPr === 42530 ? 'E1 refusal text when the later head read fails' : 'C1 E1 refusal text when a head read fails';
        check(why.includes('not measured') && why.includes(productText), label, `not measured · ${productText}`, why);
        check(!/supply.*scene.*PR/i.test(why), failedPr === 42530 ? 'E1 supply wording when the later head read fails' : 'C1 E1 supply wording when a head read fails', 'no supply advice', why);
        check(broken.observed.length === 0, 'C1 E1 run calls when a head read fails', [], broken.observed);
        if (failedPr === 42530) check(broken.readsAt.indexOf(42529) < broken.readsAt.indexOf(42530), 'E1 head read order', [42529, 42530], broken.readsAt);
      }
      const both = await tickCase('mixed', true);
      const mixedTick = await both.invoke();
      const mixedWhy = [...mixedTick.notSigned, ...mixedTick.signRefused].map(x => x.why).join(' ');
      check(mixedWhy.includes(scene) && /supply.*scene.*PR/i.test(mixedWhy), 'C1 E1 refusal text with mixed scene availability', `supply ${scene} in a PR`, mixedWhy);
      check(both.observed.length === 1 && both.observed[0].startsWith('supervisors/SMART-RECEIPT-GAPS-E4 #'), 'C1 E1 run calls with mixed scene availability', 'one supervisors/SMART-RECEIPT-GAPS-E4 run', both.observed);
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
      const tick = await runTick({ now: new Date(Date.UTC(2026, 11, 4)), version: '0.4.6', build: 'e'.repeat(40),
        cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports, { signOnly: cell.id });
      assert.deepEqual(calls, ['supervisors/SMART-RECEIPT-GAPS-E4']);
      assert.deepEqual(tick.signed, []);
      ctx.recorder.event('scene-supply.checked', { repeated: 2, supply: supplied.need, failedRead: failed.need, laterRead: laterFailed.need, mixed: mixed.need, sameHead: sameHead.need, retried: calls });
      if (failures.length) return { ok: false, diff: failures.join('\u2028') };
      return { ok: true };
    } catch (e) {
      if (e instanceof assert.AssertionError) failures.push(`whole result: expected ${JSON.stringify(e.expected)}, observed ${JSON.stringify(e.actual)}.`);
      else failures.push(e instanceof Error ? `${e.message.split('\n')[0]}` : `Scene failed: expected success, observed ${String(e)}.`);
      return { ok: false, diff: failures.join('\u2028') };
    }
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scenario, { ...scenario, id: 'GOAL-LAND-REPAIR-51530-PROOF' }];
