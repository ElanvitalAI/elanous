// 12-30: 43 of 135 scenes written down as red on main ran green there. The fault had been repaired in files the cell's landing never touched, so nobody asked again, for up to six days.
// Real: the judge's view of the store, the store, git. Synthetic: the repository and the runs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { askHash, cellProofRound, contractHash, proofHashes, writeProofRecord, type CellProof, type ProofState, type SceneResult } from '../../../kit/cell-proof/index.js';
import { needOf } from '../../../kit/grid/green-needs.js';
import { judgeCell, type PrFacts } from '../../../judge-butler/done-when.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOUR = 3_600_000, REF = 'judge/KEEP-ITEM', SOURCE = 'src/ux-sim/sim-world/judge/keep-item.ts', PRODUCT = 'src/kit/keep-item.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'RED-SCENE-IS-ASKED-THE-NEXT-DAY', title: 'A scene that was red on main is measured again after a day, even when none of its files moved', async run(ctx) {
  const repo = mkdtempSync(join(ctx.universeRoot, 'next-day-')), git = gitAt(repo), g = (...args: string[]): string => { const r = git([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const put = (file: string, body: string): void => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), `${body}\n`); }, commit = (subject: string): string => { g('add', '.'); g('commit', '-qm', subject); return g('rev-parse', 'HEAD'); };
  try {
    g('init', '-q'); put(PRODUCT, "export const keep = value => '';"); put('src/entry.ts', "export { keep } from './kit/keep-item.js';"); const parent = commit('before');
    put(PRODUCT, 'export const keep = value => value;'); put('src/ux-sim/worlds/packs/judge/keep.yaml', `schema: 1\nworld: judge\nscenarios:\n  - id: KEEP-ITEM\n    module: ${SOURCE}`);
    put(SOURCE, "import { keep } from '../../../kit/keep-item.js';\nif (keep('item') !== 'item') throw Error('item lost');"); const landed = commit('Keep the item (#101)');
    put('src/elsewhere.ts', 'export const repaired = true;'); const main = commit('The repair, in another file (#102)'), born = Number(g('show', '-s', '--format=%ct', main)) * 1000; g('update-ref', 'refs/remotes/origin/main', main);
    const method = { kind: 'sim', ref: REF, status: 'exists' } as const, contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' }, core: [{ id: 'C1', claim: 'Keep the item', security4: 'none', proof: method }], edges: [], universe: [] };
    const runs = (green: boolean): SceneResult[] => [{ scene: REF, green, crash: false, seconds: 1, line: green ? '' : 'item lost' }];
    const later = (name: string, file: string, body: string): string => { g('checkout', '-q', main); put(file, body); const at = commit(name); g('checkout', '-q', main); return at; };
    const product = later('the product moves', PRODUCT, 'export const keep = value => value ?? 0;'), scene = later('the scene moves', SOURCE, "import { keep } from '../../../kit/keep-item.js';\nif (keep('it') !== 'it') throw Error('item lost');");
    const wrong: string[] = [], want = (name: string, got: unknown, expected: unknown): void => { if (JSON.stringify(got) !== JSON.stringify(expected)) wrong.push(`${name}: ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`); };
    // Everything the old road asks for is there: without the red run the judge signs this cell.
    const cell = { id: 'KEEP', title: 'KEEP', status: 'yellow', evidence: '#101', contract }, facts = new Map([[101, { pr: 101, merged: true, landedHead: landed, files: [PRODUCT], securityFindings: [], reviewCoreClear: true, securityClear: true,
      binding: { declared: ['KEEP'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head: landed, dir: repo, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT], grade: 'L2' } } as unknown as PrFacts]]);
    want('the papers of the pull request alone sign', judgeCell(cell as never, facts).kind, 'sign');
    const seen = (name: string, o: { outcome: 'main-red' | 'proved'; hours: number; at?: string; promise?: string; then?: 'cannot-measure' }): { state: string; signs: boolean; need: string } => {
      const root = mkdtempSync(join(ctx.universeRoot, `${name}-`)), ask = { v: 1, cell: 'KEEP', contractHash: contractHash(contract), version: 'one', pr: 101, parent, commit: landed, main: landed, scenes: [REF], reverted: [PRODUCT], kept: [] } as const;
      const write = (outcome: CellProof['outcome'], hours: number): void => writeProofRecord(root, { ...ask, kind: 'proof', askHash: askHash(ask), outcome, cause: outcome === 'proved' ? '' : 'red on main now', with: runs(true), without: runs(false), onmain: runs(outcome === 'proved'), seconds: 3, at: new Date(born - hours * HOUR).toISOString(), ...proofHashes(repo, landed, [REF], [PRODUCT]) } as CellProof);
      write(o.outcome, o.hours); if (o.then) write(o.then, o.hours - 1);
      const now = o.promise ? { ...contract, core: [{ ...contract.core[0]!, claim: o.promise }] } : contract, s: ProofState = cellProofRound(repo, o.at ?? main, () => root)('KEEP', now, [101], () => true); ctx.recorder.event('judge.red-next-day', { name, state: s.state });
      return { state: s.state === 'waits' || s.state === 'refused' ? `${s.state}:${s.next ?? '-'}` : s.state, signs: judgeCell({ ...cell, contract: now } as never, facts, undefined, undefined, () => s).kind === 'sign',
        need: needOf({ id: 'KEEP', prs: [101], landed: [101], unbound: [], own: true, scenes: [REF], missing: [], state: s, product: true, live: false, redRests: name.startsWith('resting') })[0] };
    };
    const red = { outcome: 'main-red', hours: 1 } as const, asked = { state: 'refused:prove', signs: false, need: 'measure' };
    want('red an hour ago', seen('fresh', red), { state: 'refused:-', signs: false, need: 'repair' });
    want('red yesterday', seen('old', { ...red, hours: 25 }), asked);
    want('red yesterday, and its next run is not due', seen('resting', { ...red, hours: 25 }), { ...asked, need: 'repair' });
    want('red, and the product moved', seen('product', { ...red, at: product }), asked);
    want('red, and the scene moved', seen('scene', { ...red, at: scene }), asked);
    want('red, and the promise changed', seen('promise', { ...red, promise: 'Keep the item always' }), asked);
    want('red, and the last run could not measure', seen('unmeasured', { ...red, hours: 25, then: 'cannot-measure' }), asked);
    want('green yesterday is not asked for another run', seen('green', { outcome: 'proved', hours: 25 }), { state: 'waits:read', signs: true, need: 'measure' });
    return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
  } finally { rmSync(repo, { recursive: true, force: true }); }
} }];
