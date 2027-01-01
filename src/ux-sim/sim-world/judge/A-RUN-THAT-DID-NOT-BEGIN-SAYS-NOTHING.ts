// RUN-THAT-DID-NOT-START-IS-NOT-MEASURED (DIRECTOR 12-31): a scene whose process ended before it began has no colour. It was stored as a red: 11 proofs leaned on it,
// one cell stood as «red on main» and two as «not green at their own landing» because of it.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { proofHashes, readProofRecords, writeProofRecord, type CellProof, type ProveAsk } from '../../../kit/cell-proof/index.js';
import { askAgain, proveAsk, proveCell } from '../../../kit/cell-proof/prove.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SceneRun } from '../../../kit/undo-records/measure.js';
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const ID = 'A-RUN-THAT-DID-NOT-BEGIN-SAYS-NOTHING', REF = 'supervisors/KEEP-ONE', SCENE = 'src/ux-sim/sim-world/supervisors/keep-one.ts', PRODUCT = 'src/kit/keep-one.ts';
const NOTE = 'sandbox runner exited 1: a note of the program';
const proof = { kind: 'sim', ref: REF, status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'One item is kept', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'A second item is kept too', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'Two items arrive', proof }] };

/** The three places of a run (landing · without the change · main): in each of them the scene does not begin once. */
function measured(root: string, same: (what: string, seen: unknown, expected: unknown) => void): void {
  const repo = mkdtempSync(join(root, 'not-begun-')), git = (...args: string[]): string => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const land = (subject: string, files: Record<string, string>): void => {
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); }
    git('add', '.'); git('commit', '-qm', subject); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
  };
  git('init', '-q'); land('before', { [PRODUCT]: 'loses\n' });
  land('One item is kept (#8)', { [PRODUCT]: 'keeps\n', [SCENE]: 'scene\n', 'src/ux-sim/worlds/packs/supervisors/KEEP-ONE.yaml': `schema: 1\nworld: supervisors\nscenarios:\n  - id: KEEP-ONE\n    module: ${SCENE}\n` });
  const asked = proveAsk({ id: 'KEEP-ONE', contract }, '9.9.9', [8], repo, git('rev-parse', 'refs/remotes/origin/main'), ref => ref === REF ? SCENE : null);
  if (typeof asked === 'string') throw new Error(asked);
  let clock = 0;
  const measure = (ask: ProveAsk, colours: readonly ('green' | 'red' | 'dead')[]): CellProof => {
    let n = 0;
    const run = (): SceneRun => { const c = colours[Math.min(n++, colours.length - 1)]!; return { status: c === 'green' ? 'green' : 'red', firstRedLine: c === 'green' ? '' : c === 'dead' ? NOTE : 'C1 one item: expected 1, observed 0', runId: 'r', numbers: {} }; };
    return proveCell(ask, { repo, run, now: () => clock += 100, wallMs: 60_000, host: 'server' });
  };
  const short = (p: CellProof): unknown[] => [p.outcome, p.cause];
  const real = measure(asked, ['green', 'red', 'green']);
  same('a check that spoke is a red as before', short(real), ['proved', '']);
  same('not begun at the landing', short(measure(asked, ['dead'])), ['cannot-measure', 'the scene does not start at its own landing']);
  same('red at the landing stays what it is', short(measure(asked, ['red'])), ['cannot-measure', 'the scene is not green at its own landing']);
  same('not begun without the change', short(measure(asked, ['green', 'dead', 'green'])), ['cannot-measure', 'the scene does not start without the change']);
  same('not begun on main', short(measure(asked, ['green', 'red', 'dead'])), ['cannot-measure', 'the scene does not start on main']);
  same('red on main stays red on main', short(measure(asked, ['green', 'red', 'red'])), ['main-red', 'red on main now']);
  const old: CellProof = { ...real, without: [{ ...real.without[0]!, line: NOTE, crash: false }] };
  const store = join(root, 'old-store'); for (const record of [old, real]) writeProofRecord(store, record);
  same('a record from before is read as «not measured», and a real red as it was', readProofRecords(store).map(r => r.kind === 'proof' ? short(r) : r.kind), [['cannot-measure', 'the scene does not start without the change'], ['proved', '']]);
  const files = proofHashes(repo, asked.main, asked.scenes, []), carried = (last: CellProof): boolean => !!askAgain(asked, { ...last, ...files }, repo).prior;
  same('a new measurement takes over a real red, and never such a one', [carried(real), carried(old)], [true, false]);
}

const run: SimWorldScenario['run'] = async ctx => {
  const failures: string[] = [], same = (what: string, seen: unknown, expected: unknown): void => { if (JSON.stringify(seen) !== JSON.stringify(expected)) failures.push(`${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(seen)}`); };
  measured(ctx.universeRoot, same);
  if (failures.length) return { ok: false, diff: failures.join('\u2028') };
  return withSceneProofs(async ({ green, yellow, ran }) => {
    const before = { without: [ran(false, NOTE)] } as const, red = { repairs_red: 'the approval lost its evidence on 12-24' };
    await yellow('repair-leans-on-it', /does not start without the change/u, { proof: before, asked: 'without-red', instead: red });
    await yellow('main-never-began', /could not be measured: the scene does not start on main/u, { proof: { outcome: 'main-red', cause: 'red on main now', onmain: [ran(false, NOTE)] } });
    await yellow('main-is-red', /red on main/u, { proof: { outcome: 'main-red', cause: 'red on main now', onmain: [ran(false, 'C1')] } });
    await green('repair-with-its-red', { instead: red });
  })(ctx);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A run of a scene that did not begin is «not measured», neither a red nor a green', run }];
