// PIECES-FIND-A-BOARD — the pieces of a goal reach a board that exists, what a repair leaves open is no piece, and a refusal says why.
// On 12-24 two goals of `eln harness ask` were split into 4 and 7 pieces. Their version is `ask`, no board has that name, and HQ asked the door
// again every five minutes for 25 minutes. Later that day the third piece was refused, because every piece carried the same words as its brothers. Real: harvest, the door's arguments, the rule which names are boards. Synthetic: the board process.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { isChecklistBoardVersion } from '../../../cli/release-checklist-read-cli.js';
import { liveCellAdd, loadGoalSizePolicy, type EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import { loadFleetConductorPolicy, nodeHarvest, nodeRead, readLedger, repairNoteSnapshot, writeRepairOpenNote, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { tellOwners } from '../../../kit/fleet-conductor/idle-branch.js';
import { judgeCellInput } from '../../../release-loop/checklist.js';
import { buildVoicePrompt } from '../../../judge-butler/voice.js';
import { parseCellText, sizeGoal } from '../../../worker/fleet-decompose-intake.js';
import { copiedRowLine, copiedRows } from '../../../kit/goal-contract/copied-rows.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { subcellContractFor } from '../../../worker/fleet-decompose-plan.js';
import { loadFleetDecomposePolicy } from '../../../worker/fleet-decompose-policy.js';
import { noHqBatchResult } from '../worker/fleet-decompose.js';
import type { SimWorldScenario } from '../types.js';

const AT = '2026-12-24T04:20:00.000Z', PARENT = 'ENT-LEDGER-UNIFY', KIDS = [`${PARENT}-1`, `${PARENT}-2`];

/** One harvest of one goal, with a board that takes only the versions a real board has. */
function harvest(root: string, goal: Record<string, unknown> & { id: string }, answer: string, board: readonly { id: string; contract: unknown }[] = [], bindings: readonly string[] = ['ORIGINAL-CELL'], refuse = false) {
  const dir = join(root, 'fleet-conductor'), contracts: { id: string; contract: unknown }[] = [...board]; let offered: unknown;
  const now = new Date(Date.parse(AT) + 600_000), rows: { id: string; board: string }[] = [], said: string[] = [], letters: string[] = [], told: string[] = [];
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { [goal.id]: { title: goal.id, kind: 'implement', world: 'ops', priority: 'P0', done: 'd', route: 'goal', why: '', status: 'placed', attempts: 0, at: AT, triedHosts: [], goal: 'Do it.', batch: 'b', host: 'far', ...goal } },
    batches: { b: { id: 'b', host: 'far', goals: [goal.id], at: AT, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'fixed' } } }));
  const cellAdd = (cell: EdgeCell) => liveCellAdd(cell, loadGoalSizePolicy(), { writeTemp: (name, text) => { offered = JSON.parse(text); return name; }, refused: why => { said.push(why); }, spawn: (_bin, argv) => {
    const i = argv.indexOf('--version'), board = i < 0 ? '0.4.26' : argv[i + 1]!;
    if (!isChecklistBoardVersion(board)) return { status: 1, out: `⚠ a warning\nnot a board: ${board}` };
    const copied = copiedRows([...contracts, { id: cell.id, contract: offered }]).find(r => r.cells.includes(cell.id));
    if (copied) return { status: 1, out: copiedRowLine(copied) };
    if (rows.some(r => r.id === cell.id)) return { status: 1, out: loadGoalSizePolicy().existsMarker };
    rows.push({ id: cell.id, board }); contracts.push({ id: cell.id, contract: offered }); return { status: 0, out: '' };
  } });
  const original = { id: 'ORIGINAL-CELL', title: 'Original', status: 'green', owner: 'OP', body: 'Original body', evidence: 'pr:7', doneCriterion: 'Original criterion', contract: goal.contract } as import('../../../release-loop/checklist.js').ChecklistItem;
  let writes = 0;
  const ports = { repairOpenNote: (ids: readonly string[], pr: number, repairGoal: string, rest: string, date: string) => writeRepairOpenNote(ids, pr, repairGoal, rest, date, [{ version: '0.4.26', item: original }, { version: '0.4.26', item: { ...original, id: 'SECOND-CELL' } }], (_version, _item, body) => { if (refuse) throw new Error('board refused'); original.body = body; writes++; }), cellRefusal: () => said.at(-1) ?? null, mail: (key: string) => { letters.push(key); return true; }, prComment: (pr: number, body: string) => { told.push(`${pr} ${body}`); return true; }, readBatch: () => answer, cellAdd, boardPredecessors: () => true, crossStatus: () => new Map([[goal.id, 'open'], ...rows.map(r => [r.id, 'open'] as [string, string])]),
    prView: () => ({ state: 'OPEN', isDraft: false, head: 'b'.repeat(40), branch: 'fleet/UNRELATED-BRANCH', base: 'main', title: 't', body: `칸: ${bindings.join(', ')}`, labels: [], isCrossRepository: false }) } as unknown as ConductorPorts;
  const d = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
  nodeHarvest(d); tellOwners(d, () => {}); const l = readLedger(d);
  const read = async (status: string) => { await nodeRead({ ...d, now: new Date(+now + 600_000), ports: { ...ports, boardList: async () => [], hosts: () => [], crossStatus: () => new Map(rows.map(r => [r.id, status] as [string, string])) } as unknown as ConductorPorts }); return readLedger(d).goals[goal.id]!; };
  return { original, writes: () => writes, allow: () => { refuse = false; }, retry: () => { nodeHarvest(d); tellOwners(d, () => {}); return readLedger(d).goals[goal.id]!; }, again: () => { const n = said.length; nodeHarvest(d); return { asked: said.length - n, letters: letters.filter(k => k.startsWith('fleet-split:')).length, pending: !!readLedger(d).batches.b?.splitPending }; }, read, rows, contracts, said, told, log: readFileSync(join(dir, 'events.jsonl'), 'utf8'), letters: letters.filter(k => k.startsWith('fleet-rest:')), goal: l.goals[goal.id]!, waits: l.prereqs?.[goal.id]?.names ?? [] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PIECES-FIND-A-BOARD',
  title: 'The pieces of an asked goal go to the current board, and what a repair leaves open is no piece',
  async run(ctx) {
    const at = (d: string) => join(ctx.universeRoot, d), split = (await noHqBatchResult(ctx.random)).batch;
    const WHOLE = 'The whole\n\nsrc/a/one.ts src/b/two.ts src/c/three.ts src/d/four.ts src/e/five.ts';
    const proof = { kind: 'sim', ref: 'fleet/X', status: 'new' }, contract = { contract: 'goal-contract@1', goal: 'g', sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim: 'The check is green', security4: 'none', proof }], edges: [{ id: 'E1', case: 'e', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'e', proof }] };
    // C1 a goal that stands on no board: its pieces go to the current one, and it waits for them
    const asked = harvest(at('asked'), { id: PARENT, version: 'ask', askRunId: 'run-1', goal: `${WHOLE}\n\n## CONTRACT\n\`\`\`yaml\n${JSON.stringify(contract)}\n\`\`\`\n`, contract }, split);
    assert.deepEqual([asked.rows, asked.waits, asked.goal.status], [KIDS.map(id => ({ id, board: '0.4.26' })), KIDS, 'failed'], JSON.stringify(asked));
    // … while a piece is open it waits, and when all are in it goes back in the line, to be finished by one body and not cut again
    assert.equal((await asked.read('open')).status, 'failed'); const back = await asked.read('green'); assert.deepEqual([back.status, back.goal!.split('\n')[0]], ['verified', 'The whole'], JSON.stringify(back));
    const p = loadFleetDecomposePolicy(), size = (text: string) => { const parsed = parseCellText(text, p); return sizeGoal({ goal: { id: PARENT, goal: text } as never, parsed, files: parsed.namedFiles, radiusFiles: 0, pastFailures: 0 }, p).size_class; };
    assert.deepEqual([size(WHOLE), size(back.goal!)], ['big', 'small']);
    // E1 the pieces of a cell stay on the board of that cell
    assert.deepEqual(harvest(at('cell'), { id: PARENT, version: '0.4.27' }, split).rows.map(r => r.board), ['0.4.27', '0.4.27']);
    // C2 a repair whose check is still open: the note stays on it, no row and no letter. The same words from new work are a piece.
    const open = (id: string, pr: number) => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr}`, outputPr: `joosung80/elanous-agent#${pr}`, reply: `DONE_CONDITION C1 not-measured HQ checks the new head\nCHILD_RESULT ${id} pr=${pr}` }] });
    const repair = harvest(at('repair'), { id: 'LAND-REPAIR-7', kind: 'land-repair', version: '0.4.26', contract }, open('LAND-REPAIR-7', 7));
    // … and what else a repair left open makes no row and no letter either (DIRECTOR, 12-24): the pull request and its own cell have the condition
    // already. It stays on the row of the goal and goes on the pull request as not proven, once, without calling anybody by name.
    const left = (id: string, claim: string, said: string) => { const r = harvest(at(id), { id, kind: 'land-repair', version: '0.4.26', contract: { ...contract, core: [{ ...contract.core[0]!, claim }, { ...contract.core[0]!, id: 'C2', claim: 'The review clears' }] } }, open(id, 7).replace('DONE_CONDITION C1 not-measured HQ checks the new head', said));
      assert.deepEqual([r.rows, r.letters, r.waits, r.goal.rest === r.goal.restRegistered, r.log.includes('repair-left-open')], [[], [], [], true, r.told.length === 1], JSON.stringify(r)); return r.told; };
    // Exercise the actual live board port in a child with its own explicitly selected test ledger.
    // The caller's universe can be nested in the operating house; the write guard correctly refuses that ledger.
    const realRoot = mkdtempSync('/tmp/sc-1535-board-');
    const realScript = `
      const root = ${JSON.stringify(realRoot)};
      const { setElanousConfigDir } = await import('./src/elanous-config-dir.ts'); setElanousConfigDir(root);
      const store = await import('./src/release-loop/feature-store.ts');
      const checklist = await import('./src/release-loop/checklist.ts');
      const { liveDeps, loadFleetConductorPolicy } = await import('./src/kit/fleet-conductor/graph-nodes.ts');
      store.add('0.4.26', { id: 'ORIGINAL-CELL', title: 'original', status: 'green', owner: 'OP', evidence: 'pr:20', body: 'before', doneCriterion: 'done', updatedAt: '2026-12-24T00:00:00Z', updatedBy: 'OP' });
      const port = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } }, { policy: loadFleetConductorPolicy() }).ports.repairOpenNote;
      const result = port(['ORIGINAL-CELL'], 20, 'LAND-REPAIR-20', 'REST: OPEN — C1 not-done pending', '2026-12-24');
      const first = checklist.listChecklist('0.4.26');
      port(['ORIGINAL-CELL'], 20, 'LAND-REPAIR-20', 'REST: OPEN — C1 not-done pending', '2026-12-25');
      const again = checklist.listChecklist('0.4.26');
      process.stdout.write(JSON.stringify({ result, item: first.items[0], changes: [first.history.length, again.history.length] }));
    `;
    const { ELANOUS_CONFIG_DIR: _inheritedConfig, ...childEnv } = process.env;
    const guardedRoots = [process.env.ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS, ctx.universeRoot].filter(Boolean).join(delimiter);
    const real = (() => {
      try { return spawnSync(process.execPath, ['-e', realScript], { cwd: process.cwd(), encoding: 'utf8', timeout: 30_000, // source: #1535
        env: { ...childEnv, ELANOUS_STATE_DIR: realRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS: guardedRoots } }); }
      finally { rmSync(realRoot, { recursive: true, force: true }); }
    })();
    assert.equal(real.status, 0, real.stderr);
    const realBoard = JSON.parse(real.stdout) as { result: { ok: boolean; green?: boolean }; item: { body: string; status: string; owner: string; evidence: string; doneCriterion: string }; changes: number[] };
    assert.deepEqual(realBoard.result, { ok: true, cell: 'ORIGINAL-CELL', green: true });
    assert.match(realBoard.item.body, /before\nRepair LAND-REPAIR-20.*not proof:.*not-done/u);
    assert.deepEqual([realBoard.item.status, realBoard.item.owner, realBoard.item.evidence, realBoard.item.doneCriterion], ['green', 'OP', 'pr:20', 'done']);
    assert.equal(realBoard.changes[0], realBoard.changes[1]);
    const absentBody = { id: 'X', title: 'x', status: 'green', updatedAt: AT, updatedBy: 'OP' } as import('../../../release-loop/checklist.js').ChecklistItem;
    assert.equal(Object.hasOwn(repairNoteSnapshot(absentBody), 'body'), true);
    const noteInput = open('LAND-REPAIR-20', 20).replace('DONE_CONDITION C1 not-measured HQ checks the new head', 'DONE_CONDITION C1 not-done still red');
    const note = harvest(at('note'), { id: 'LAND-REPAIR-20', kind: 'land-repair', version: '0.4.26', contract }, noteInput);
    assert.ok(note.original.body!.startsWith('Original body\n'));
    assert.match(note.original.body!, /PR #20.*2026-12-24.*not-done.*still red/u);
    const judgeCell = judgeCellInput(note.original);
    const judge = buildVoicePrompt({ soulText: '', goalText: '', msg: { id: 1, from: 'OP', body: 'ORIGINAL-CELL', at: AT, channel: 'mail' }, cases: [], lessons: [], state: { now: new Date(AT), level: 'live', cells: [judgeCell], verdicts: new Map(), holds: [], frozenHands: 0, judgeQueue: { count: 0, medianWaitMin: null } } });
    assert.match(judge.user, /Repair LAND-REPAIR-20.*not proof:.*not-done.*still red/u);
    assert.equal(judgeCell.evidence, 'pr:7');
    assert.match(note.told[0]!, /for the cell of this pull request/u);

    assert.deepEqual([note.original.status, note.original.owner, note.original.evidence, note.original.doneCriterion, note.original.contract], ['green', 'OP', 'pr:7', 'Original criterion', contract]);
    assert.match(note.log, /"green":true/u); note.retry(); assert.equal(note.writes(), 1); assert.equal(note.told.length, 1);
    const restAgain = note.goal.rest!;
    let duplicateWrites = 0;
    writeRepairOpenNote(['ORIGINAL-CELL'], 20, 'LAND-REPAIR-20', restAgain, '2026-12-25', [{ version: '0.4.26', item: note.original }], () => { duplicateWrites++; });
    assert.equal(duplicateWrites, 0);
    let spurious = 0;
    const ambiguous = writeRepairOpenNote(['ORIGINAL-CELL', 'MISSING-CELL'], 20, 'LAND-REPAIR-20', 'not-done', '2026-12-24', [{ version: '0.4.26', item: note.original }], () => { spurious++; });
    assert.deepEqual([ambiguous.ok, ambiguous.reason, spurious], [false, 'multiple cells', 0]);
    const revised = writeRepairOpenNote(['ORIGINAL-CELL'], 20, 'LAND-REPAIR-20', 'REST: REMAINING — C1: changed (not-measured: pending)', '2026-12-25', [{ version: '0.4.26', item: note.original }], (_v, item, body) => { item.body = body; });
    assert.equal(revised.ok, true); assert.match(note.original.body!, /not-measured: pending/u); assert.equal(note.original.body!.split('Repair LAND-REPAIR-20').length, 2);
    for (const [name, cells, refused, why] of [['missing', [], false, 'no cell found'], ['multiple', ['ORIGINAL-CELL', 'SECOND-CELL'], false, 'multiple cells'], ['refused', ['ORIGINAL-CELL'], true, 'board refused']] as const) {
      const bad = harvest(at(name), { id: 'LAND-REPAIR-20', kind: 'land-repair', version: '0.4.26', contract }, noteInput, [], cells, refused);
      assert.equal(bad.writes(), 0); assert.equal(bad.told.length, 1); assert.equal(bad.goal.rest !== bad.goal.restRegistered, refused); assert.ok(bad.log.includes(why));
      // Only a refusal of the board is tried again; a pull request without one cell is settled, or every round would read it again.
      const stillOpen = bad.retry(); assert.equal(bad.told.length, 1); assert.equal(stillOpen.rest !== stillOpen.restRegistered, refused);
      if (refused) { bad.allow(); const recovered = bad.retry(); assert.equal(recovered.rest, recovered.restRegistered); assert.equal(bad.writes(), 1); assert.equal(bad.told.length, 1); }
    }
    assert.match(left('LAND-REPAIR-8', 'The check is green', 'DONE_CONDITION C1 not-done the proof of @someone stays red\\nDONE_CONDITION C2 not-measured HQ')[0]!, /^8 The repair .*LAND-REPAIR-8.* C1: The check is green \(not-done: the proof of someone stays red\); C2: The review clears \(not-measured: HQ\)/u);
    assert.match(left('LAND-REPAIR-9', 'The check is green', 'DONE_CONDITION C1 not-measured HQ')[0]!, /C2: The review clears \(not-measured: no valid answer\)/u);
    assert.match(left('LAND-REPAIR-10', 'The app opens on a real Windows machine', 'DONE_CONDITION C1 not-measured no machine\\nDONE_CONDITION C2 proven yes')[0]!, /real Windows machine \(not-measured: no machine\)/u);
    assert.match(left('LAND-REPAIR-12', 'The app opens', `DONE_CONDITION C1 not-done ${'long '.repeat(2000)}\\nDONE_CONDITION C2 proven yes`)[0]!, /… \(\d+ more characters are in the fleet's ledger, on the row of LAND-REPAIR-12\)/u);   // what is cut off says so
    assert.deepEqual(left('LAND-REPAIR-11', 'The check is green', 'DONE_CONDITION C1 not-measured HQ\\nDONE_CONDITION C2 not-measured HQ'), []);
    assert.deepEqual([repair.rows, repair.letters, repair.goal.rest === repair.goal.restRegistered, !!repair.goal.rest], [[], [], true, true], JSON.stringify(repair));
    assert.deepEqual(harvest(at('new'), { id: 'NEW-WORK', version: '0.4.26', contract }, open('NEW-WORK', 8)).rows, [{ id: 'NEW-WORK-REST-REMAINING', board: '0.4.26' }]);
    // C4 four pieces that carry the same condition, edge and event of one goal all reach the board: each row says which piece it is about
    const env = JSON.parse(split) as { envelopes: { split: { id: string; title: string; done: string; contract: unknown }[] }[] }, first = env.envelopes[0]!.split[0]!;
    env.envelopes[0]!.split = [1, 2, 3, 4].map(n => ({ ...first, id: `${PARENT}-${n}`, title: `Part ${n}`, done: `part ${n} works`, contract: subcellContractFor({ goal: 'g', contract }, { id: `${PARENT}-${n}`, title: `Part ${n}`, files: [], doneWhen: `part ${n} works`, dependsOn: [], sim: `eln sim new fleet/X-${n}`, coreId: 'C1', edgeIds: ['E1'] }) }));
    const four = harvest(at('four'), { id: PARENT, version: 'ask', contract }, JSON.stringify(env));
    assert.deepEqual([four.rows.map(r => r.id), four.said], [[1, 2, 3, 4].map(n => `${PARENT}-${n}`), []], JSON.stringify(four));
    // … and each is proven by its own scene alone, with its own words: one scene cannot turn four pieces green
    const mine = env.envelopes[0]!.split.map(r => r.contract as GoalContract);
    assert.deepEqual(mine.map(c => [c.core[0]!.claim, [...new Set([...c.core, ...c.edges, ...c.universe!].map(r => r.proof.ref))]]), [1, 2, 3, 4].map(n => [`part ${n} works`, [`fleet/X-${n}`]]));
    // C5 what bodies leave over: three pieces of one goal, and the piece named REMAINING of four goals, all reach the board
    const rest = (id: string, names: string[], board: Parameters<typeof harvest>[3] = []) => harvest(at(`rest-${id}`), { id, version: '0.4.26', contract }, JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', outputPr: 'joosung80/elanous-agent#9', summary: `CHILD_RESULT ${id} pr=9`, reply: `${names.map(n => `REST: ${n} — ${id} ${n} works`).join('\n')}\nCHILD_RESULT ${id} pr=9` }] }), board);
    const three = rest('WHOLE', ['A1', 'B2', 'C3']); assert.deepEqual([three.rows.length, three.said], [3, []], JSON.stringify(three));
    let onBoard: Parameters<typeof harvest>[3] = [];
    for (const id of ['ONE', 'TWO', 'SIX', 'TEN']) { const one = rest(id, ['REMAINING'], onBoard); assert.deepEqual([one.rows.length, one.said], [1, []], JSON.stringify(one)); onBoard = one.contracts; }
    // E2 a door that meets a row without an owner still refuses it at the third copy
    const copies = harvest(at('copies'), { id: PARENT, version: 'ask', contract }, JSON.stringify({ ...env, envelopes: [{ ...env.envelopes[0]!, split: env.envelopes[0]!.split.map(r => ({ ...r, contract })) }] }));
    assert.equal(copies.rows.length, 2);
    // … the same words a second time end the asking: one letter to the owner, and no third question
    assert.deepEqual([copies.again(), copies.again()], [{ asked: 1, letters: 1, pending: false }, { asked: 0, letters: 1, pending: false }]);
    // C3 a refusal keeps the words of the door, without its warnings
    const why: string[] = [], cell = { id: 'X', title: 't', version: '0.4.26', priority: 'P0', done: 'd', source: 's', edge: '', contract } as unknown as EdgeCell;
    for (const out of ['⚠ a warning\n❌ The same event is in 3 cells', '']) assert.equal(liveCellAdd(cell, loadGoalSizePolicy(), { writeTemp: n => n, spawn: () => ({ status: out ? 1 : null, out }), refused: x => { why.push(x); } }), false);
    assert.deepEqual(why, ['❌ The same event is in 3 cells', 'no answer (exit none)']);
    ctx.recorder.event('pieces', { asked: asked.rows, repair: repair.rows });
    return { ok: true };
  },
}];
