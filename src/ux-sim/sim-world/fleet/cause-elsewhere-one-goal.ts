// CAUSE-ELSEWHERE-ONE-GOAL — repairs that find the cause outside their pull requests.
// World: the real autopsy and read nodes over the real checklist ledger · main = a list of commit subjects.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { causeId } from '../../../kit/fleet-conductor/cause-elsewhere.js';
import type { EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeRead, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { MainNight } from '../../../kit/gate-desk/main-says.js';
import { repairCellContract } from '../../../land-graph/repair-cell.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { crossVersionStatusMap } from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';

const V = '9.9.21', FILE = 'src/browser-world/labels.ts', RED = 'src/skills/overflow.test.ts';
const FIRST = 'LAND-REPAIR-701', SECOND = 'LAND-REPAIR-702', MAIN = 'LAND-REPAIR-703', INSIDE = 'LAND-REPAIR-704', GUARDED = 'LAND-REPAIR-705', MAIN_RED = 'MAIN-RED-ABCDEF123456';
const ended = (id: string, said: string) => `incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed) · nothing to ship · turns 5 · last reply: CHILD_RESULT ${id} pr=${id.slice(12)} head=2a43fb5c3f25 tests=28/1 ${said}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-ONE-GOAL', title: 'A repair that finds the cause outside its files gives it to one goal and waits for that goal',
  async run(ctx) {
    const root = ctx.universeRoot, prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      addItem(V, { id: 'STANDS', title: 'a cell that stands here', priority: 'P1', doneCriterion: 'done' });
      const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const merged = new Set<number>(), main: string[] = [], asked: EdgeCell[] = [], letters: string[] = []; let lost = 0, night: MainNight | null = null;
      const ports = {
        boards: () => [V], throughput: () => ({ lands: 9, target: 30 }), boardSet: () => true, boardList: () => listChecklist(V).items, boardPredecessors: () => true,
        cellAdd: (cell: EdgeCell) => { asked.push(cell); if (listChecklist(V).items.some(x => x.id === cell.id)) return 'exists'; addItem(cell.version, { id: cell.id, title: cell.title, priority: 'P1', doneCriterion: cell.done, body: cell.body, ...(cell.kind ? { dispatchKind: cell.kind } : {}) }); return 'added'; },
        mergedPrs: () => merged, openPrs: () => [701, 702, 703, 704, 711, 712, 713, 714, 715].map(number => ({ number, files: [{ path: number === 704 ? FILE : 'src/own.ts' }] })),
        brain: async () => null, hosts: () => ['sim-host'], preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null,
        pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: (key: string) => { if (key.startsWith('fleet-cause:')) { if (lost++ < 1) return false; letters.push(key); } return true; }, crossStatus: () => crossVersionStatusMap(), mainSubjectsRead: () => main,
        mainNight: () => night,
      } as unknown as ConductorPorts;
      let now = new Date();
      const deps = (): ConductorDeps => ({ dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' });
      const ledger = () => JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as Ledger;
      const write = (goals: Record<string, unknown>) => { let l: Partial<Ledger> = {}; try { l = ledger(); } catch { /* the first */ } writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, ...l, goals: { ...(l.goals ?? {}), ...goals } })); };
      const goal = (id: string, more: Record<string, unknown>) => ({ [id]: { id, version: V, kind: 'land-repair', world: 'land', priority: 'P0', title: id, done: 'd', route: 'goal', why: 'sim', status: 'autopsy', at: now.toISOString(), attempts: 0, triedHosts: [], goal: `${id} — repair the PR\n\nTask: x\n\n## CONTRACT\n\`\`\`yaml\n${stringify(repairCellContract(id, Number(id.split('-').at(-1)) || 1, 'pregate-red', 'd'))}\`\`\`\n`, ...more } });
      const autopsy = (rows: Record<string, unknown>) => { write(rows); const said = (nodeAutopsy(deps()) as unknown as { decided: Record<string, string> }).decided; ctx.recorder.event('autopsy', said); return said; };
      const read = async () => { rmSync(join(dir, 'conductor.lock'), { force: true }); await nodeRead(deps()); return ledger(); };
      const says = `cause elsewhere: ${FILE}, it reads the tool list before the test has set it`, id = causeId(FILE);

      // Two repairs name the same file: one goal, and both wait for it. The repair of a main test waits for the main repair that stands already.
      const mainRed = { ...repairCellContract(MAIN_RED, 1, 'main-red', 'd'), red_test: `${RED} > starts` };
      write(goal(MAIN_RED, { kind: 'main-red', status: 'verified', title: `Resolve the failing test in ${RED}`, goal: `x\nTask: Resolve the failing test in ${RED}\n\n## CONTRACT\n\`\`\`yaml\n${stringify(mainRed)}\`\`\`\n`, contract: mainRed }));
      const first = autopsy({ ...goal(FIRST, { summary: ended(FIRST, says) }), ...goal(SECOND, { summary: ended(SECOND, says) }), ...goal(MAIN, { summary: ended(MAIN, `cause elsewhere: ${RED}, its mock stays for the next file`) }), ...goal(INSIDE, { summary: ended(INSIDE, says) }) });
      assert.deepEqual([first[FIRST], first[SECOND], first[MAIN]], ['cause elsewhere→wait', 'cause elsewhere→wait', 'cause elsewhere→wait'], JSON.stringify(first));
      // A file of the pull request itself is the repair's own work: it is told so and goes again at once, and a second time that word does not help it.
      const inside = ledger().goals[INSIDE]!;
      assert.deepEqual([first[INSIDE], inside.status, inside.attempts], ['its own file→again', 'verified', 0], 'the repair does not go on with its own file');
      assert.ok(inside.goal?.includes('It is one of the files of #704, so it is yours to change') && inside.goal.includes('it reads the tool list before the test has set it') && inside.goal.includes('Task: x'), inside.goal);
      assert.ok(!['its own file→again', 'cause elsewhere→wait'].includes(autopsy({ [INSIDE]: { ...inside, status: 'autopsy', summary: ended(INSIDE, says) } })[INSIDE]!), 'the same word sent the repair again twice');
      assert.deepEqual(asked.map(c => c.id), [id], 'not exactly one goal for one cause');
      const cell = listChecklist(V).items.find(x => x.id === id);
      assert.ok(cell?.doneCriterion?.includes(FILE) && cell.body?.includes('#701'), 'the goal does not name the file and the repair');
      let l = await read();
      assert.deepEqual([FIRST, SECOND, MAIN].map(x => [l.goals[x]?.status, l.prereqs?.[x]?.names]), [['failed', [id]], ['failed', [id]], ['failed', [MAIN_RED]]], 'a waiting repair is in the line');

      // «done» with an open pull request is not mended (12-31: 16 repairs waited for a landing whose title did not name its goal).
      write(goal(id, { kind: 'implement', status: 'done', pr: 777 }));
      l = await read();
      assert.deepEqual([l.goals[FIRST]?.status, l.goals[SECOND]?.status], ['failed', 'failed'], 'a repair goes on before its cause has landed');
      // The cause lands: both go back by themselves, and are told to take main in. The other one still waits.
      if (ctx.seed % 2) main.push('fix(browser): read the labels late (#777)'); else merged.add(777);
      l = await read();
      assert.ok(l.goals[FIRST]?.goal?.includes('landed as #777'), 'the repair does not learn which landing it was');
      ctx.recorder.event('landed', { first: l.goals[FIRST]?.status, main: l.goals[MAIN]?.status });
      assert.deepEqual([l.goals[FIRST]?.status, l.goals[SECOND]?.status, l.prereqs?.[FIRST], l.goals[MAIN]?.status], ['verified', 'verified', undefined, 'failed'], JSON.stringify(l.goals[FIRST]));
      assert.ok(l.goals[FIRST]?.goal?.includes('Merge main into the branch first') && l.goals[FIRST]?.goal?.includes('Task: x'), 'the repair does not learn that the cause is mended');

      // A guarded file gets no goal for a body: a card for a hand, with one letter that is sent again when it was lost.
      const kept = 'src/secret/store.ts', card = causeId(kept);
      const guarded = autopsy(goal(GUARDED, { summary: ended(GUARDED, `cause elsewhere: ${kept}, it forgets the second name`) }));
      const hand = asked.at(-1);
      assert.deepEqual([guarded[GUARDED], hand?.id, hand?.kind, hand?.contract.core], ['cause elsewhere→wait', card, 'decision', []], 'a guarded file became a goal for a body');
      l = await read(); assert.ok(l.prereqs?.[GUARDED]?.letter, 'the lost letter is forgotten');
      l = await read(); l = await read();
      const offered = (JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[] }).candidates.map(c => c.id);
      assert.deepEqual([letters, l.prereqs?.[GUARDED]?.names, l.goals[GUARDED]?.status, offered.includes(card), offered.includes(id) || listChecklist(V).items.some(x => x.id === id)], [[`fleet-cause:${card}`], [card], 'failed', false, true]);
      asked.pop();

      // The same file named again is another cause: a second goal. Named a third time by the same repair while that one stands, it does not wait again.
      const next = autopsy(goal(FIRST, { summary: ended(FIRST, says), causesWaited: [id] }));
      assert.deepEqual([next[FIRST], asked.map(c => c.id)], ['cause elsewhere→wait', [id, causeId(FILE, 2)]]);
      const third = autopsy(goal(FIRST, { summary: ended(FIRST, says), causesWaited: [id, causeId(FILE, 2)] }));
      assert.notEqual(third[FIRST], 'cause elsewhere→wait', 'one repair waits for the same goal twice');

      // Main is asked first. A test that main runs green gets no goal: the repair hears it once. A test that main runs red gets one goal, also for two files.
      const pack = 'src/ux-sim/worlds/packs/fleet/LANE.yaml', count = asked.length;
      night = { night: '2026-12-30', main: 'a'.repeat(40), failing: ['src/a/red.test.ts > counts'], unmeasured: new Set(['src/a/late.test.ts']), packs: [pack] };
      const names = (n: number, file: string, why: string, more = {}) => goal(`LAND-REPAIR-${n}`, { goal: 'x\nTask: x', summary: ended(`LAND-REPAIR-${n}`, `cause elsewhere: ${file}, ${why}`), ...more });
      const heard = autopsy({ ...names(711, 'src/a/green.test.ts', 'its limit is too short'), ...names(712, 'src/ux-sim/sim-world/fleet/lane.ts', 'its clock does not move'),
        ...names(713, 'src/a/one.ts', 'it forgets the count, see src/a/red.test.ts'), ...names(714, 'src/a/two.ts', 'it counts twice, see src/a/red.test.ts'), ...names(715, 'src/a/late.test.ts', 'its mock stays') });
      assert.deepEqual([711, 712, 713, 714, 715].map(n => heard[`LAND-REPAIR-${n}`]), ['green on main→again', 'green on main→again', 'cause elsewhere→wait', 'cause elsewhere→wait', 'cause elsewhere→wait'], JSON.stringify(heard));
      assert.deepEqual(asked.slice(count).map(c => c.id), [causeId('src/a/red.test.ts > counts'), causeId('src/a/late.test.ts')], 'not one goal per failing test, or a goal for a test that main runs green');
      const again = ledger().goals['LAND-REPAIR-711']!;
      assert.ok(again.goal?.includes('Main runs it green (night of 2026-12-30') && again.goal.includes('its limit is too short'), again.goal);
      assert.ok(!['green on main→again', 'cause elsewhere→wait'].includes(autopsy(names(711, 'src/a/green.test.ts', 'its limit is too short', { mainIsRight: again.mainIsRight }))['LAND-REPAIR-711']!), 'the same word sent the repair again twice');

      // A cause that nobody mends does not hold a repair for ever.
      now = new Date(+now + (loadFleetConductorPolicy().autopsy.prerequisite!.causeWaitHours! + 1) * 3_600_000);
      l = await read();
      assert.equal(l.prereqs?.[MAIN], undefined, 'the repair still waits');
      assert.notEqual(l.goals[MAIN]?.status, 'failed', 'the repair did not go on');
      return { ok: true as const };
    } finally { if (prev && source) setElanousConfigDir(prev, source); else resetElanousConfigDir(); }
  },
}];
