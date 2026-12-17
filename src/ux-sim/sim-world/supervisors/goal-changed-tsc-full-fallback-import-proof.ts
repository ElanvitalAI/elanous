// GOAL-CHANGED-TSC-FULL-FALLBACK-IMPORT-PROOF (CHANGED-TSC-FULL-FALLBACK-IMPORT · 0.4.18 P0 · OP 12-17 05:0x).
// One literal `.cjs` import anywhere in the tree (12-16 #46982 src/platform/win-node-install.ts → ./win-powershell-child.cjs) must not
// send every PR's changed-tsc to the whole program. Over a synthetic tree (injected files · the real reverse-import graph and the real
// radius planner with the live tsc-radius policy):
//   C1 a change far from the .cjs importer plans «affected» (not full) · E1 `./x.mjs` with a same-named `.mts` source is the edge to it
//   (a change of the .mts reaches its importer) · E2 a truly missing literal `.ts` import is still a failure (full · never a smaller set)
//   U1 the pregate receipt reads the plan from the changed-tsc output: a full fallback names its reason and the file.
import { reverseImportAffectedRoots } from '../../../self-implement/pwa-import-graph.js';
import { planRadius } from '../../../kit/tsc-radius/index.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { changedTscPlanOf } from '../../../kit/tsc-radius/plan-evidence.js';
import type { SimWorldScenario } from '../types.js';

const TREE: Record<string, string> = {
  'src/platform/win-node-install.ts': "export { spawnWindowsPowerShell } from './win-powershell-child.cjs';\nexport const x = 1;\n",
  'src/platform/use-install.ts': "import { x } from './win-node-install.js';\nexport const y = x;\n",
  'src/kit/far/a.ts': 'export const a = 1;\n',
  'src/kit/far/b.ts': "import { a } from './a.js';\nexport const b = a;\n",
  'src/kit/esm/mod.mts': 'export const m = 1;\n',
  'src/kit/esm/use-mod.ts': "import { m } from './mod.mjs';\nexport const u = m;\n",
};
// the JavaScript files on «disk» (readable, not listed as TS sources): the .cjs leaf exists · `gone.cjs` does not
const JS_ON_DISK: Record<string, string> = { 'src/platform/win-powershell-child.cjs': 'module.exports = {};\n' };
const GONE_CJS: Record<string, string> = { ...TREE, 'src/kit/far/d.ts': "export { z } from './gone.cjs';\n" };
const BROKEN: Record<string, string> = { ...TREE, 'src/kit/far/c.ts': "import { gone } from './gone.js';\nexport const c = gone;\n" };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHANGED-TSC-FULL-FALLBACK-IMPORT-PROOF',
  title: 'C1 E1 E2 U1 · a literal .cjs import does not force the whole program; a real missing import still does; the receipt names the reason',
  async run(ctx) {
    const policy = loadTscRadiusPolicy().radius;
    const graph = (tree: Record<string, string>) => ({ listFiles: () => Object.keys(tree), readFile: (p: string) => {
      const all = { ...tree, ...JS_ON_DISK };
      const rel = Object.keys(all).find((k) => p.endsWith(`/${k}`));
      if (rel === undefined) throw new Error(`ENOENT ${p}`);
      return all[rel]!;
    } });
    const plan = (tree: Record<string, string>, changed: string[]) => planRadius({
      changed, listedSources: Object.keys(tree).length,
      affectedRoots: (ts) => { const r = reverseImportAffectedRoots(ctx.universeRoot, ts, graph(tree)); return r.failure !== undefined || !r.roots ? { failure: r.failure ?? 'no roots' } : { roots: r.roots }; },
      ambientChanged: () => [], promotions: () => [],
    }, { ...policy, hubMaxRoots: 100, hubMaxRootFraction: 1 });
    const far = plan(TREE, ['src/kit/far/a.ts']);
    const esm = reverseImportAffectedRoots(ctx.universeRoot, new Set(['src/kit/esm/mod.mts']), graph(TREE));
    const broken = plan(BROKEN, ['src/kit/far/a.ts']);
    const goneCjs = plan(GONE_CJS, ['src/kit/far/a.ts']);
    const raw = [
      '[tsc-gate] changed-tsc widened=unknown reason=exported-type-change; full tsc: 루트 계산 실패: src/platform/win-node-install.ts 의 리터럴 import ./win-powershell-child.cjs 해석 실패',
      '[tsc-gate] root-plan {"mode":"full","roots":null,"promoted":true,"reason":"루트 계산 실패: src/platform/win-node-install.ts 의 리터럴 import ./win-powershell-child.cjs 해석 실패"}',
    ].join('\n');
    const evidence = changedTscPlanOf(raw);
    const affected = changedTscPlanOf('[tsc-gate] root-plan {"mode":"affected","roots":["src/a.ts","src/b.ts"],"reason":"reverse-import"}');
    ctx.recorder.event('sup:changed-tsc-fallback', { far, esmRoots: esm.roots ? [...esm.roots] : esm.failure, broken, evidence, affected });
    const checks: Array<[string, boolean]> = [
      ['C1 a far change with a .cjs import in the tree plans affected', far.mode === 'affected'],
      ['E1 .mjs → same-named .mts is the edge (its importer is a root)', !!esm.roots && esm.roots.has('src/kit/esm/use-mod.ts')],
      ['r1 a missing ./gone.cjs is unresolved → full (doubt → whole program)', goneCjs.mode === 'full' && goneCjs.reason.startsWith('roots-failed:') && goneCjs.reason.includes('gone.cjs')],
      ['E2 a real missing literal import still goes full (roots-failed)', broken.mode === 'full' && broken.reason.startsWith('roots-failed:') && broken.reason.includes('gone.js')],
      ['U1 the receipt plan names a full fallback reason and its file', evidence?.mode === 'full' && evidence.file === 'src/platform/win-node-install.ts' && !!evidence.reason?.includes('win-powershell-child.cjs')],
      ['U1 an affected plan reads its root count', affected?.mode === 'affected' && affected.roots === 2],
    ];
    const bad = checks.filter(([, ok]) => !ok).map(([n]) => n);
    return bad.length ? { ok: false, diff: `${bad.join(' | ')} :: ${JSON.stringify({ far, esm: esm.failure ?? [...(esm.roots ?? [])], broken, evidence })}` } : { ok: true };
  },
}];
