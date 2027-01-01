// 1 January 2027: 744 runs in five hours measured 269 cells. One cell ran 18 times on the same files with the same answer, each time only because main had moved elsewhere,
// and cells that nobody had measured yet waited behind it. Real: the choice of the measuring command, the judge's view of the store, the store, git. Synthetic: the repository and the runs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { askHash, asksForRun, contractHash, proofHashes, writeProofRecord, type CellProof, type SceneResult } from '../../../kit/cell-proof/index.js';
import { verifyCells } from '../../../kit/grid/green-verify-live.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REF = 'judge/KEEP-ITEM', SOURCE = 'src/ux-sim/sim-world/judge/keep-item.ts', PRODUCT = 'src/kit/keep-item.ts', ADDED = 'src/kit/keep-more.ts', OLDER = 'src/kit/keep-older.ts', BESIDE = 'src/kit/keep-beside.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SAME-ANSWER-IS-NOT-MEASURED-AGAIN', title: 'A cell is not measured again on the same files only because main moved', async run(ctx) {
  const repo = mkdtempSync(join(ctx.universeRoot, 'same-answer-')), git = gitAt(repo), g = (...args: string[]): string => { const r = git([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const put = (file: string, body: string): void => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), `${body}\n`); }, commit = (subject: string): string => { g('add', '.'); g('commit', '-qm', subject); return g('rev-parse', 'HEAD'); };
  try {
    g('init', '-q'); put(PRODUCT, "export const keep = value => '';"); put(OLDER, 'export const older = 0;'); const first = commit('before');
    put(OLDER, 'export const older = 1;'); put(BESIDE, 'export const beside = 1;'); const parent = commit('An older change in another file (#100)');
    put(PRODUCT, 'export const keep = value => value;'); put(ADDED, 'export const more = 1;'); put('src/ux-sim/worlds/packs/judge/keep.yaml', `schema: 1\nworld: judge\nscenarios:\n  - id: KEEP-ITEM\n    module: ${SOURCE}`);
    put('src/ux-sim/worlds/expect/judge/keep.json', JSON.stringify({ schema: 1, entries: { [REF]: { expect: 'green' } } }));
    put(SOURCE, "import { keep } from '../../../kit/keep-item.js';\nkeep('item');"); const landed = commit('Keep the item (#101)');
    put('src/elsewhere.ts', 'export const other = 1;'); const second = commit('Something else (#102)');
    put('src/elsewhere.ts', 'export const other = 2;'); const main = commit('Something else again (#103)');
    const later = (file: string, body: string): string => { g('checkout', '-q', main); put(file, body); const at = commit(`${file} moves`); g('checkout', '-q', main); return at; };
    const product = later(PRODUCT, 'export const keep = value => value ?? 0;'), added = later(ADDED, 'export const more = 2;'), scene = later(SOURCE, "import { keep } from '../../../kit/keep-item.js';\nif (keep('item') !== 'item') throw Error('item lost');");
    const method = { kind: 'sim', ref: REF, status: 'exists' } as const, contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' }, core: [{ id: 'C1', claim: 'Keep the item', security4: 'none', proof: method }], edges: [], universe: [] };
    const green = (yes: boolean): SceneResult[] => [{ scene: REF, green: yes, crash: false, seconds: 1, line: yes ? '' : 'item lost' }], wrong: string[] = [];
    interface Run { readonly outcome: CellProof['outcome']; readonly cause?: string; readonly on?: string; /** it took back the older change */ readonly older?: true }
    const NO: Run = { outcome: 'scene-does-not-measure', cause: 'stays green without the product change' }, CANNOT: Run = { outcome: 'cannot-measure', cause: 'the scene is not green at its own landing' };
    const asked = (name: string, want: boolean, runs: readonly Run[], o: { at?: string; claim?: string; breaks?: boolean; evidence?: string } = {}): void => {
      const root = mkdtempSync(join(ctx.universeRoot, 'store-')), at = o.at ?? main, ask = { v: 1, cell: 'KEEP', contractHash: contractHash(contract), version: 'one', pr: 101, parent, commit: landed, scenes: [REF], reverted: [PRODUCT], kept: [ADDED] } as const;
      runs.forEach((r, n) => { const on = r.on ?? landed; const made = { ...ask, main: on, ...(r.older ? { pr: 100, parent: first, change: { commit: parent, parent: first }, reverted: [OLDER], kept: [BESIDE] } : {}) }; writeProofRecord(root, { ...made, kind: 'proof', askHash: askHash(made), outcome: r.outcome, cause: r.cause ?? '', with: green(r.outcome !== 'cannot-measure'), without: green(r.outcome !== 'proved'), onmain: green(true), seconds: 3,
        at: new Date(Date.UTC(2027, 0, 1, n)).toISOString(), ...proofHashes(repo, on, [REF], [...made.reverted, ...made.kept]) } as CellProof); });
      const now = o.claim ? { ...contract, core: [{ ...contract.core[0]!, claim: o.claim }] } : contract;
      const proposals = o.breaks ? { KEEP: { promise: contractHash(now), main: at, sceneFiles: proofHashes(repo, at, [REF], []).sceneFiles, breaks: [{ file: PRODUCT, from: 'export const keep = value => value;', to: "export const keep = value => '';" }], mainText: { [PRODUCT]: g('rev-parse', `${at}:${PRODUCT}`) } } } : {};
      const got = verifyCells({ board: [{ id: 'KEEP', title: 'KEEP', status: 'yellow', evidence: o.evidence ?? '#101', contract }].map(c => ({ ...c, contract: now })) as never, repo, main: at, stampRoot: root, sceneFile: () => SOURCE, organ: () => 'kit', loans: [], proposals: proposals as never }).some(c => c.cell === 'KEEP' && !c.first && asksForRun(c.state));
      ctx.recorder.event('green.same-answer', { name, got }); if (got !== want) wrong.push(`${name}: ${got ? 'measured' : 'not measured'}, expected ${want ? 'measured' : 'not measured'}`);
    };
    asked('a cell nobody measured', true, []);
    asked('the scene stays green without the change, and main moved elsewhere', false, [NO]);
    asked('the same answer on a later main', false, [NO, { ...NO, on: second }]);
    asked('the scene changed', true, [NO], { at: scene });
    asked('the product file changed', true, [NO], { at: product });
    asked('the added product file changed', true, [NO], { at: added });
    asked('the promise changed', true, [NO], { claim: 'Keep the item always' });
    asked('a change linked to the cell afterwards, that no run took back', true, [{ ...NO, older: true }], { evidence: '#100 #101' });
    asked('the same change as before, without the later link', false, [{ ...NO, older: true }], { evidence: '#100' });
    asked('an older change linked afterwards, that the next run would not take back either', false, [NO], { evidence: '#101 #100' });
    asked('a break nobody tried', true, [NO], { breaks: true });
    asked('a run that could not measure is made a second time', true, [CANNOT]);
    asked('and not a third time', false, [CANNOT, { ...CANNOT, on: second }]);
    asked('two runs with two causes', true, [CANNOT, { ...CANNOT, cause: 'the server went away', on: second }]);
    asked('a third run after the scene changed', true, [CANNOT, { ...CANNOT, on: second }], { at: scene });
    asked('a scene red on main keeps its own rule', true, [{ outcome: 'main-red', cause: 'red on main now' }], { at: product });
    return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
  } finally { rmSync(repo, { recursive: true, force: true }); }
} }];
