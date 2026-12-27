import assert from 'node:assert/strict';
import { joinImports, movedFunction } from '../../../land-graph/smart-merge/import-join.js';
import { validSyntax } from '../../../kit/smart-merge/syntax-check.js';
import { guardedClash } from '../../../land-graph/smart-merge/server-brains.js';
import { exerciseSameLineCombine } from '../ops/smart-merge-revert-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-DOUBLE-IMPORT-JOINED-BY-DEVICE', title: 'Duplicate imports join without another solver turn; main wins only subject to types and moved functions go to repair',
  async run(ctx) {
    try {
      const reportMain = "import { autopsyCause, unverifiedHosts, verifyStep } from './host-readiness-report.js';\nexport { autopsyCause, verifyStep } from './host-readiness-report.js';";
      const answer = `${reportMain}\nimport { autopsyCause, verifyStep } from './organs.js';\nexport { autopsyCause, verifyStep };\nimport './side.js';\n`;
      const joined = joinImports('shared.ts', answer, reportMain, true);
      assert.deepEqual(joined.names, ['autopsyCause', 'verifyStep']);
      assert.ok(validSyntax('shared.ts', joined.text));
      assert.match(joined.text, /import '\.\/side\.js'/);
      for (const text of ["import type { A } from 'x';\nimport { A } from 'x';", "import { A } from 'x';\nimport type { A } from 'x';"]) {
        const r = joinImports('shared.ts', text); assert.ok(validSyntax('shared.ts', r.text)); assert.match(r.text, /import \{ A \}/); assert.doesNotMatch(r.text, /import type/);
      }
      const main = "import { item } from './main.js';";
      const conflict = `${main}\nimport { item, other } from './branch.js';`;
      const selected = joinImports('shared.ts', conflict, main, true);
      assert.ok(validSyntax('shared.ts', selected.text)); assert.deepEqual(selected.collisions, ['item']); assert.match(selected.text, /other/); assert.match(selected.text, /main\.js/);
      assert.equal(joinImports('shared.ts', conflict, main, false).text, conflict, 'without typecheck no binding is discarded');
      const base = 'function salvageTree() { return 1; }';
      const own = 'function salvageTree() { return 2; }';
      const moved = "import { salvageTree } from './salvage-tree.js';";
      assert.match(movedFunction('shared.ts', base, own, moved, `${moved}\n${own}`) ?? '', /salvageTree.*\.\/salvage-tree\.js/);
      for (const name of ['checkPermissions', 'chargeMoney', 'loadSecrets', 'deleteAccount']) {
        const t = `import { ${name} } from './guards.js';\nimport { ${name} } from './guards.js';`;
        assert.equal(joinImports('shared.ts', t).text, t);
      }
      assert.ok(guardedClash(['src/security/auth.ts']).length);
      let asked = 0;
      const sides = { base: 'const value = 1;', own: 'const value = 2;', main: `${reportMain}\nconst value = 1; // main` };
      const graphAnswer = `${answer}\nconst value = 2; // main`;
      const graph = await exerciseSameLineCombine(ctx, 'duplicate-answer', graphAnswer, { brain: () => async () => { asked++; return graphAnswer; }, secondRead: async () => null, typesHere: () => ({ ok: true, why: '' }) }, sides.main, { base: sides.base, own: sides.own });
      assert.equal(graph.result.outcome, 'merged', JSON.stringify(graph.result)); assert.equal(asked, 1);
      let turns = 0;
      const collisionSides = { base: 'const value = 1;', own: "import { item } from './branch.js';\nconst value = 2;", main: "import { item } from './main.js';\nconst value = 1; // main" };
      const collisionAnswer = `import { item } from './main.js';\nimport { item } from './branch.js';\nconst value = 2; // main`;
      const red = await exerciseSameLineCombine(ctx, 'type-red', collisionAnswer, { brain: () => async () => { turns++; return collisionAnswer; }, secondRead: async () => null, namedLines: async () => null, typesHere: () => ({ ok: false, why: 'item.branchOnly does not exist on main item' }) }, collisionSides.main, { base: collisionSides.base, own: collisionSides.own });
      assert.notEqual(red.result.outcome, 'merged'); assert.equal(red.remoteHead, red.head);
      assert.match(String(red.result.detail), /main's import was kept for item.*item\.branchOnly/s); assert.equal(turns, 1);
      const movedSides = { base: 'function salvageTree() { return 1; }', own: 'function salvageTree() { return 2; }', main: "import { salvageTree } from './salvage-tree.js';" };
      let movedTurns = 0;
      const movedGraph = await exerciseSameLineCombine(ctx, 'moved', `${movedSides.main}\n${movedSides.own}`, { brain: () => async () => { movedTurns++; return `${movedSides.main}\n${movedSides.own}`; } }, movedSides.main, { base: movedSides.base, own: movedSides.own });
      assert.notEqual(movedGraph.result.outcome, 'merged'); assert.equal(movedTurns, 1); assert.match(String(movedGraph.result.detail), /salvageTree.*salvage-tree\.js/);
      ctx.recorder.event('clash-double-import', { brainTurns: asked });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
  },
}];
