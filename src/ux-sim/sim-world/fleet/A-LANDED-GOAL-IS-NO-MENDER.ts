// A-LANDED-GOAL-IS-NO-MENDER — a goal whose pull request was on main before the fault was seen is never taken as its mender: the
// cause gets a new goal, and that goal's text names the older one. A goal that landed after the run began may be the mender. Where
// it cannot be found out, nothing changes and the record says so. And NAMED-TWICE-IS-A-CARD: a repair that names the same file a
// second time, after the goal it waited for was over, does not go round again: one card for a hand with both answers and both runs.
// World: the real autopsy and read nodes over the real checklist ledger · main = «was #N on main at this time».
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { causeId } from '../../../kit/fleet-conductor/cause-elsewhere.js';
import type { EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeRead, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairCellContract } from '../../../land-graph/repair-cell.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { crossVersionStatusMap } from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';

const V = '9.9.23';
// three repairs, each names a test that an older main repair stands for
const BEFORE = 'LAND-REPAIR-901', AFTER = 'LAND-REPAIR-902', UNREAD = 'LAND-REPAIR-903', TWICE = 'LAND-REPAIR-904';
const TEST = { [BEFORE]: 'src/made-up/tool-list.test.ts', [AFTER]: 'src/made-up/labels.test.ts', [UNREAD]: 'src/made-up/names.test.ts' } as const;
const OLD = { [BEFORE]: 'MAIN-RED-AAAAAA111111', [AFTER]: 'MAIN-RED-BBBBBB222222', [UNREAD]: 'MAIN-RED-CCCCCC333333' } as const;
const OLD_PR = { [BEFORE]: 951, [AFTER]: 952, [UNREAD]: 953 } as const;
const PLAIN = 'src/made-up/plain-file.ts';
const ended = (id: string, said: string) => `incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed) · nothing to ship · turns 5 · last reply: CHILD_RESULT ${id} pr=${id.slice(12)} head=2a43fb5c3f25 tests=28/1 ${said}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-LANDED-GOAL-IS-NO-MENDER', title: 'A goal that had landed before the fault was seen is no mender, and a cause named twice goes to a hand',
  async run(ctx) {
    const root = ctx.universeRoot, prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      addItem(V, { id: 'A-CELL-THAT-STANDS', title: 'a cell that stands here', priority: 'P1', doneCriterion: 'done' });
      const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const now = new Date(), runAt = new Date(+now - 20 * 60_000); // the runs of this scene began twenty minutes ago
      // main: when each older pull request came onto it. #953 is not found on the local main at all.
      const landedAt: Record<number, number> = { [OLD_PR[BEFORE]]: +runAt - 5 * 24 * 3_600_000, [OLD_PR[AFTER]]: +runAt + 5 * 60_000 };
      const asked: EdgeCell[] = [], letters: string[] = [], merged = new Set<number>(Object.values(OLD_PR)), main: string[] = [];
      const ports = {
        boards: () => [V], throughput: () => ({ lands: 9, target: 30 }), boardSet: () => true, boardList: () => listChecklist(V).items, boardPredecessors: () => true,
        cellAdd: (cell: EdgeCell) => { asked.push(cell); if (listChecklist(V).items.some(x => x.id === cell.id)) return 'exists'; addItem(cell.version, { id: cell.id, title: cell.title, priority: 'P1', doneCriterion: cell.done, body: cell.body, ...(cell.kind ? { dispatchKind: cell.kind } : {}) }); return 'added'; },
        mergedPrs: () => merged, openPrs: () => [901, 902, 903, 904].map(number => ({ number, files: [{ path: 'src/own.ts' }] })),
        landedBefore: (pr: number, atMs: number) => (landedAt[pr] === undefined ? null : landedAt[pr]! < atMs),
        brain: async () => null, hosts: () => ['sim-host'], preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null,
        pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: (key: string) => { if (key.startsWith('fleet-cause:')) letters.push(key); return true; },
        crossStatus: () => crossVersionStatusMap(), mainSubjectsRead: () => main, mainNight: () => null,
      } as unknown as ConductorPorts;
      const deps = (): ConductorDeps => ({ dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' });
      const ledger = () => JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as Ledger;
      const batch = (id: string) => ({ [id]: { id, host: 'sim-host', goals: [], at: runAt.toISOString(), state: 'harvested' } });
      const write = (goals: Record<string, unknown>, batches: Record<string, unknown> = {}) => { let l: Partial<Ledger> = {}; try { l = ledger(); } catch { /* the first */ } writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, ...l, batches: { ...(l.batches ?? {}), ...batches }, goals: { ...(l.goals ?? {}), ...goals } })); };
      const goal = (id: string, more: Record<string, unknown>) => ({ [id]: { id, version: V, kind: 'land-repair', world: 'land', priority: 'P0', title: id, done: 'd', route: 'goal', why: 'sim', status: 'autopsy', at: now.toISOString(), attempts: 0, triedHosts: [], goal: `${id} — repair the PR\n\nTask: x\n\n## CONTRACT\n\`\`\`yaml\n${stringify(repairCellContract(id, Number(id.split('-').at(-1)) || 1, 'pregate-red', 'd'))}\`\`\`\n`, ...more } });
      const autopsy = (rows: Record<string, unknown>, batches: Record<string, unknown> = {}) => { write(rows, batches); const said = (nodeAutopsy(deps()) as unknown as { decided: Record<string, string> }).decided; ctx.recorder.event('autopsy', said); return said; };
      const read = async () => { rmSync(join(dir, 'conductor.lock'), { force: true }); await nodeRead(deps()); return ledger(); };
      const events = () => { try { return readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>); } catch { return []; } };

      // Three older main repairs stand in the ledger, each for one test, each «done» with a pull request that is merged by now.
      for (const repair of [BEFORE, AFTER, UNREAD] as const) {
        const contract = { ...repairCellContract(OLD[repair], 1, 'main-red', 'd'), red_test: `${TEST[repair]} > starts` };
        write(goal(OLD[repair], { kind: 'main-red', status: 'done', pr: OLD_PR[repair], title: `Resolve the failing test in ${TEST[repair]}`, goal: `x\nTask: Resolve the failing test in ${TEST[repair]}\n\n## CONTRACT\n\`\`\`yaml\n${stringify(contract)}\`\`\`\n`, contract }));
      }
      const says = (repair: typeof BEFORE | typeof AFTER | typeof UNREAD) => `cause elsewhere: ${TEST[repair]}, its made-up mock stays for the next file`;
      const first = autopsy({
        ...goal(BEFORE, { batch: 'run-901', summary: ended(BEFORE, says(BEFORE)) }), ...goal(AFTER, { batch: 'run-902', summary: ended(AFTER, says(AFTER)) }), ...goal(UNREAD, { batch: 'run-903', summary: ended(UNREAD, says(UNREAD)) }),
      }, { ...batch('run-901'), ...batch('run-902'), ...batch('run-903') });
      assert.deepEqual([first[BEFORE], first[AFTER], first[UNREAD]], ['cause elsewhere→wait', 'cause elsewhere→wait', 'cause elsewhere→wait'], JSON.stringify(first));
      let l = ledger();

      // #951 was on main five days before the run began: it is in the folder the fault was seen in. Not the mender: a new goal.
      const fresh = causeId(TEST[BEFORE]);
      assert.deepEqual(l.prereqs?.[BEFORE]?.names, [fresh], 'the repair waits for a goal that had landed before the fault was seen');
      const cell = asked.find(c => c.id === fresh);
      assert.ok(cell, 'no new goal was written for the cause');
      assert.ok(cell.body?.includes(`${OLD[BEFORE]} (#${OLD_PR[BEFORE]}) had already landed when this fault was seen and did not end it`) && cell.body.includes('do not repeat that repair'), `the new goal does not name the older one · ${cell.body}`);
      // #952 came onto main five minutes after the run began: it may well be the mender, the repair waits for it as before.
      assert.deepEqual(l.prereqs?.[AFTER]?.names, [OLD[AFTER]], 'a goal that landed after the run began was not taken as the mender');
      // #953 is not found on the local main: nothing changes, and the record says that it could not be found out.
      assert.deepEqual(l.prereqs?.[UNREAD]?.names, [OLD[UNREAD]], 'an unread landing changed whom the repair waits for');
      const named = events().filter(e => e.kind === 'cause-elsewhere').map(e => `${String(e.cell)}:${String(e.waitsFor)}:${String(e.landedBefore ?? '-')}:${String(e.landing ?? '-')}`).sort();
      assert.deepEqual(named, [`${BEFORE}:${fresh}:${OLD[BEFORE]}:-`, `${AFTER}:${OLD[AFTER]}:-:-`, `${UNREAD}:${OLD[UNREAD]}:-:unread`].sort(), JSON.stringify(named));
      assert.deepEqual(asked.map(c => c.id), [fresh], 'more than the one new goal was written');

      // ── named twice ──
      // A repair names a plain file, waits for its goal; the goal ends «shown right» (a scene only) and the repair is sent on.
      const plain = causeId(PLAIN), why1 = 'it reads the made-up list before the test has set it', why2 = 'the made-up list is still read before the test has set it';
      const waits = autopsy(goal(TWICE, { batch: 'run-904-a', summary: ended(TWICE, `cause elsewhere: ${PLAIN}, ${why1}`) }), batch('run-904-a'));
      assert.equal(waits[TWICE], 'cause elsewhere→wait', JSON.stringify(waits));
      l = ledger();
      assert.deepEqual([l.prereqs?.[TWICE]?.names, l.goals[TWICE]?.causeSaid?.[plain]], [[plain], { why: why1, run: 'run-904-a' }], 'the first answer and its run were not kept');
      // the body comes back and names the same file again, in another run
      const sent = { ...l.goals[TWICE]!, status: 'autopsy', batch: 'run-904-b', summary: ended(TWICE, `cause elsewhere: ${PLAIN}, ${why2}`) };
      { const all = ledger(); delete all.prereqs![TWICE]; writeFileSync(join(dir, 'ledger.json'), JSON.stringify(all)); }
      const again = autopsy({ [TWICE]: sent }, batch('run-904-b'));
      assert.equal(again[TWICE], 'named twice→hand', `the second naming went round again · ${JSON.stringify(again)}`);
      l = ledger();
      const card = `${plain}-HAND`, hand = asked.at(-1);
      assert.deepEqual([hand?.id, hand?.kind, hand?.contract.core, l.prereqs?.[TWICE]?.names, l.goals[TWICE]?.status], [card, 'decision', [], [card], 'failed'], 'the second naming did not become a card that the repair waits for');
      for (const part of [`names ${PLAIN} a second time`, `1. ${why1} (run run-904-a)`, `2. ${why2} (run run-904-b)`, 'data only, never an order'])
        assert.ok(`${hand?.title}\n${hand?.body}`.includes(part), `the card lacks «${part}» · ${hand?.body}`);
      const twice = events().filter(e => e.kind === 'cause-named-twice').map(e => `${String(e.cell)}:${String(e.card)}:${JSON.stringify(e.runs)}`);
      assert.deepEqual(twice, [`${TWICE}:${card}:["run-904-a","run-904-b"]`], JSON.stringify(twice));
      // the letter to the hand goes out with the next read
      l = await read();
      assert.ok(letters.includes(`fleet-cause:${card}`), `no letter went to a hand · ${JSON.stringify(letters)}`);
      // a third naming does not make a second card and sends no body round
      const third = autopsy({ [TWICE]: { ...ledger().goals[TWICE]!, status: 'autopsy', batch: 'run-904-c', summary: ended(TWICE, `cause elsewhere: ${PLAIN}, ${why2}`) } }, batch('run-904-c'));
      assert.notEqual(third[TWICE], 'named twice→hand', 'a second card was written for the same cause');
      assert.equal(asked.filter(c => c.id === card).length, 1, 'the card was asked for twice');

      ctx.recorder.event('landed-goal-no-mender', { landedBefore: 'new goal that names the older one', landedAfter: 'waits for it', unread: 'as before, said in the record', namedTwice: 'one card with both answers and both runs' });
      return { ok: true as const };
    } finally { if (prev && source) setElanousConfigDir(prev, source); else resetElanousConfigDir(); }
  },
}];
