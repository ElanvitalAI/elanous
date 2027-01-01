// 12-28: 47 saved refusals said «no cited landing holds main's text». The scene was changed on main after every pull request the cell cites, so no run at a
// landed head could ever count. Real: a small git repository, the judge's round, the rule for a run on main, the memory on disk. Synthetic: the desk, the runs.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { sceneRunOnMain, sceneRunsMoreThan } from '../../../kit/requirement-judge/scene-on-main.js';
import { gitSceneSourceAt, sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';

const ID = 'SCENE-MEASURED-ON-MAIN', SCENE = 'SETTLED-FORMULA-ONE', LIB = 'src/kit/sample-lamp.ts', DATA = 'graphs/policies/sample-lamp-table.yaml', PRODUCT = 'src/kit/requirement-judge/contract-evidence.ts';
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const contract = (thing: string): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: `The colour of ${thing} is bound to its head`, security4: 'none', proof }],
  edges: [{ id: 'E1', case: `Another head paints ${thing}`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `Load the ledger about ${thing}`, proof }] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A run of today\'s scene on main counts for a cell whose landings hold older texts, and nothing weaker does', async run(ctx) {
  const failures: string[] = [], want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
  const module = sceneModule('supervisors', SCENE)!, real = readFileSync(join(process.cwd(), module), 'utf8');
  const repo = mkdtempSync(join(ctx.universeRoot, 'on-main-repo-'));
  const hq = `${repo}.git`; // headquarters' repository has no working folder: only there does git refuse a relative name
  const git = (args: readonly string[], opts?: { input?: string }) => { const r = spawnSync('git', ['-C', hq, ...args], { encoding: 'utf8', input: opts?.input, timeout: 20_000 }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
  const g = (...args: string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 20_000 }).trim();
  const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  const commit = (title: string): string => { g('add', '-A'); g('commit', '-qm', title); return g('rev-parse', 'HEAD'); };
  const sceneText = (n: number): string => `// text ${n}\nimport '../../../kit/sample-lamp.js';\n${real}`;
  g('init', '-qb', 'main'); g('config', 'user.name', 'Scene'); g('config', 'user.email', 'scene@invalid');
  put(module, sceneText(0)); // 12-29: an import of the repository's own top folder became the names `./index.ts` and `./.ts`, git died on them, and every run on main of 2,000-file scenes was thrown away.
  put(LIB, `import '../..';\nimport '../../';\nexport const table = '${DATA}';\n`); put(DATA, 'lamp: red\n'); put('notes.txt', 'a\n'); commit('base');
  const landing = (name: string, text: number): string => { g('checkout', '-qb', name, 'main'); put(module, sceneText(text)); const head = commit(name); g('checkout', '-q', 'main'); return head; };
  const one = landing('one', 1), two = landing('two', 2);
  g('merge', '-q', '--no-ff', '-m', 'land one (#301)', one);
  put(module, sceneText(3)); const onlyOne = commit('today\'s text');
  g('merge', '-q', '--no-ff', '-s', 'ours', '-m', 'land two (#302)', two);
  const both = g('rev-parse', 'HEAD');
  put('notes.txt', 'b\n'); const today = commit('something else');
  const branch = (name: string, path: string, text: string): string => { g('checkout', '-qb', name, today); put(path, text); const head = commit(name); g('checkout', '-q', 'main'); return head; };
  const sceneAgain = branch('scene-again', module, sceneText(4)), libAgain = branch('lib-again', LIB, 'export const table = 0;\n'), dataAgain = branch('data-again', DATA, 'lamp: blue\n');
  g('checkout', '-qb', 'beside', today); put('side.txt', 'x\n'); const beside = commit('never landed'); g('checkout', '-q', 'main');
  const mains = Array.from({ length: 6 }, (_, i) => { put('notes.txt', `round ${i}\n`); return commit(`main moves on ${i}`); });
  g('clone', '-q', '--bare', repo, hq);

  type Case = { thing?: string; main?: string; ranAt?: string; verdict?: string; empty?: boolean; seeds?: number; refuse?: boolean; cells?: number; rounds?: number; everyMin?: number; mains?: readonly string[]; filesMax?: number };
  const start = Math.floor(Date.now() / 60_000) * 60_000;
  const judge = async (c: Case) => {
    const root = mkdtempSync(join(ctx.universeRoot, 'on-main-')), main = c.main ?? today, asks: Array<Record<string, string>> = [], signed: string[] = [], perRound: number[] = [];
    const ids = Array.from({ length: c.cells ?? 1 }, (_, i) => `L${i + 1}`);
    const cells = new Map(ids.map((id, i): [string, CellIn] => [id, { id, title: `${c.thing ?? 'the lamp'} ${i + 1}`, status: 'yellow', contract: contract(`${c.thing ?? 'the lamp'} ${i + 1}`),
      evidence: `#301 #302\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0` }]));
    const facts = new Map(([[301, one], [302, two]] as const).map(([pr, head]): [number, PrFacts] => [pr, { pr, merged: true, landedHead: head, files: [PRODUCT, module], securityFindings: [],
      binding: { declared: ids, title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT], grade: 'L2' } } as PrFacts]));
    const runs = (pr: number, head: string, verdict: string) => Array.from({ length: c.seeds ?? 5 }, (_, i) => i + 1).map(seed => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${SCENE}`,
      summary: { scenarios: c.empty ? [] : (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, verdict, actual: verdict })) } }));
    const summaries = [...runs(301, one, 'pass'), ...runs(302, two, 'pass'), ...(c.ranAt ? runs(301, c.ranAt, c.verdict ?? 'pass') : [])] as unknown as ReturnType<NonNullable<ButlerPorts['simSummaries']>>;
    let why = '', evidence = '', onMain: number | undefined;
    for (let round = 0; round < (c.rounds ?? 1); round++) {
      const before = asks.length;
      const ports = { memory: fileMemory(join(root, 'state')), merged: new Set(facts.keys()), readCell: (id: string) => cells.get(id)!, freshFacts: () => facts,
        sign: (id: string, text: string, _expected: unknown, _by: unknown, write: (go: () => void) => void) => { write(() => { cells.set(id, { ...cells.get(id)!, status: 'green', evidence: text, updatedBy: 'JUDGE-BUTLER' }); signed.push(id); evidence = text; }); },
        desk: { submit: (kind: string, params: Record<string, string>) => { if (kind === 'sim-scene') asks.push(params); return { key: `${kind}-${params.cell}`, reused: false, status: 'queued' }; }, collect: () => [] },
        expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null, cellReviewContext: { stateRoot: root, repo: hq, main: c.mains?.[round] ?? main, undoRoot: () => join(root, 'undo') }, simSourceAt: gitSceneSourceAt(hq), simSummaries: () => summaries, sceneRunsMoreThan: (at: string, file: string, max: number) => sceneRunsMoreThan(git, at, file, max), sceneRunOnMain: (run: Parameters<typeof sceneRunOnMain>[1]) => sceneRunOnMain(git, run), doorHoldMs: 0,
        judgeCriterion: async (input: Parameters<typeof quotingReader>[0]) => {
          const answer = await quotingReader(input);
          return c.refuse ? { ...answer, requirements: answer.requirements.map(q => ({ ...q, fulfilled: false, reason: 'The scene does not measure this' })) } : answer;
        } } as unknown as ButlerPorts;
      const r = await withPolicies({ scene_on_main_files_max: c.filesMax ?? 100 }, () => runTick({ now: new Date(start + round * (c.everyMin ?? 10) * 60_000), version: '9.9.9', main: c.mains?.[round] ?? main, cells: ids.map(id => cells.get(id)!), prFacts: facts, holds: [], blocks: [], hands: [] }, ports));
      const kept = join(fileMemory(join(root, 'state')).root, 'cases.jsonl'); // the reason of a cell whose run was asked for stands here
      why = [...[...r.signRefused, ...r.notSigned].map(x => x.why), existsSync(kept) ? readFileSync(kept, 'utf8') : ''].join(' | '); onMain = r.sceneAsks?.onMain; perRound.push(asks.length - before);
    }
    return { signed, asks, why, evidence, onMain, perRound };
  };
  const refused = async (label: string, c: Case, says?: RegExp) => { const got = await judge(c); want(`${label}: not signed`, [], got.signed); if (says && !says.test(got.why)) failures.push(`${label}: the reason is «${got.why.slice(0, 400)}»`); return got; };

  const counts = await judge({ ranAt: both });
  want('a run of today\'s scene on a main commit with both landings counts', ['L1'], counts.signed);
  if (!counts.signed.length) failures.push(`the judge said «${counts.why.slice(0, 900)}»`);
  want('the green names the main commit it was measured on', true, counts.evidence.includes(`measured on main ${both.slice(0, 12)}`));
  await refused('the scene has changed again since the run', { ranAt: both, main: sceneAgain });
  await refused('a source file the scene runs has changed since', { ranAt: both, main: libAgain }, /sample-lamp\.ts has changed on main/u);
  await refused('a data file the scene runs has changed since', { ranAt: both, main: dataAgain }, /sample-lamp-table\.yaml has changed on main/u);
  await refused('one cited landing is not contained', { ranAt: onlyOne }, /does not contain #302/u);
  await refused('the commit never was on main', { ranAt: beside }, /is not a commit of main/u);
  await refused('a run with zero cases', { ranAt: both, empty: true });
  await refused('four of five seeds', { ranAt: both, seeds: 4 });
  const red = await refused('the scene fails on main', { ranAt: both, verdict: 'regression' }, /does not pass/u);
  want('a scene that fails on main is not asked for again', 0, red.asks.filter(a => a.on_main).length);
  await refused('a reader who does not see the claim measured still refuses', { ranAt: both, refuse: true });
  for (const thing of ['the payment', 'the password', 'the permission of the lamp', 'the deletion of the lamp', 'the customer lamp']) {
    const got = await refused(`${thing}, a guarded cell`, { ranAt: both, thing });
    want(`${thing}: nothing is asked for on main`, 0, got.asks.filter(a => a.on_main).length);
  }
  const ask = await refused('no run on main yet', {}, /a run on main is needed/u);
  want('the run is asked for on today\'s main', [[today, today, '301', 'L1']], ask.asks.map(a => [a.head, a.on_main, a.pr, a.cell]));
  const many = await judge({ cells: 5, rounds: 3 });
  want('three a round, each cell once for this main', [[3, 2, 0], 5], [many.perRound, new Set(many.asks.map(a => a.cell)).size]);
  // 12-31: 62 cells were told «waiting for a scene run on main» although nobody asked for one again, and what their scene proof lacked was not said.
  const LACKS = /This cell needs its scene proof: it has not been measured yet/u;
  const wide = await refused('a scene that runs more files than the limit', { filesMax: 1, rounds: 2 }, LACKS);
  want('no run on main is asked for a scene that runs too many files', 0, wide.asks.filter(a => a.on_main).length);
  if (!/runs more than 1 files/u.test(wide.why)) failures.push(`the limit is not named: «${wide.why.slice(-300)}»`);
  const used = await refused('three runs on main did not count', { rounds: 6, everyMin: 180, mains }, LACKS);
  want('the same text is asked for three times', [1, 1, 1, 0, 0, 0], used.perRound);
  const last = used.why.split('"schema"').at(-1)!;
  if (/Waiting for a scene run on main/u.test(last)) failures.push(`a run nobody asks for is still waited for: «${last.slice(0, 400)}»`);
  ctx.recorder.event('judge.scene-on-main', { signed: counts.signed, perRound: many.perRound });
  return failures.length ? simWorldFailure(failures.join(' ')) : { ok: true };
} }];
