// PROMISE-KEPT-SMART-MERGE-REVERT-GUARD — Smart merge refuses lost assertions even when value appears elsewhere
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runSmartMergeGraph } from '../../../land-graph/smart-merge/body.js';
import { patchOf } from '../../../land-graph/smart-merge/block-check.js';
import { clashFaults } from '../../../land-graph/smart-merge/clash-faults.js';
import { droppedMainLines } from '../../../land-graph/smart-merge/dropped-lines.js';
import { loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { lostAdditions } from '../../../land-graph/smart-merge/revert-suspect.js';
import { boundaries, cloneLand, envOf, makeWorld } from '../land/smart-merge-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { exerciseGuard, exerciseSameLineCombine, simWorldScenarios as legacyScenarios } from './smart-merge-revert-guard.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-SMART-MERGE-REVERT-GUARD',
    title: 'Smart merge refuses lost assertions even when value appears elsewhere',
    async run(ctx) {
      try {
        // E1: Everything that ops/SMART-MERGE-REVERT-GUARD checks today still holds.
        const legacyResults = await Promise.all(legacyScenarios.map((scenario, idx) => scenario.run({ ...ctx, universeRoot: join(ctx.universeRoot, `legacy-${idx}`) })));
        assert.equal(legacyScenarios.length > 0 && legacyResults.every((r) => r.ok), true, `Every scenario in ops/SMART-MERGE-REVERT-GUARD must remain green: ${JSON.stringify(legacyResults)}`);

        // U1: Unrelated occurrence of prValue must not count as preserving expect(value).toBe(prValue); in lostAdditions or smart-merge-verify, while other guards see no fault.
        const u1Base = 'const actual = prValue;\nexpect(value).toBe(oldValue);';
        const u1Pr = 'const actual = prValue;\nexpect(value).toBe(prValue);';
        const u1Main = 'const actual = prValue;\nexpect(value).toBe(mainValue);';
        const u1Result = 'const actual = prValue;\nexpect(value).toBe(mainValue);';
        const u1OwnPatch = patchOf('assertion.test.ts', u1Base, u1Pr);
        const u1MainPatch = patchOf('assertion.test.ts', u1Base, u1Main);
        const u1Lost = lostAdditions(u1OwnPatch, u1MainPatch, () => u1Result);
        const u1Clash = clashFaults(u1Base, { text: u1Pr, patch: u1OwnPatch }, { text: u1Main, patch: u1MainPatch }, u1Result);
        const u1Dropped = droppedMainLines(u1Base, u1Pr, u1Main, u1Result);
        const u1Verify = await exerciseGuard(ctx.universeRoot, 'u1-verify', u1Base, u1Pr, u1Main, u1Result);
        assert.equal(u1Lost.includes('assertion.test.ts: expect(value).toBe(prValue);') && u1Clash.length === 0 && u1Dropped.length === 0 && JSON.stringify(u1Verify.verification).includes('revert-suspect') && u1Verify.remoteHead === u1Verify.head, true, 'U1: lostAdditions must catch missing assertion despite unrelated prValue while other guards miss it and verify refuses push');

        // C1 (shipped entry point): 49003/U1 revert is refused before push when PR assertion is overwritten by main.
        {
          const w = makeWorld(ctx, 'u1-shipped');
          const branch = 'pr/u1-revert';
          w.write('assertion.test.ts', [
            'const actual = prValue;',
            'const keep = 0;',
            '// sep 1',
            '// sep 2',
            '// sep 3',
            '// sep 4',
            'expect(value).toBe(oldValue);',
            '',
          ].join('\n'));
          w.commit('base');
          w.push('main');
          w.branch(branch, 'main');
          w.write('assertion.test.ts', [
            'const actual = prValue;',
            'const keep = 1;',
            '// sep 1',
            '// sep 2',
            '// sep 3',
            '// sep 4',
            'expect(value).toBe(prValue);',
            '',
          ].join('\n'));
          const prHead = w.commit('pr updates assertion');
          w.push(branch);
          w.branch('main', 'main');
          w.write('assertion.test.ts', [
            'const actual = prValue;',
            'const keep = 0;',
            '// sep 1',
            '// sep 2',
            '// sep 3',
            '// sep 4',
            'expect(value).toBe(mainValue);',
            '',
          ].join('\n'));
          w.commit('main updates assertion');
          w.push('main');
          cloneLand(w);

          const policy = loadSmartMergeGraphPolicy();
          policy.verify.staleBase = false;
          const { b } = boundaries(w, { 1: branch }, {
            brain: () => async () => [
              'const actual = prValue;',
              'const keep = 1;',
              '// sep 1',
              '// sep 2',
              '// sep 3',
              '// sep 4',
              'expect(value).toBe(mainValue);',
              '',
            ].join('\n'),
          });
          const result = await runSmartMergeGraph(1, { ...envOf(w), pushToPr: true }, b, policy, { root: join(w.root, 'runs') });
          assert.notEqual(result.outcome, 'merged', 'C1: 49003/U1 revert must not merge');
          assert.equal(w.remoteHead(branch), prHead, 'C1: 49003/U1 revert must not push');
        }

        // C1 (shipped entry point): Missing main-added line & resurrected PR-deleted line are refused before push.
        {
          const w = makeWorld(ctx, 'drop-main-resurrect-deleted');
          const branch = 'pr/drop-main';
          w.write('shared.ts', 'const deletedByPr = true;\nconst target = 0;\n');
          w.commit('base');
          w.push('main');
          w.branch(branch, 'main');
          w.write('shared.ts', 'const target = 1;\n');
          const prHead = w.commit('pr deletes line and updates target');
          w.push(branch);
          w.branch('main', 'main');
          w.write('shared.ts', 'const deletedByPr = true;\nconst addedByMain = true;\nconst target = 2;\n');
          w.commit('main adds line and updates target');
          w.push('main');
          cloneLand(w);

          const policy = loadSmartMergeGraphPolicy();
          policy.verify.staleBase = false;
          const { b } = boundaries(w, { 1: branch }, {
            brain: () => async () => 'const deletedByPr = true;\nconst target = 1;\n',
          });
          const result = await runSmartMergeGraph(1, { ...envOf(w), pushToPr: true }, b, policy, { root: join(w.root, 'runs') });
          assert.notEqual(result.outcome, 'merged', 'C1: missing main-added / resurrected PR-deleted line must not merge');
          assert.equal(w.remoteHead(branch), prHead, 'C1: missing main-added / resurrected PR-deleted line must not push');
        }

        // C1 / E1 (shipped entry point): 50407 joined-line + single-branch modified file still merges and pushes.
        {
          const w = makeWorld(ctx, 'joined-with-single-branch');
          const branch = 'pr/joined-50407';
          w.write('shared.ts', 'const x = 1;\n');
          w.write('pr-only.ts', 'export const onlyPr = 0;\n');
          w.commit('base');
          w.push('main');
          w.branch(branch, 'main');
          w.write('shared.ts', 'const x = 2;\n');
          w.write('pr-only.ts', 'export const onlyPr = 1;\n');
          const prHead = w.commit('pr changes shared and pr-only');
          w.push(branch);
          w.branch('main', 'main');
          w.write('shared.ts', 'const x = 1; // 설명\n');
          w.commit('main adds comment');
          w.push('main');
          cloneLand(w);

          const policy = loadSmartMergeGraphPolicy();
          policy.verify.staleBase = false;
          const { b } = boundaries(w, { 1: branch }, {
            brain: () => async () => 'const x = 2; // 설명\n',
          });
          const result = await runSmartMergeGraph(1, { ...envOf(w), pushToPr: true }, b, policy, { root: join(w.root, 'runs') });
          assert.equal(result.outcome, 'merged', 'C1: 50407 joined-line + single-branch file must merge');
          assert.notEqual(w.remoteHead(branch), prHead, 'C1: valid joined-line merge must push');
        }

        // Also keep exerciseSameLineCombine check.
        const combined = await exerciseSameLineCombine(ctx, '50407-combine', 'const x = 2; // 설명');
        assert.equal(combined.result.outcome, 'merged', '50407 same-line combine must merge');
        assert.notEqual(combined.remoteHead, combined.head, '50407 same-line combine must push');

        ctx.recorder.event('promise-kept-smart-merge-revert-guard', { ok: true });
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return simWorldFailure(message, message);
      }
    },
  },
];
