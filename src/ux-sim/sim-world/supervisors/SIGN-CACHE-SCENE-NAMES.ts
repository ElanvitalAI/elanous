// SIGN-CACHE-SCENE-NAMES · test universe: the real collector and the real signing cache over one butler home, one process per tick.
// S: 12-22 every scene registration dropped the same 140 of 636 fact rows — every PR that touches a scene file — whichever scene it added.
// Q: does a registration re-read only the PR whose own change names the new scene, and still re-read a PR whose names are unknown?
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { indexLandLedger } from '../../../land-graph/ledger-index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const head = (n: number) => String(n).padStart(40, 'a');
const NEW = 'LATER-REGISTERED-SCENE';
const LOWER = 'later-registered-in-small-letters';
const diff = (file: string, line: string) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -0,0 +1 @@\n+${line}\n`;
const pack = 'src/ux-sim/worlds/packs/ops/x.yaml';
const OWN: Record<number, string> = {
  1: diff(pack, '  - { id: SOME-OTHER-SCENE }'), // touches a scene path, never names the new scene
  2: diff(pack, `  - { id: ${NEW} } # ${LOWER}`), // its own pack row, registered only after it was read
  3: diff('src/plain.ts', `const note = '${NEW}';`), // names it outside the scene paths: binds nothing
  4: diff(pack, `  - { id: ${NEW}-LONGER }`), // a longer name is another scene
};
const files: Record<number, string[]> = { 1: [pack], 2: [pack], 3: ['src/plain.ts'], 4: [pack] };
const prs = [1, 2, 3, 4];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIGN-CACHE-SCENE-NAMES',
  title: 'A new scene re-reads only the PRs whose own change names it',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, `cache-${ctx.seed}`), land = join(root, 'land.jsonl'), file = join(root, 'sign-cache.json');
      mkdirSync(dirname(stageLedgerPath(root, 'review')), { recursive: true });
      writeFileSync(land, prs.map((pr) => JSON.stringify({ event: 'landed', pr, head: head(pr) }) + '\n').join(''));
      let registry = new Map([['FIRST-SCENE', 'ops']]);
      const tick = () => {
        const read: number[] = [];
        const cache = signingCache(root, (pr) => indexLandLedger(land).generation(pr), (row) => { if (row.outcome === 'miss') read.push(row.pr); },
          { file, epoch: () => 'rules', scenes: () => registry, inactiveRefreshTicks: 1000 });
        const deps: CollectorDeps = { signingCache: cache, merged: new Map(prs.map((pr) => [pr, 'm'.repeat(40)])), cacheDir: root,
          landedHead: (pr) => indexLandLedger(land).landedHead(pr), ownChange: (pr) => OWN[pr]!,
          prMeta: (pr) => ({ head: head(pr), files: files[pr]!, title: `T${pr}`, body: null, headRef: null }),
          receipt: (pr, h) => ({ head: h, dir: `PREGATE-GREEN/${pr}`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 }),
          security: () => [], budget: { budgetMs: 1e6, hardBudgetMs: 1e7, carryMaxMs: 1e7, clock: () => 1e6 } };
        collectPrFacts(prs, deps);
        cache.flush(true);
        return read.sort();
      };
      const cold = tick(), warm = tick();
      registry = new Map([...registry, [NEW, 'ops']]);
      const added = tick(), after = tick();
      registry = new Map([...registry, ['UNRELATED-SCENE', 'ops']]);
      const unrelated = tick();
      registry = new Map([...registry, [LOWER, 'ops']]);
      const lower = tick();
      // Rows written before this change carry no names: a registration still re-reads them.
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { rows: Record<string, { facts: { diffNames?: string[] } }> };
      for (const row of Object.values(saved.rows)) delete row.facts.diffNames;
      writeFileSync(file, JSON.stringify(saved));
      registry = new Map([...registry, ['ONE-MORE-SCENE', 'ops']]);
      const unknown = tick();
      ctx.recorder.event('sign-cache.scene-names', { cold, warm, added, after, unrelated, lower, unknown });
      assert.deepEqual({ cold, warm, added, after, unrelated, lower, unknown }, { cold: prs, warm: [], added: [2], after: [], unrelated: [], lower: [2], unknown: [1, 2, 4] });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  },
}];
