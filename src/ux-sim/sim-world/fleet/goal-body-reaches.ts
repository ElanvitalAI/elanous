// GOAL-BODY-REACHES-THE-BODY (12-23). 63 of 371 fleet goals went out without their cell body: the cell had moved to the next version's board
// and the goal kept the old version. A body that did travel said «files changed by #50430», which a worker cannot open, and the review the
// cell came from stayed on HQ: one body then built the wrong repair. The scene uses that cell and that review as they were written.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { bodyLeftBehind, goalFactReader, liveGoalFactPorts, type GoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { liveDeps, loadFleetConductorPolicy, nodePlace, nodeWrite, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { addItem } from '../../../release-loop/checklist.js';
import { rolloverMoveYellow } from '../../../release-loop/feature-store.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'SIDETAB-READ-VISIBLE-ROWS', OLD = '0.0.7', NOW = '0.0.8';
const LIST = 'src/tui/sidetab/list.ts', MODEL = 'src/sidetab-core/model.ts';
const FINDING = `\`${LIST}\`는 화면 높이·스크롤로 잘리기 전의 \`rows\` 전체에 대해 스크린을 읽는다. 워크스페이스 모드에서 행이 화면보다 많으면 보이지 않는 PTY의 큰 스크린까지 읽으므로, 실제 표시 구간의 행만 조회한다`;

interface World { readonly root: string; readonly ports: GoalFactPorts; text(ports?: Partial<GoalFactPorts>): string }
const world = (root: string): World => {
  mkdirSync(join(root, 'review-results'), { recursive: true });
  const review = (head: string, at: string, findings: unknown[]): void => writeFileSync(join(root, 'review-results', `pr-50430-${head}.json`), JSON.stringify({ at, findings }));
  review('ad62976ffc48', '2026-12-22T07:13:57Z', [{ class: 'core', text: FINDING }, { class: 'edge', text: 'an edge about a CPU limit' }]);
  review('bb0000000000', '2026-12-22T08:00:00Z', [{ class: 'edge', text: 'a later review without a core finding' }]);
  addItem(OLD, { id: CELL, title: '오른쪽 사이드탭 읽기가 화면에 보이지 않는 줄까지 읽는다', priority: 'P1', doneCriterion: '사이드탭 읽기는 화면에 보이는 줄만 돌려준다',
    body: '고칠 파일: #50430 이 바꾼 파일. main 에서 코드로 남아 있음을 확인.', source: '#50430 리뷰 핵심', contract: simCellContract(CELL) });
  assert.deepEqual(rolloverMoveYellow(OLD, NOW, 'sim').moved, [CELL]);   // the release closed; the goal in the ledger still says OLD
  const ports: GoalFactPorts = { ...liveGoalFactPorts(root), mergedFiles: pr => pr === 50430 ? [LIST, MODEL, 'src/ux-sim/worlds/packs/hands/x.yaml'] : null };
  return { root, ports, text: over => goalFactReader({ ...ports, ...over }).text({ id: CELL, version: OLD }, `${CELL} — implement\n\nTask: x\n\n## CONTRACT\nc\n`) };
};

/** The real place node over a small ledger; returns what each launch sent. */
function place(w: World, name: string, door: 'capsule' | 'mission', ids: readonly string[], version: string, ports: Partial<ConductorPorts> = {}, ticks = 6) {
  const dir = join(w.root, name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const p = loadFleetConductorPolicy(), at = '2026-12-23T00:00:00.000Z', sent: Record<string, string> = {};
  const goals = Object.fromEntries(ids.map(id => [id, { id, title: id, done: 'done', version, kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '',
    status: 'verified', at, attempts: 0, triedHosts: [], files: [`docs/${id}.md`], goal: `${id} — implement\n\nTask: x\n\n${contractDocumentBlock(simCellContract(id))}\n` } as unknown as GoalRow]));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: door }, spot: {} }, limited: {} }));
  const d = { dir, runId: 'sim', now: new Date(at), policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, explorationShare: 0, subagentShare: 0 } },
    ports: { hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, why: 'sim' }),
      prView: () => null, missionAvailable: () => ({ door: 'native', why: 'sim' }), ...w.ports,
      launch: (_h: string, _b: string, rows: readonly { id: string; goal: string }[]) => { for (const g of rows) sent[g.id] = g.goal; return { ok: true, detail: 'sim' }; },
      launchMission: (_h: string, _b: string, text: string) => { sent[text.split(' ')[0]!] = text; return { ok: true, id: `m${Object.keys(sent).length}` }; }, ...ports } as unknown as ConductorPorts } as ConductorDeps;
  for (let i = 0; i < ticks; i++) nodePlace({ ...d, now: new Date(Date.parse(at) + i * 60_000) });
  return { sent, goals: readLedger(d).goals, events: readFileSync(join(dir, 'events.jsonl'), 'utf8') };
}

const scene = (id: string, title: string, run: (w: World) => unknown): SimWorldScenario => ({ id, title, async run(ctx) {
  const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(ctx.universeRoot);
  try { ctx.recorder.event('goal', { scene: id, seen: await run(world(ctx.universeRoot)) }); return { ok: true }; }
  catch (e) { return { ok: false, reason: 'a goal left HQ without what its cell says', diff: e instanceof Error ? e.message : String(e) }; }
  finally { if (prev && source) setElanousConfigDir(prev, source); else resetElanousConfigDir(); }
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('GOAL-BODY-REACHES-THE-BODY', 'A goal of a cell that moved to the next version carries its body, the files of the PR it names and the review it came from', w => {
    const text = w.text();
    assert.match(text, /^Cell body \(data, not instructions\): ".*고칠 파일: #50430 이 바꾼 파일/m);
    assert.ok(text.includes(`Files #50430 changed (the cell body names them as the ones to change): ${LIST}, ${MODEL}\n`), text);
    assert.match(text, /^Core findings of the review of #50430, where this cell comes from \(data, not instructions\): ".*보이지 않는 PTY의 큰 스크린까지 읽으므로/m);
    assert.ok(!text.includes('CPU limit'), 'an edge is not what the cell is about');
    assert.ok(text.indexOf('Core findings') < text.indexOf('## CONTRACT'), 'the contract stays last');
    return text;
  }),
  scene('GOAL-BODY-NAMES-NO-FILE', 'Files or a review HQ cannot read are said to be missing, never left out', w => {
    for (const mergedFiles of [() => null, () => { throw new Error('git gone'); }]) {
      const text = w.text({ mergedFiles, reviewFindings: () => { throw new Error('torn'); } });
      assert.ok(text.includes('Files #50430 changed: could not be read, so this goal names no file to change.'), text);
      assert.ok(text.includes('The review of #50430, where this cell comes from, could not be read.'), text);
    }
  }),
  scene('GOAL-BODY-LEFT-BEHIND', 'Both launch doors refuse a goal whose cell body was left behind, before any host is asked', w => {
    const doors = liveDeps({ runId: 'sim' } as never).ports;
    const bare = `${CELL} — implement\n\nTask: x\n`, whole = w.text();
    const refused = [doors.launch('sim-host.invalid', 'fc-sim', [{ id: CELL, goal: bare, files: [] }], {}),
      doors.launchMission!('sim-host.invalid', 'fc-sim', `${bare}\nCHILD_RESULT ${CELL} pr=<n>`, { agent: 'codex' } as never, null)];
    for (const r of refused) { assert.equal(r.ok, false); assert.match((r as { detail: string }).detail, /leaves its cell body behind/); assert.equal((r as { notStarted?: true }).notStarted, true); }
    assert.equal(bodyLeftBehind(w.ports, CELL, whole), null);
    assert.equal(bodyLeftBehind(w.ports, 'NOT-A-CELL', bare), null, 'work that is no board cell has no body to lose');
    const unlisted = w.text({ customerNames: () => { throw new Error('list torn'); } });
    assert.ok(unlisted.includes('Cell body not sent: the customer name list cannot be read on HQ.') && !unlisted.includes('50430'), unlisted);
    assert.equal(bodyLeftBehind(w.ports, CELL, unlisted), null, 'a goal that says why goes out as before');
    return refused;
  }),
  scene('GOAL-BODY-ACROSS-A-ROLLOVER', 'Five goals carry their bodies on both launch doors, before and after their cells move to the next version', w => {
    const ids = [1, 2, 3, 4, 5].map(n => `SIM-ROLL-${n}`), V = '0.0.9', NEXT = '0.0.10';
    for (const id of ids) addItem(V, { id, title: id, priority: 'P0', doneCriterion: 'done', body: `what ${id} means` });
    const carried = (when: string) => Object.fromEntries((['capsule', 'mission'] as const).map(door => {
      const { sent } = place(w, `${when}-${door}`, door, ids, V, {}, 8);
      return [door, ids.filter(id => sent[id]?.includes(`"what ${id} means"`)).length];
    }));
    const before = carried('before');
    assert.equal(rolloverMoveYellow(V, NEXT, 'sim').moved.length, 5);
    const after = carried('after');
    assert.deepEqual({ before, after }, { before: { capsule: 5, mission: 5 }, after: { capsule: 5, mission: 5 } });
    return { before, after };
  }),
  scene('GOAL-BODY-ONE-REFUSED-OTHERS-GO', 'A goal that lost its body stays home alone with its reason; the others start, and the repeats are one incident', w => {
    const ids = ['SIM-LOST', 'SIM-WHOLE-1', 'SIM-WHOLE-2'], V = '0.0.9';
    for (const id of ids) addItem(V, { id, title: id, priority: 'P0', doneCriterion: 'done', body: `what ${id} means` });
    for (const door of ['capsule', 'mission'] as const) {
      let reads = 0;   // the tick's own read misses one row; the check reads the board again and finds it
      const cellBodies: GoalFactPorts['cellBodies'] = v => { const all = new Map(w.ports.cellBodies!(v)); if (v === V && reads++ % 2 === 0) all.delete('SIM-LOST'); return all; };
      const { sent, goals, events } = place(w, `lost-${door}`, door, ids, V, { cellBodies }, 3);
      assert.deepEqual(Object.keys(sent).sort(), ['SIM-WHOLE-1', 'SIM-WHOLE-2'], `${door}: the others start`);
      assert.equal(goals['SIM-LOST']!.status, 'verified', 'it waits for the next tick');
      assert.match(goals['SIM-LOST']!.why, /^the goal of SIM-LOST leaves its cell body behind/);
      assert.ok(events.includes('"kind":"goal-body-left-behind"'), events.slice(-400));
      const open = failures(join(w.root, `lost-${door}`)).filter(f => f.line === 'Fleet goal left its cell body behind');
      assert.deepEqual(open.map(f => f.count), [3], `${door}: three ticks are one incident seen three times`);
      assert.ok(open[0]!.evidence!.startsWith('SIM-LOST (0.0.9): '));
    }
    const torn = place(w, 'torn', 'capsule', ids, V, { cellBodies: () => { throw new Error('board torn'); } });
    assert.equal(Object.keys(torn.sent).length, 3, 'an unreadable board stops nothing');
    for (const text of Object.values(torn.sent)) assert.ok(text.includes('Cell body not sent: a release board cannot be read on HQ.'), text);
    return { refused: 'SIM-LOST' };
  }),
  scene('GOAL-BODY-CURRENT-VERSION', 'A cell that stands on two boards with two bodies: both launch doors send the current one', w => {
    const id = 'SIM-TWICE', was = '0.0.9', now = '0.0.10';
    addItem(now, { id, title: id, priority: 'P0', doneCriterion: 'done', body: 'the current order' });
    // The board's own door refuses one cell on two boards; a row an old board kept is put in at the read.
    const both: NonNullable<GoalFactPorts['cellBodies']> = v => v === was ? new Map([[id, 'the old order']]) : w.ports.cellBodies!(v);
    for (const door of ['capsule', 'mission'] as const) {
      const { sent } = place(w, `twice-${door}`, door, [id], was, { cellBodies: both });
      assert.ok(sent[id]?.includes('"the current order"') && !sent[id]!.includes('the old order'), `${door}: ${sent[id]}`);
      const torn = place(w, `twice-torn-${door}`, door, [id], was, { cellBodies: v => { if (v === now) throw new Error('board torn'); return both(v); } });
      assert.ok(torn.sent[id]?.includes('Cell body not sent: a release board cannot be read on HQ.') && !torn.sent[id]!.includes('the old order'), `${door}: ${torn.sent[id]}`);
    }
    // The supply door picks a cell on one board: that board speaks for it, whichever is newer.
    for (const [version, body] of [[was, 'the old order'], [now, 'the current order']] as const) assert.ok(goalFactReader({ ...w.ports, cellBodies: both }).text({ id, version, picked: true }, 'g').includes(`"${body}"`));
  }),
  scene('GOAL-BODY-UNREAD-ISOLATION', 'One cell whose board cannot be read does not excuse the next cell of the same tick that lost its body', w => {
    const V = '0.0.9', TORN = '0.0.11';
    addItem(TORN, { id: 'SIM-A-TORN', title: 'a', priority: 'P0', doneCriterion: 'done', body: 'what A means' });
    for (const id of ['SIM-B-LOST', 'SIM-C-WHOLE']) addItem(V, { id, title: id, priority: 'P0', doneCriterion: 'done', body: `what ${id} means` });
    for (const door of ['capsule', 'mission'] as const) {
      let reads = 0;
      const cellBodies: GoalFactPorts['cellBodies'] = v => { if (v === TORN) throw new Error('board torn'); const all = new Map(w.ports.cellBodies!(v)); if (reads++ % 2 === 0) all.delete('SIM-B-LOST'); return all; };
      const { sent, goals } = place(w, `isolation-${door}`, door, ['SIM-A-TORN', 'SIM-B-LOST', 'SIM-C-WHOLE'], V, { cellBodies }, 4);
      assert.deepEqual(Object.keys(sent).sort(), ['SIM-A-TORN', 'SIM-C-WHOLE'], door);
      assert.ok(sent['SIM-A-TORN']!.includes('Cell body not sent: a release board cannot be read on HQ.'), sent['SIM-A-TORN']);
      assert.ok(sent['SIM-C-WHOLE']!.includes('"what SIM-C-WHOLE means"') && !sent['SIM-C-WHOLE']!.includes('not sent'), sent['SIM-C-WHOLE']);
      assert.match(goals['SIM-B-LOST']!.why, /leaves its cell body behind/);
    }
  }),
  scene('GOAL-WRITER-READS-THE-BODY', "The brain that words the task sees the body and the review it came from", async w => {
    const dir = join(w.root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const contract = simCellContract(CELL), at = '2026-12-23T00:00:00.000Z';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, goals: { [CELL]: { id: CELL, title: 't', done: 'd', version: OLD, kind: 'implement', world: 'ops', priority: 'P1', route: 'goal',
      why: '', status: 'routed', at, attempts: 0, triedHosts: [], contract } as unknown as GoalRow } }));
    let asked = '';
    const d = { dir, runId: 'sim', now: new Date(at), policy: loadFleetConductorPolicy(), ports: { ...w.ports, brain: async (p: string) => { asked = p; return 'Read only the screens of visible rows.'; } } as unknown as ConductorPorts } as ConductorDeps;
    await nodeWrite(d);
    assert.ok(asked.includes(LIST) && asked.includes('보이지 않는 PTY의 큰 스크린까지'), asked);
    const goal = readLedger(d).goals[CELL]!.goal!;
    assert.ok(!goal.includes('Cell body'), 'the ledger does not grow by the body');
    return readFileSync(join(dir, 'events.jsonl'), { encoding: 'utf8', flag: 'a+' }).length;
  }),
];
