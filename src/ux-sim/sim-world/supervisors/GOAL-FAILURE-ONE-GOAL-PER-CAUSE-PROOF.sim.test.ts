// FLEET-CANDIDATES-TRUTH (12-22: 81 waiting repairs, 22 of them «Body hand-tab: stalled», one per tab).
// The real inbox, sweep, conductor ledger, fact reader and placement over temporary state. Stand-ins: clock, brain, hosts, launch.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conductorDir, coversOf } from '../../../kit/failure-inbox/close-evidence.js';
import { closeFailure, failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodePlace, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { releaseLine } from '../../../release-loop/release-line.js';

const now = Date.parse('2026-12-22T05:00:00Z');
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'failure-cause-')); mkdirSync(conductorDir(root), { recursive: true }); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const ledger = () => join(conductorDir(root), 'ledger.json');
const goals = () => JSON.parse(readFileSync(ledger(), 'utf8')).goals;
const setGoal = (id: string, patch: Record<string, unknown>) => { const l = JSON.parse(readFileSync(ledger(), 'utf8')); Object.assign(l.goals[id], patch); writeFileSync(ledger(), JSON.stringify(l)); };
const row = (id: string) => failures(root).find(r => r.id === id)!;
const fail = (line: string, ref: string, kind: 'loop' | 'other' | 'host' = 'loop') => recordFailure(line, { kind, ref, evidence: `log of ${ref}` }, root, now);
const sweep = (at = now) => sweepFailures(root, at, { clock: () => at, brain: async () => 'P0 long STRUCTURAL', register: () => {} });
const waiting = () => Object.values(goals() as Record<string, { id: string; status: string }>).filter(g => g.status === 'verified').map(g => g.id).sort();
const goalOf = (id: string) => `FU-RECOVERY-${id}`;
/** one real place tick: what each launch was given */
const place = (): { id: string; goal: string }[] => {
  const sent: { id: string; goal: string }[] = [];
  const ports = { ...liveGoalFactPorts(root), customerNames: () => [], openRepairs: () => [], cellBodies: () => new Map(), boardSet: () => true, preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }),
    hosts: (purpose: string) => purpose === 'ta-launch' ? ['pad-1', 'pad-2'] : [], readBatch: () => null, prView: () => null, mail: () => false,
    launch: (_h: string, _b: string, batch: ReadonlyArray<{ id: string; goal: string }>) => { sent.push(...batch); return { ok: true, detail: 'sim' }; } } as unknown as ConductorPorts;
  nodePlace({ now: new Date(now), dir: conductorDir(root), runId: 'sim-cause', policy: loadFleetConductorPolicy(), ports } as ConductorDeps);
  return sent;
};

test('C1 · the same failure in three places becomes one goal in the same sweep, and its launch names all three', async () => {
  const kept = fail('Tab output stalled', 'pane-a'), b = fail('Tab output stalled', 'pane-b'), c = fail('Tab output stalled', 'pane-c');
  await sweep();
  expect(waiting()).toEqual([goalOf(kept)]);
  expect(coversOf(failures(root), kept).map(r => r.id).sort()).toEqual([b, c].sort());
  const sent = place();
  expect(sent.map(g => g.id)).toEqual([goalOf(kept)]);
  for (const ref of ['pane-a', 'pane-b', 'pane-c']) expect(sent[0]!.goal).toContain(ref);
});

test('C2 · commit ids and numbers are not the cause, the message is', async () => {
  const one = fail('Diff refused for cc6685611841085af09f: files 7/60', 'LAND-REPAIR-1', 'other');
  fail('Diff refused for 8c070c738d5c9a455fd5: files 9/60', 'LAND-REPAIR-2', 'other');
  const far = fail('Diff refused for 8c070c738d5c9a455fd5: not an ancestor', 'LAND-REPAIR-3', 'other');
  await sweep();
  expect(waiting()).toEqual([goalOf(one), goalOf(far)].sort());
});

test('C3 · a goal the conductor read from the board, whose record never got its goalId, is folded too', async () => {
  const kept = fail('Tab output stalled', 'pane-a');
  await sweep();
  // reported more often than the kept one, so only the missing goalId keeps it from being chosen
  let other = '';
  for (let i = 0; i < 3; i++) other = recordFailure('Tab output stalled', { kind: 'loop', ref: 'pane-b', evidence: '{"host":null,"cell":null,"state":"stalled"}' }, root, now);
  const l = JSON.parse(readFileSync(ledger(), 'utf8'));
  l.goals[goalOf(other)] = { ...l.goals[goalOf(kept)], id: goalOf(other), why: 'small cell — one capsule' };
  writeFileSync(ledger(), JSON.stringify(l));
  expect(row(other).goalId).toBeUndefined();
  await sweep(now + 1000);
  expect(goals()[goalOf(other)]).toMatchObject({ status: 'done', summary: `merged-into ${kept}` });
});

test('E1 · a goal at work takes no more cases: its worker already has the text, so the new one waits as its own goal', async () => {
  const busy = fail('Tab output stalled', 'pane-a');
  await sweep();
  setGoal(goalOf(busy), { status: 'placed', host: 'pad-1' });
  const b = fail('Tab output stalled', 'pane-b');
  await sweep(now + 1000);
  expect(row(b).closed).toBeUndefined();
  await expect(closeFailure(b, `merged-into ${busy}`, root, now)).rejects.toThrow();
  // the same for a goal the conductor read from the board: its record has no goalId, only the name says whose it is
  writeFileSync(join(root, 'failure-inbox.jsonl'), readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8') + JSON.stringify({ ...row(busy), goalId: undefined }) + '\n');
  expect(row(busy).goalId).toBeUndefined();
  await expect(closeFailure(b, `merged-into ${busy}`, root, now)).rejects.toThrow();
  // so one cause has at most two goals, one at work and one waiting: the third case joins the waiting one
  const third = fail('Tab output stalled', 'pane-c');
  await sweep(now + 2000);
  expect(waiting()).toHaveLength(1);
  expect([row(b).proof, row(third).proof].filter(Boolean)).toHaveLength(1);
});

test('E2 · two goals at work, host failures and different messages stay apart', async () => {
  const a = fail('Tab output stalled', 'pane-a'), x = fail('Another message', 'pane-a');
  await sweep();
  setGoal(goalOf(a), { status: 'placed', host: 'pad-1' });
  const h = [fail('Host transport failure', 'pad-1', 'host'), fail('Host transport failure', 'pad-2', 'host')];
  await sweep(now + 1000);
  for (const id of [a, x, ...h]) expect(row(id).closed).toBeUndefined();
});

test('E3 · the failure coming back counts on the open repair, and opens a new incident once that repair closed', async () => {
  const kept = fail('Tab output stalled', 'pane-a'), b = fail('Tab output stalled', 'pane-b');
  await sweep();
  expect(row(b).proof).toBe(`merged-into ${kept}`);
  expect(fail('Tab output stalled', 'pane-b')).toBe(kept);
  expect(row(kept).count).toBe(2);
  setGoal(goalOf(kept), { greenReceipt: 'test green sim receipt', greenAt: '2026-12-22T05:00:01.000Z' });
  await sweep(now + 1000);
  expect(row(kept).status).toBe('closed');
  expect([kept, b]).not.toContain(fail('Tab output stalled', 'pane-b'));
});

test('E4 · the record that already carries cases stays the kept one when another is repeated more', async () => {
  const kept = fail('Tab output stalled', 'pane-a'), b = fail('Tab output stalled', 'pane-b');
  await sweep();
  let loud = '';
  for (let i = 0; i < 4; i++) loud = fail('Tab output stalled', 'pane-loud');
  await sweep(now + 1000);
  expect(coversOf(failures(root), kept).map(r => r.id).sort()).toEqual([b, loud].sort());
  expect(waiting()).toEqual([goalOf(kept)]);
});

test('E5 · a list that would not fit the goal text is not cut: the case that does not fit keeps its own goal', async () => {
  const wide = (n: number) => `pane-${n}-${'x'.repeat(2400)}-end${n}`;
  const ids = [1, 2, 3, 4].map(n => fail('Tab output stalled', wide(n)));
  await sweep();
  const closed = ids.filter(id => row(id).closed !== undefined), kept = ids.find(id => coversOf(failures(root), id).length)!;
  expect(closed).toHaveLength(2);
  expect(waiting()).toHaveLength(2);
  const text = place().find(g => g.id === goalOf(kept))!.goal;
  for (const id of closed) expect(text).toContain(row(id).ref!);
});

/** `n` waiting goals of one cause, as a sweep that could not fold leaves them */
const unfolded = async (n: number) => {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) { ids.push(fail(i ? `Another message ${'x'.repeat(i)}` : 'Tab output stalled', `pane-${i}`)); }
  await sweep();
  const file = join(root, 'failure-inbox.jsonl');
  writeFileSync(file, readFileSync(file, 'utf8') + ids.slice(1).map(id => JSON.stringify({ ...row(id), line: 'Tab output stalled' })).join('\n') + '\n');
  return ids;
};
const heldBy = (run: string) => writeFileSync(join(conductorDir(root), 'conductor.lock'), JSON.stringify({ run, at: new Date(now).toISOString() }));

test('E6 · a ledger somebody else holds ends the pass at the first merge, with the reason; the next sweep merges', async () => {
  const ids = await unfolded(5);
  heldBy('fc-busy');
  const busy = await sweep(now + 1000);
  expect(busy.fold).toMatchObject({ folded: [], refused: 1, left: 3 });
  expect(busy.fold!.why).toContain('fc-busy');
  expect(waiting()).toHaveLength(5);
  rmSync(join(conductorDir(root), 'conductor.lock'));
  const free = await sweep(now + 2000);
  expect(free.fold).toMatchObject({ refused: 0, left: 0 });
  expect(free.fold!.folded).toHaveLength(4);
  expect(coversOf(failures(root), waiting()[0]!.replace('FU-RECOVERY-', ''))).toHaveLength(4);
  expect(ids).toHaveLength(5);
});

test('E7 · merging stops at the sweep budget and at the calling tick\'s own reserve, and says what is left', async () => {
  await unfolded(5);
  // the clock moves only with each merge: the budget (30 s) ends after the second one
  const closed = () => failures(root).filter(r => r.proof?.startsWith('merged-into')).length;
  const slow = await sweepFailures(root, now + 1000, { clock: () => closed() * 16_000, brain: async () => 'P0 long STRUCTURAL', register: () => {} });
  expect(slow.fold).toMatchObject({ refused: 0, left: 2, why: 'no time left' });
  expect(closed()).toBe(2);
  // a tick whose time for looking is used up: nothing is merged, the time to act is the tick's
  const spent = budget('observe', { observe: 1 }, { clock: () => 5_000, startedMs: 0 });
  const none = await withTickBudget(spent, () => sweep(now + 2000));
  expect(none.fold).toMatchObject({ folded: [], left: 2 });
  expect(closed()).toBe(2);
});

test('E8 · a ledger that cannot be read is a failed pass with its reason, never «nothing to merge»', async () => {
  await unfolded(3);
  const good = readFileSync(ledger(), 'utf8');
  writeFileSync(ledger(), good.slice(0, good.length / 2));
  const broken = await sweep(now + 1000);
  expect(broken.fold).toEqual({ folded: [], refused: 0, left: 0, failed: true, why: 'Unreadable fleet ledger' });
  expect(JSON.parse(readFileSync(join(root, 'failure-inbox-sweep.json'), 'utf8')).fold).toEqual(broken.fold);
  writeFileSync(ledger(), good);
  expect((await sweep(now + 2000)).fold!.folded).toHaveLength(2);
});

/** sweeps whose board writes are kept: which cells were made */
const cells: string[] = [];
// The fixture files do not exist on main; this scene does not test Git's removal evidence.
const unavailableGit = () => ({ status: 1, stdout: '', stderr: 'not available in this simulation' });
const sweepCells = (at = now) => sweepFailures(root, at, { clock: () => at, mainGit: unavailableGit, brain: async () => 'P0 long STRUCTURAL', register: (_v, cell) => { cells.push(cell.id); } });
const testFail = (n: number, file = 'src/a.test.ts') => recordFailure('expect(received).toBe(expected)', { kind: 'test', ref: `${file} > suite > case ${n}`, evidence: `case ${n}` }, root, now);

test('C4 · many failing cases of one test file make one cell, and its launch names every case', async () => {
  cells.length = 0;
  const ids = [1, 2, 3, 4, 5, 6].map(n => testFail(n)), other = testFail(1, 'src/b.test.ts');
  await sweepCells();
  expect(cells).toHaveLength(2);
  expect(cells).toContain(`FU-MAIN-${other}`);
  const kept = ids.find(id => cells.includes(`FU-MAIN-${id}`))!;
  expect(coversOf(failures(root), kept).map(r => r.id).sort()).toEqual(ids.filter(id => id !== kept).sort());
  const text = place().find(g => g.id === `FU-MAIN-${kept}`)!.goal;
  for (const n of [1, 2, 3, 4, 5, 6]) expect(text).toContain(`case ${n}`);
});

test('E8 · a ledger somebody else holds leaves no cell behind; the next sweep makes the goal and its cell', async () => {
  cells.length = 0;
  const id = fail('Tab output stalled', 'pane-a');
  heldBy('fc-busy');
  await sweepCells();
  expect(cells).toEqual([]);
  expect(row(id).cell).toBeUndefined();
  expect(row(id).error).toContain('fc-busy');
  rmSync(join(conductorDir(root), 'conductor.lock'));
  await sweepCells(now + 1000);
  expect(cells).toEqual([goalOf(id)]);
  expect(waiting()).toEqual([goalOf(id)]);
});

test('E9 · a case that comes while the repair is at work gets its own cell, and later cases join that one', async () => {
  cells.length = 0;
  const first = testFail(1);
  await sweepCells();
  setGoal(`FU-MAIN-${first}`, { status: 'placed', host: 'pad-1' });
  const second = testFail(2), third = testFail(3);
  await sweepCells(now + 1000);
  expect(cells).toHaveLength(2);
  expect([second, third].filter(id => row(id).closed === undefined)).toHaveLength(1);
  expect(row(first).closed).toBeUndefined();
});

test('E11 · a repair that already has its PR takes no new case: the case gets its own cell', async () => {
  cells.length = 0;
  const first = testFail(1);
  await sweepCells();
  setGoal(`FU-MAIN-${first}`, { pr: 4242 });
  const second = testFail(2);
  await sweepCells(now + 1000);
  expect(row(second).closed).toBeUndefined();
  expect(cells).toEqual([`FU-MAIN-${first}`, `FU-MAIN-${second}`]);
});

test('E10 · a failure that keeps coming back stays on the cell it has: no second cell', async () => {
  cells.length = 0;
  const id = fail('Tab output stalled', 'pane-a');
  await sweepCells();
  for (let i = 0; i < 40; i++) fail('Tab output stalled', 'pane-a');
  await sweepCells(now + 1000);
  expect(row(id).structCell).toBe(goalOf(id));
  expect(new Set(cells)).toEqual(new Set([goalOf(id)]));
});

test('E12 · repeat promotion records structCell, STRUCTURAL and P0 on an existing real checklist cell without re-adding it', async () => {
  const prevState = process.env.ELANOUS_STATE_DIR;
  const prevSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const prevConfig = getElanousConfigDirOverride();
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  setElanousConfigDir(root);
  try {
    const id = fail('Tab output stalled', 'pane-a');
    await sweepFailures(root, now, { clock: () => now, brain: async () => 'P1 quick-win BOTH' });
    const version = releaseLine().working;
    expect(listChecklist(version).items.map(i => i.id)).toEqual([goalOf(id)]);
    expect(row(id).priority).toBe('P1');
    for (let i = 0; i < 40; i++) fail('Tab output stalled', 'pane-a');
    await sweepFailures(root, now + 1000, { clock: () => now + 1000, brain: async () => 'P1 quick-win BOTH' });
    expect(row(id).structCell).toBe(goalOf(id));
    expect(row(id).verdict).toBe('STRUCTURAL');
    expect(row(id).priority).toBe('P0');
    expect(listChecklist(version).items.map(i => i.id)).toEqual([goalOf(id)]);
  } finally {
    if (prevConfig === undefined) resetElanousConfigDir();
    else setElanousConfigDir(prevConfig);
    if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevState;
    if (prevSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = prevSource;
  }
});

test('E13 · reaching repeat threshold before the first sweep makes only FAIL-STRUCT-* and no separate FU-* cell', async () => {
  cells.length = 0;
  const id = fail('Tab output stalled', 'pane-a');
  for (let i = 0; i < 40; i++) fail('Tab output stalled', 'pane-a');
  await sweepCells();
  const structId = `FAIL-STRUCT-${id}`;
  expect(cells).toEqual([structId]);
  expect(row(id).cell).toBe(structId);
  expect(row(id).structCell).toBe(structId);
  expect(row(id).goalId).toBe(structId);
  expect(waiting()).toEqual([structId]);
  await sweepCells(now + 1000);
  expect(cells).toEqual([structId]);
});

test('E14 · joinRepair merges under the lock so newer count and evidence from a concurrent writer survive', async () => {
  cells.length = 0;
  const line = 'batch 12 requeue on worker';
  const kept = recordFailure(line, { kind: 'test', ref: 'src/a.test.ts > suite > case 1', evidence: 'case 1' }, root, now);
  await sweepFailures(root, now, {
    clock: () => now,
    mainGit: unavailableGit,
    register: (_v, cell) => { cells.push(cell.id); },
    brain: async () => 'P0 medium BOTH',
    act: async () => 'ran-remedy',
  });
  const second = recordFailure(line, { kind: 'test', ref: 'src/a.test.ts > suite > case 2', evidence: 'case 2' }, root, now);
  await sweepFailures(root, now + 1000, {
    clock: () => now + 1000,
    mainGit: unavailableGit,
    register: (_v, cell) => { cells.push(cell.id); },
    brain: async () => 'P0 medium BOTH',
    act: async (r) => {
      if (r.id === second) {
        recordFailure(line, { kind: 'test', ref: 'src/a.test.ts > suite > case 2', evidence: 'case 2 · first retry' }, root, now + 1000);
        recordFailure(line, { kind: 'test', ref: 'src/a.test.ts > suite > case 2', evidence: 'case 2 · newer trace' }, root, now + 1000);
      }
      return 'ran-remedy';
    },
  });
  expect(row(second).closed).toBeDefined();
  expect(row(second).proof).toBe(`merged-into ${kept}`);
  expect(row(second).count).toBe(3);
  expect(row(second).evidence).toBe('case 2 · newer trace');
});
