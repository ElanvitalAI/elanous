import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { recordCellProofs } from '../../../kit/cell-proof/door.js';
import { askHash, cellProofRound, contractHash, proofHashes, readProofRecords, writeProofRecord, type CellProof, type SceneResult } from '../../../kit/cell-proof/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { runDoor } from '../../../kit/grid/green-verify-live.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'READER-TAKES-THE-RUN-THAT-ANSWERED', REF = 'judge/KEEP-ITEM', SOURCE = 'src/ux-sim/sim-world/judge/keeper.ts', PRODUCT = 'src/kit/keep-item.ts';
const method = { kind: 'sim', ref: REF, status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' }, core: [{ id: 'C1', claim: 'Keep the item', security4: 'none', proof: method }],
  edges: [{ id: 'E1', case: 'Keep an empty item', expect: 'pinned', proof: method }], universe: [{ id: 'U1', universe: 'test', event: 'Send the item through keep', proof: method }] };

const run: SimWorldScenario['run'] = async ctx => {
  const repo = mkdtempSync(join(ctx.universeRoot, 'answered-')), git = gitAt(repo), g = (...a: string[]): string => { const r = git([...SMART_MERGE_IDENTITY, ...a]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const put = (f: string, body: string): void => { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), `${body}\n`); };
  const commit = (subject: string): string => { g('add', '.'); g('commit', '-qm', subject); return g('rev-parse', 'HEAD'); };
  g('init', '-q'); put(PRODUCT, "export const keep = value => '';"); const parent = commit('before');
  put(PRODUCT, 'export const keep = value => value;'); put(SOURCE, "import { keep } from '../../../kit/keep-item.js';\nif (keep('item') !== 'item') throw Error('item lost');");
  put('src/ux-sim/worlds/packs/judge/keep.yaml', `schema: 1\nworld: judge\nscenarios:\n  - id: KEEP-ITEM\n    module: ${SOURCE}`);
  const landed = commit('Keep the item (#101)'); g('update-ref', 'refs/remotes/origin/main', landed);
  const one = (green: boolean): SceneResult[] => [{ scene: REF, green, crash: false, seconds: 1, line: green ? '' : 'the item is lost' }], rows = ['C1', 'E1', 'U1'];
  const history = { 'could not measure': ['proved', 'cannot-measure'], 'red later': ['proved', 'main-red', 'cannot-measure'], 'never answered': ['cannot-measure'] } as const;
  const seen: Record<string, unknown> = {};
  for (const [name, runs] of Object.entries(history)) {
    const root = mkdtempSync(join(ctx.universeRoot, 'store-')), cell = { id: 'KEEP-ITEM', title: 'Keep what arrived', doneCriterion: 'Return the same item', contract };
    const ask = { v: 1, cell: cell.id, contractHash: contractHash(contract), version: 'one', pr: 101, parent, commit: landed, main: landed, scenes: [REF], reverted: [PRODUCT], kept: [] } as const;
    runs.forEach((outcome, i) => writeProofRecord(root, { ...ask, kind: 'proof', askHash: askHash(ask), outcome, cause: outcome === 'cannot-measure' ? 'the scene does not run on main' : '', with: one(true), without: one(false), onmain: one(outcome === 'proved'), seconds: i + 1,
      ...proofHashes(repo, landed, [REF], [PRODUCT]), at: new Date(Date.UTC(2026, 11, 30, i)).toISOString() } as CellProof));
    let given = 'none'; const own = (args: string[]): { line?: unknown; why: string } => { given = (JSON.parse(readFileSync(args[args.indexOf('--proof') + 1]!, 'utf8')) as CellProof).outcome; return { why: 'played' }; };
    runDoor({ kind: 'read', host: '', cells: [cell.id], limitMs: 1000, version: 'one', repo, stampRoot: root, root } as never, undefined, own as never);
    const answer = recordCellProofs([{ kind: 'reading', cell: cell.id, contractHash: contractHash(contract), proofCommit: landed, readers: [1, 2].map(n => ({ conversation: `turn-${n}`, brain: 'reader', rows: rows.map(row => ({ row, seen: true, line: "if (keep('item') !== 'item') throw Error('item lost');", hole: 'none', text: '' })), goal: { covers: 'whole', text: '' } })) }],
      { repo, root, now: () => new Date('2026-12-30T12:00:00Z'), cell: () => cell as never, register: () => {}, onBoard: () => true })[0]!;
    const state = cellProofRound(repo, landed, () => root)(cell.id, contract, [101], () => true);
    seen[name] = { given, stored: answer.stored, readings: readProofRecords(root).filter(r => r.kind === 'reading').length, state: state.state };
  }
  const want = { 'could not measure': { given: 'proved', stored: true, readings: 1, state: 'accepted' }, 'red later': { given: 'main-red', stored: false, readings: 0, state: 'refused' }, 'never answered': { given: 'cannot-measure', stored: false, readings: 0, state: 'waits' } };
  const diff = Object.entries(want).flatMap(([name, w]) => JSON.stringify(seen[name]) === JSON.stringify(w) ? [] : [`${name}: ${JSON.stringify(seen[name])}, expected ${JSON.stringify(w)}`]);
  return diff.length ? { ok: false, diff: diff.join(' · ') } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A run that could not measure hides no good proof from its readers, and a red one is never read', run }];
