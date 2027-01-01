import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import type { CellProof, ProveAsk } from '../../../kit/cell-proof/index.js';
import { readProofRecords } from '../../../kit/cell-proof/index.js';
import { recordCellProofs } from '../../../kit/cell-proof/door.js';
import { askAgain, proveAsk, proveCell } from '../../../kit/cell-proof/prove.js';
import { AWAY } from '../../../kit/grid/green-verify.js';
import type { SceneRun } from '../../../kit/undo-records/measure.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'ONE-CELL-MEASURED-ON-A-SERVER', REF = 'supervisors/SEND-ONCE', SCENE = 'src/ux-sim/sim-world/supervisors/send-once.ts';
const SEND = 'src/kit/send.ts', PACK = 'src/ux-sim/worlds/packs/supervisors/SEND-ONCE.yaml', COUNT = 'src/kit/count.ts', FRESH = 'src/kit/fresh.ts';
const proof = { kind: 'sim', ref: REF, status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'A letter leaves once', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'A second press sends nothing', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'Two presses arrive', proof }] };

/** A repository with one landing per case. The run of a scene is a stand-in that reads the files of the folder it is given, as a scene does. */
export const run: SimWorldScenario['run'] = async ctx => {
  const failures: string[] = [], same = (what: string, seen: unknown, expected: unknown): void => { if (JSON.stringify(seen) !== JSON.stringify(expected)) failures.push(`${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(seen)}`); };
  const root = mkdtempSync(join(ctx.universeRoot, 'prove-'));
  const repository = (name: string) => {
    const repo = join(root, name); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]): string => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    git('init', '-q');
    return { repo, git, land(subject: string, files: Record<string, string>): string {
      for (const [path, text] of Object.entries({ ...files, ...(files[SCENE] ? { [PACK]: `schema: 1\nworld: supervisors\nscenarios:\n  - id: SEND-ONCE\n    module: ${SCENE}\n` } : {}) })) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); }
      git('add', '.'); git('commit', '-qm', subject); const at = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', at); return at;
    } };
  };
  const text = (at: string, file: string): string => existsSync(join(at, file)) ? readFileSync(join(at, file), 'utf8') : '';
  /** Green while the letter leaves once; a caller of an export that is gone does not load. */
  const scene = (at: string): SceneRun => {
    const send = text(at, SEND), broken = send.includes('count(') && !text(at, COUNT).includes('export const count');
    return { status: broken || send.includes('once') ? (broken ? 'red' : 'green') : 'red', firstRedLine: broken ? "SyntaxError: Export named 'count' not found" : send.includes('once') ? '' : 'C1 a letter leaves once: expected 1, observed 2', runId: 'r', numbers: {} };
  };
  let clock = 0;
  const measure = (repo: string, ask: ProveAsk, over: Partial<Parameters<typeof proveCell>[1]> = {}): CellProof => proveCell(ask, { repo, run: scene, now: () => clock += 100, wallMs: 60_000, host: 'server', ...over });
  const asked = (repo: string, git: (...a: string[]) => string, prs: number[]): ProveAsk | string => proveAsk({ id: 'SEND-ONCE', contract }, '9.9.9', prs, repo, git('rev-parse', 'refs/remotes/origin/main'), ref => ref === REF ? SCENE : null);
  const must = (ask: ProveAsk | string): ProveAsk => { if (typeof ask === 'string') throw new Error(`not asked: ${ask}`); return ask; };
  const short = (p: CellProof): unknown[] => [p.outcome, p.without.map(r => r.green ? 'green' : r.crash ? 'broken' : 'red'), p.reverted];

  // C1: from the board row to a line the store takes
  const plain = repository('plain');
  plain.land('before', { [SEND]: 'send twice\n', 'src/kit/other.ts': 'x\n' });
  plain.land('An unrelated change (#7)', { 'src/kit/other.ts': 'y\n' });
  plain.land('A letter leaves once (#8)', { [SEND]: 'send once\n', [FRESH]: 'new\n', [SCENE]: 'scene\n' });
  plain.land('Later work (#9)', { 'src/kit/other.ts': 'z\n' });
  const ask = must(asked(plain.repo, plain.git, [7, 8])), proved = measure(plain.repo, ask);
  same('the landing that brought the scene is asked, with its changed and its new files', [ask.pr, ask.reverted, ask.kept], [8, [SEND], [FRESH]]);
  same('the change taken out turns the scene red', short(proved), ['proved', ['red'], [SEND]]);
  same('the red text is kept', proved.without[0]?.line, 'C1 a letter leaves once: expected 1, observed 2');
  const stored = recordCellProofs([proved], { repo: plain.repo, root: join(root, 'hq'), now: () => new Date('2026-12-25T06:00:00.000Z'), cell: id => ({ id, contract }), register: () => {}, onBoard: () => false });
  same('headquarters takes the answer of the server', stored, [{ cell: 'SEND-ONCE', kind: 'proof', stored: true, outcome: 'proved' }]);
  same('no folder of the measurement is left', plain.git('worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).length, 1);
  same('the folder a person works in is not touched', plain.git('status', '--porcelain'), '');
  same('the same ask twice gives the same answer', short(measure(plain.repo, ask)), short(proved));

  // E1: what is not a proof
  same('a scene that never looks at the change', short(measure(plain.repo, ask, { run: () => ({ status: 'green', firstRedLine: '', runId: 'r', numbers: {} }) })), ['scene-does-not-measure', ['green'], [SEND]]);
  same('no time left', [measure(plain.repo, ask, { wallMs: 0 })].map(p => [p.outcome, p.cause]), [['cannot-measure', 'out of time']]);
  same('a commit that this server does not have', [measure(plain.repo, { ...ask, main: 'a'.repeat(40) })].map(p => [p.outcome, p.cause]), [['cannot-measure', 'a commit of the ask is not on this server']]);
  same('a test file is never taken back', measure(plain.repo, { ...ask, reverted: ['src/kit/send.test.ts'] }).cause, 'the ask names no product file to take back');
  const lacks = (nth: number): unknown[] => { let run = 0; const p = measure(plain.repo, ask, { run: at => ++run >= nth ? { status: 'red', firstRedLine: 'tool missing: pages packages', runId: 'r', numbers: {} } : scene(at) }); return [p.outcome, p.cause, AWAY.test(p.cause)]; };
  const elsewhere = ['cannot-measure', 'this server lacks what the scene needs: pages packages', true];
  same('a server without the tool: at the landing, without the change, on main: never red, never a proof, and the cell goes to another server', [1, 2, 3].map(lacks), [elsewhere, elsewhere, elsewhere]);
  let runs = 0;
  same('red once and green once on main is no answer', [measure(plain.repo, ask, { run: at => ++runs === 3 ? { status: 'red', firstRedLine: 'C1 late', runId: 'r', numbers: {} } : scene(at) })].map(p => [p.outcome, p.cause]), [['cannot-measure', 'red once and green once on main']]);
  same('a landing that the scene does not look at', short(measure(plain.repo, must(asked(plain.repo, plain.git, [7])))), ['scene-does-not-measure', ['green'], ['src/kit/other.ts']]);
  same('a scene without a file on main', proveAsk({ id: 'SEND-ONCE', contract }, '9.9.9', [8], plain.repo, ask.main, () => null), `the scene ${REF} is not on main`);
  plain.land('Two letters again (#10)', { [SEND]: 'send twice again\n' });
  same('broken by a later landing', short(measure(plain.repo, must(asked(plain.repo, plain.git, [8])))), ['main-red', ['red'], [SEND]]);

  // the build needs the changed file whole: its new export stays and the caller goes back
  const whole = repository('whole'), lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');
  whole.land('before', { [SEND]: `head\n${lines(12)}\nsend twice\n`, [COUNT]: `head\n${lines(12)}\nend\n` });
  whole.land('A letter leaves once (#11)', { [SEND]: `head count(1)\n${lines(12)}\nsend once\n`, [COUNT]: `head\nexport const count = 1;\n${lines(12)}\nend\n`, [SCENE]: 'scene\n' });
  const part = measure(whole.repo, must(asked(whole.repo, whole.git, [11])), { run: at => { const send = text(at, SEND), gone = !text(at, COUNT).includes('export const count') || !send.includes('count(');
    return gone ? { status: 'error', firstRedLine: 'Cannot find module', runId: '', numbers: {} } : scene(at); } });
  same('one change alone is taken out when the files cannot be', [part.outcome, part.reverted, /-send twice|\+send once/u.test(part.undone ?? '')], ['proved', [SEND], true]);

  // the scene came later, and the product file moved in between
  const later = repository('later');
  later.land('before', { [SEND]: `send twice\n${lines(12)}\nend\n` });
  const change = later.land('A letter leaves once (#12)', { [SEND]: `send once\n${lines(12)}\nend\n` });
  later.land('Another line (#13)', { [SEND]: `send once\n${lines(12)}\nnew end\n` });
  const arrival = later.land('The scene of the letter (#14)', { [SCENE]: 'scene\n' });
  const lateAsk = must(asked(later.repo, later.git, [12])), late = measure(later.repo, lateAsk);
  same('the state is that of the scene, the change that of the product', [lateAsk.commit === arrival, lateAsk.change?.commit === change, ...short(late)], [true, true, 'proved', ['red'], [SEND]]);

  // E2: main moved after the proof. Only the lines that the landing wrote make the whole measurement necessary again
  const moved = repository('moved'), hq = join(root, 'hq-moved');
  moved.land('before', { [SEND]: `send twice\n${lines(12)}\nend\n` });
  moved.land('A letter leaves once (#15)', { [SEND]: `send once\n${lines(12)}\nend\n`, [SCENE]: 'scene\n' });
  const keep = (p: CellProof) => recordCellProofs([p], { repo: moved.repo, root: hq, now: () => new Date('2026-12-25T06:00:00.000Z'), cell: id => ({ id, contract }), register: () => {}, onBoard: () => false })[0]?.stored;
  const last = (): CellProof | undefined => readProofRecords(hq).filter((r): r is CellProof => r.kind === 'proof').at(-1);
  const again = (): { ask: ProveAsk; runs: number; seen: CellProof } => {
    const ask = askAgain(must(asked(moved.repo, moved.git, [15])), last(), moved.repo); let runs = 0;
    const seen = measure(moved.repo, ask, { run: at => { runs++; return scene(at); } });
    return { ask, runs, seen };
  };
  const first = again(); same('the first time everything is run', [!!first.ask.prior, first.runs, first.seen.outcome, keep(first.seen)], [false, 3, 'proved', true]);
  moved.land('Another line of the same file (#16)', { [SEND]: `send once\n${lines(12)}\nnew end\n` });
  const beside = again(); same('another line of the same file moved: main alone', [!!beside.ask.prior, beside.runs, ...short(beside.seen), keep(beside.seen)], [true, 1, 'proved', ['red'], [SEND], true]);
  moved.land('A line above it (#17)', { [SEND]: `top\nsend once\n${lines(12)}\nnew end\n` });
  const above = again(); same('the lines of the landing moved down: main alone', [!!above.ask.prior, above.runs, above.seen.outcome, keep(above.seen)], [true, 1, 'proved', true]);
  moved.land('The same line once more (#18)', { [SEND]: `top\nsend once, by post\n${lines(12)}\nnew end\n` });
  const own = again(); same('the line of the landing changed: everything again', [!!own.ask.prior, own.runs, own.seen.outcome, keep(own.seen)], [false, 3, 'proved', true]);
  moved.land('The same line a second time (#19)', { [SEND]: `top\nsend once, by air\n${lines(12)}\nnew end\n` });
  const ownAgain = again(); same('the line of the landing changed again: everything again', [!!ownAgain.ask.prior, ownAgain.runs, ownAgain.seen.outcome, keep(ownAgain.seen)], [false, 3, 'proved', true]);
  moved.land('Broken beside it (#20)', { [SEND]: `top\nsend once, by air\n${lines(12)}\nnew end\n`, [SCENE]: 'scene, changed\n' });
  same('the scene changed: everything again', !!again().ask.prior, false);
  ctx.recorder.event('cell-proved', { plain: proved.outcome, whole: part.outcome, late: late.outcome });
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'One server measures one cell and headquarters takes its answer', run }];
