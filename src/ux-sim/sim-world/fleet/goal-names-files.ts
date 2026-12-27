// GOAL-NAMES-FILES — the real write node, a real git main and the real scheduler; only the brain's replies are synthetic. On 12-22 the
// rule «a subagent only takes work that names its files and its test» held back 265 of 271 waiting build goals: none was asked to name them.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dropGoalText, loadFleetConductorPolicy, nodePlace, nodeWrite, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { gitAnswer, readMainText } from '../../../kit/fleet-conductor/goal-names.js';
import { scheduled } from '../../../kit/fleet-conductor/subagent-scheduler.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const FILES: Record<string, string> = {
  'src/els/sidetab-read.ts': 'export const sidetabRows = (rows: string[]) => rows; // visible rows of the side tab\n',
  'src/els/sidetab-read.test.ts': "import { sidetabRows } from './sidetab-read.js';\nsidetabRows([]);\n",
  'src/els/plain.ts': 'export const plain = 1;\n',
  'src/bank/money.ts': 'export const money = 1; // rows\n',
};
async function world(root: string, status: 'routed' | 'verified', reply: (prompt: string) => string | null, readable = true, more: { files?: Record<string, string>; words?: Partial<GoalRow>; id?: string; second?: string; perTick?: number } = {}) {
  const repo = join(root, 'repo'), git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
  for (const [f, text] of Object.entries({ ...FILES, ...more.files })) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), text); }
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'main');
  const dir = join(root, 'loop-agents', 'fleet-conductor'), now = new Date('2026-12-22T13:00:00.000Z'), p = loadFleetConductorPolicy(); mkdirSync(dir, { recursive: true });
  const open = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic ceiling' }, { stateRoot: root }); assert.ok(open.ok, open.error);
  const id = more.id ?? 'SIDETAB-READ-VISIBLE-ROWS', steps = '\n\n1. Find where the behaviour lives.';
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, goals: Object.fromEntries([id, ...(more.second ? [more.second] : [])].map(id => [id, { id, title: 'The side tab reader returns rows that are not on screen', done: 'Only visible rows are returned.', version: 'sim', kind: 'implement', world: 'fleet',
    priority: 'P1', route: 'goal', why: '', status, at: now.toISOString(), attempts: 0, triedHosts: [], contract: simCellContract(id), ...(status === 'verified' ? { goal: `${id}\n\nTask: Return visible rows only.${steps}` } : {}), ...more.words }])) }));
  const prompts: string[] = [];
  const d = { dir, runId: 'names', now, policy: { ...p, yield: { ...p.yield, subagentShare: 1 }, write: { ...p.write, perTick: more.perTick ?? p.write.perTick } }, ports: { boards: () => ['sim'], boardList: () => [], brain: async (prompt: string) => { prompts.push(prompt); return reply(prompt); },
    mainText: words => readable ? readMainText((args, input) => { const r = spawnSync('git', ['-C', repo, ...args], input ? { input } : {}); return gitAnswer(args, r as { status: number | null; stdout: Buffer }); }, 'main', words) : null } satisfies Partial<ConductorPorts> as unknown as ConductorPorts } as ConductorDeps;
  const goal = (key = id): GoalRow => readLedger(d).goals[key]!;
  const change = (f: (g: GoalRow) => void) => { const l = readLedger(d); f(l.goals[id]!); writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l)); };
  return { d, goal, prompts, change, level: () => scheduled(d, goal()).level };
}
const task = (g: GoalRow): string => /^Task: .+$/m.exec(g.goal ?? '')?.[0] ?? '';
const PICK = 'Return visible rows only.\nFILES: src/els/sidetab-read.ts';
const scene = (id: string, title: string, body: (root: string) => Promise<Record<string, unknown>>): SimWorldScenario => ({ id, title, async run(ctx) {
  try { ctx.recorder.event('goal-names', await body(ctx.universeRoot)); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the written goal differs', diff: String(error).slice(0, 1500) }; }
} });

export const simWorldScenarios: SimWorldScenario[] = [
  scene('GOAL-NAMES-FILES', 'A new build goal is written with the file and the test main has for it, and a subagent may take it', async root => {
    const w = await world(root, 'routed', () => PICK); await nodeWrite(w.d);
    assert.equal(w.prompts.length, 1); assert.match(w.prompts[0]!, /\nsrc\/els\/sidetab-read\.ts\n/u); assert.doesNotMatch(w.prompts[0]!, /plain\.ts|sidetab-read\.test\.ts/u);
    assert.match(task(w.goal()), /^Task: Return visible rows only\. Files to change, all on main .+: src\/els\/sidetab-read\.ts\. Tests that name them: src\/els\/sidetab-read\.test\.ts\.$/u);
    assert.equal(w.level(), 'L2b');
    return { task: task(w.goal()), level: w.level() };
  }),
  scene('GOAL-NAMES-FILES-BACKLOG', 'A goal that already waits without names gets them once; its other words and its place in the queue stay', async root => {
    const w = await world(root, 'verified', () => PICK), before = w.level(), text = w.goal().goal!;
    w.change(g => { g.at = '2026-12-21T09:00:00.000Z'; g.rosterRank = 7; });
    await nodeWrite(w.d); const once = w.goal(); await nodeWrite(w.d);
    assert.deepEqual([once.at, once.rosterRank], ['2026-12-21T09:00:00.000Z', 7]);
    assert.deepEqual([before, w.level(), once.status, w.prompts.length], ['L3', 'L2b', 'verified', 1]);
    assert.equal(once.goal!.replace(/ Files to change.+$/m, ''), text); assert.equal(w.goal().goal, once.goal);
    const place = async (name: string, enrich: boolean) => {
      const q = await world(join(root, name), 'verified', () => PICK, true, { second: 'SECOND-GOAL', perTick: 1 });
      if (enrich) await nodeWrite(q.d);
      const launched: string[] = [];
      const ports = { ...q.d.ports, hosts: () => ['sim-a'], batchHost: () => ({ hostname: 'sim-a', cpus: 18, load1: 5, totalRamMb: 131072, freeRamMb: 120000 }), preemptible: () => true,
        throughput: () => ({ lands: null, target: null }), accountPin: () => ({ account: null, why: 'sim' }), openPrs: () => [], mainSubjectsRead: () => [],
        launch: (_host: string, _batch: string, goals: readonly { id: string }[]) => { launched.push(...goals.map(g => g.id)); return { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
      nodePlace({ ...q.d, ports });
      return launched;
    };
    const a = await place('before-place', false), b = await place('after-place', true);
    assert.deepEqual(a, ['SIDETAB-READ-VISIBLE-ROWS', 'SECOND-GOAL']);
    assert.deepEqual(b, ['SIDETAB-READ-VISIBLE-ROWS', 'SECOND-GOAL']);
    return { before, after: w.level() };
  }),
  scene('GOAL-NAMES-FILES-INVENTED', 'A path that is not on main, or was not offered, is not written: the goal says none was found and keeps its heavier body', async root => {
    const w = await world(root, 'routed', () => 'Return visible rows only.\nFILES: src/els/sidetab-reader.ts, src/els/plain.ts'); await nodeWrite(w.d);
    assert.match(task(w.goal()), /Files to change: not found \(\d+ files on main were looked at\); find them first\.$/u);
    assert.doesNotMatch(w.goal().goal!, /sidetab-reader|plain\.ts/u);
    assert.deepEqual([w.level(), w.goal().names?.files], ['L3', []]);
    return { task: task(w.goal()) };
  }),
  scene('GOAL-NAMES-FILES-MAIN-UNREAD', 'Main cannot be read, or the brain does not answer: the goal is written as before and is asked again later', async root => {
    const w = await world(join(root, 'unread'), 'routed', () => 'Return visible rows only.', false); await nodeWrite(w.d);
    assert.deepEqual([w.goal().status, w.goal().names, task(w.goal())], ['written', undefined, 'Task: Return visible rows only.']);
    const away = await world(join(root, 'away'), 'verified', () => null), text = away.goal().goal; await nodeWrite(away.d); await nodeWrite(away.d);
    assert.deepEqual([away.goal().goal, away.goal().names, away.prompts.length], [text, undefined, 2]);
    return { status: w.goal().status };
  }),
  scene('GOAL-NAMES-TEST-SEARCH-TRUTH', 'A spec file and a test that loads the file at run time are found; a test the search cannot see is not denied', async root => {
    const task1 = async (name: string, files: Record<string, string>, pick = PICK) => { const w = await world(join(root, name), 'routed', () => pick, true, { files: { 'src/els/sidetab-read.test.ts': 'export {};\n', 'src/els/plain.test.ts': "import './plain.js';\n", ...files } }); await nodeWrite(w.d); return task(w.goal()); };
    const spec = await task1('spec', { 'src/els/rows.spec.ts': "import {\n  sidetabRows,\n} from './sidetab-read';\n" });
    const late = await task1('late', { 'test/els/rows.test.mts': "const m = await import(`../../src/els/sidetab-read.js`);\n" });
    const spawned = await task1('spawned', { 'test/els/rows.test.ts': "Bun.spawnSync(['bun', 'src/els/sidetab-read.ts']);\n" });
    assert.match(spec, /Tests that name them: src\/els\/rows\.spec\.ts\.$/u); assert.match(late, /Tests that name them: test\/els\/rows\.test\.mts\.$/u);
    const jsx = await task1('jsx', { 'src/els/sidetab-view.jsx': 'export const sidetabRows = (rows) => rows; // visible rows of the side tab on screen\n', 'src/els/rows.test.jsx': "import { sidetabRows } from './sidetab-view';\nsidetabRows([]);\n" }, 'Return visible rows only.\nFILES: src/els/sidetab-view.jsx');
    const NONE = /Tests: none found\. Only relative imports in \*\.test and \*\.spec files were searched, so whether a test covers them is not known\.$/u;
    assert.match(spawned, NONE); assert.match(jsx, /Tests that name them: src\/els\/rows\.test\.jsx\.$/u);
    // A path that stands in a comment or in a string imports nothing; one test on main imports by no path at all.
    const words = await task1('words', { 'src/els/rows.test.ts': "// like './sidetab-read.js'\n/*\nimport './sidetab-read.js';\n*/\nexport const said = \"import './sidetab-read.js'\";\n" });
    const alone = await task1('alone', { 'src/els/plain.test.ts': 'export {};\n' });
    assert.match(words, NONE); assert.match(alone, /src\/els\/sidetab-read\.ts\. Tests: none found\./u);
    return { spec, late, spawned, jsx, words };
  }),
  scene('GOAL-NAMES-REAUTHOR-RETRY', 'A goal that is written again while the brain is away does not keep the old names, and is asked for new ones at the next tick', async root => {
    let away = false; const w = await world(root, 'routed', () => away ? null : PICK); await nodeWrite(w.d); assert.deepEqual(w.goal().names?.files, ['src/els/sidetab-read.ts']);
    away = true; w.change(g => { assert.ok(dropGoalText(w.d, g, true)); g.status = 'routed'; }); await nodeWrite(w.d); const without = w.goal();
    assert.deepEqual([without.status, without.names, /Files to change/u.test(task(without))], ['written', undefined, false]);
    away = false; w.change(g => { g.status = 'verified'; }); await nodeWrite(w.d);
    assert.deepEqual([w.goal().names?.files, w.level()], [['src/els/sidetab-read.ts'], 'L2b']); assert.match(task(w.goal()), /Files to change, all on main/u);
    return { without: task(without), after: task(w.goal()) };
  }),
  scene('GOAL-NAMES-BACKLOG-UNAVAILABLE', 'The first waiting goal never gets an answer: the one behind it is asked next, and the first gets another turn', async root => {
    const second = 'SIDETAB-READ-SECOND', w = await world(root, 'verified', p => p.includes(second) ? PICK : null, true, { second, perTick: 1 });
    for (let m = 0; m < 3; m++) await nodeWrite({ ...w.d, now: new Date(+w.d.now + m * 60_000) });
    assert.deepEqual(w.prompts.map(p => p.includes(second)), [false, true, false]);
    assert.deepEqual([w.goal().names, w.goal(second).names?.files], [undefined, ['src/els/sidetab-read.ts']]);
    return { asked: w.prompts.length };
  }),
  scene('GOAL-NAMES-EMPTY-CANDIDATES', 'No file carries the words, the brain says none, the brain forgets the line: three different ends', async root => {
    const nothing = await world(join(root, 'nothing'), 'verified', () => 'Zzyqx.', true, { id: 'QQZX', words: { title: 'Zzyqx', done: 'Zzyqx.', contract: undefined, goal: 'QQZX\n\nTask: Zzyqx.' } });
    const none = await world(join(root, 'none'), 'verified', () => 'Return visible rows only.\nFILES: none'), silent = await world(join(root, 'silent'), 'verified', () => 'Return visible rows only.'), text = silent.goal().goal;
    for (const w of [nothing, none, silent]) { await nodeWrite(w.d); await nodeWrite(w.d); }
    assert.deepEqual([nothing.goal().names?.read, nothing.prompts.length, task(nothing.goal())], [0, 1, 'Task: Zzyqx. Files to change: not found (no source file under src, graphs, scripts or apps carries the words of this goal; tests, simulation worlds and other folders were not searched); find them first.']);
    assert.deepEqual([none.goal().names?.files, none.prompts.length], [[], 1]); assert.match(task(none.goal()), /not found \(\d+ files on main were looked at\)/u);
    assert.deepEqual([silent.goal().names, silent.goal().goal, silent.prompts.length], [undefined, text, 2]);
    return { nothing: task(nothing.goal()), none: task(none.goal()) };
  }),
];
