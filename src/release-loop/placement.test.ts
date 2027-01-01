import { afterEach, expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { Command } from 'commander';
import { registerReleaseCommands } from '../cli/release-cli.js';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, checklistHistory, listChecklist, setItem } from './checklist.js';
import { mergedPrsLast24h, placeCell as placeCellAt, planPullForward, rebalance, rolloverPublishedYellow, seatMove } from './placement.js';
import { move } from './feature-store.js';
import { CliUserError } from '../cli/cli-user-error.js';
import { listSchedules, setSchedule } from './release-schedule.js';
import { simCellContract } from '../ux-sim/sim-world/fleet/cell-contract.js';

let dir = '';
const now = new Date('2026-10-04T00:00:00.000Z');
const ghRepo = process.env.GH_REPO;
function setup() {
  // Fake `gh` binaries answer every call with PR rows, so name the repository instead of asking `gh repo view`.
  process.env.GH_REPO = 'owner/repo';
  dir = mkdtempSync(join(tmpdir(), 'release-placement-'));
  setElanousConfigDir(dir);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ release: { placement: { seatCap: { TC: 2, MK: 2 } } } }));
  for (const [version, deadline] of [['0.2.14', '05T02'], ['0.2.15', '05T12'], ['0.2.16', '06T02'], ['0.2.17', '07T02']] as const)
    setSchedule(version, { cutAt: `2026-10-${deadline}:00Z`, landBy: `2026-10-${deadline}:00Z` }, 'OP');
}
afterEach(() => { resetElanousConfigDir(); if (ghRepo === undefined) delete process.env.GH_REPO; else process.env.GH_REPO = ghRepo; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });
// a NEW cell placeCell writes is an ops cell here: placement is under test, not the contract — a kind-less new cell is a code cell
// the door asks a contract of (CELL-DOOR-NO-KIND-MEANS-CODE)
const placeCell: typeof placeCellAt = (input, deps) => placeCellAt({ dispatchKind: 'ops', ...input }, deps);
// the move row a test asserts — a carried writer row (field `writer` · «carry writer from …») may follow it in the history (main red since
// the writer carry landed: 6 placement tests read `.at(-1)` and met the writer row)
const lastMoveRow = (id: string) => checklistHistory(id).filter((row) => row.field !== 'writer').at(-1);
const cell = (id: string, priority: 'P0' | 'P1' | 'P2' = 'P2') => ({ id, title: id, owner: 'TC', priority, predecessors: [] });
const deps = () => ({ now, merged24h: 2 });

test('post-publish rollover preserves the original P0 verdict and retries without duplicates', () => {
  setup();
  addItem('0.2.14', cell('urgent', 'P0'));
  setItem('0.2.14', 'urgent', { disposition: 'known-issue', evidence: 'verified evidence' }, 'OP');
  const original = listChecklist('0.2.14').items.find(x => x.id === 'urgent');
  expect(rolloverPublishedYellow('0.2.14', '0.2.15')).toEqual(['urgent']);
  expect(listChecklist('0.2.14').items.find(x => x.id === 'urgent')).toEqual(original);
  expect(listChecklist('0.2.15').items.find(x => x.id === 'urgent')).toMatchObject({ status: 'yellow', priority: 'P0', body: expect.stringContaining('verified evidence') });
  expect(rolloverPublishedYellow('0.2.14', '0.2.15')).toEqual([]);
});

test('post-publish rollover refuses unrelated id collisions without overwriting', () => {
  setup();
  addItem('0.2.14', cell('collision'));
  addItem('0.2.15', { ...cell('collision'), title: 'unrelated' }, { allowDuplicateId: true });
  expect(() => rolloverPublishedYellow('0.2.14', '0.2.15')).toThrow('이월 충돌');
  expect(listChecklist('0.2.15').items[0]?.title).toBe('unrelated');
});

test('cut rollover skips resolved source cells and preserves edited or resolved target cells on retry', () => {
  setup();
  addItem('0.2.14', cell('carry'));
  addItem('0.2.14', cell('resolved'));
  setItem('0.2.14', 'resolved', { status: 'green', evidence: 'done' }, 'OP');
  expect(rolloverPublishedYellow('0.2.14', '0.2.15')).toEqual(['carry']);
  setItem('0.2.15', 'carry', { status: 'green', evidence: 'target done' }, 'OP');
  const target = listChecklist('0.2.15').items;
  expect(target).toHaveLength(1);
  expect(rolloverPublishedYellow('0.2.14', '0.2.15')).toEqual([]);
  expect(listChecklist('0.2.15').items).toEqual(target);
});

test('competing cut rollovers copy each cell only once', async () => {
  setup();
  addItem('0.2.14', cell('race'));
  const script = `import { setElanousConfigDir } from './src/elanous-config-dir.ts'; import { rolloverPublishedYellow } from './src/release-loop/placement.ts'; setElanousConfigDir(${JSON.stringify(dir)}); console.log(JSON.stringify(rolloverPublishedYellow('0.2.14','0.2.15')))`;
  const start = () => Bun.spawn([process.execPath, '-e', script], { cwd: process.cwd(), env: process.env, stdout: 'pipe', stderr: 'pipe' });
  const a = start(), b = start();
  const [ae, be, ao, bo, ar, br] = await Promise.all([a.exited, b.exited, new Response(a.stdout).text(), new Response(b.stdout).text(), new Response(a.stderr).text(), new Response(b.stderr).text()]);
  expect([ae, be], `${ar}\n${br}`).toEqual([0, 0]);
  expect([JSON.parse(ao), JSON.parse(bo)].flat()).toEqual(['race']);
  expect(listChecklist('0.2.15').items.map(x => x.id)).toEqual(['race']);
  expect(listChecklist('0.2.14').items.find(x => x.id === 'race')?.status).toBe('yellow');
});

test('cut rollover is all-or-nothing when one target collides', () => {
  setup();
  addItem('0.2.14', cell('first'));
  addItem('0.2.14', cell('collision'));
  addItem('0.2.15', cell('collision'), { allowDuplicateId: true });
  expect(() => rolloverPublishedYellow('0.2.14', '0.2.15')).toThrow();
  expect(listChecklist('0.2.15').items.map(x => x.id)).toEqual(['collision']);
});

test('merged PR throughput is measured from the first-class query within the exact last 24 hours', () => {
  setup();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const gh = join(bin, 'gh');
  const argsFile = join(dir, 'gh-args');
  writeFileSync(gh, `#!/bin/sh\nprintf "%s " "$@" > ${argsFile}\nprintf "%s\\n" "[{\\"number\\":1,\\"mergedAt\\":\\"2026-10-03T01:00:00Z\\"},{\\"number\\":2,\\"mergedAt\\":\\"2026-10-02T23:59:59Z\\"}]"\n`);
  chmodSync(gh, 0o700);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path ?? ''}`;
  try {
    // ORCH-LIVE-1008: outside a git checkout (like the installed package) the default resolver takes GH_REPO and passes it as --repo.
    const cwd = process.cwd();
    const outside = mkdtempSync(join(tmpdir(), 'placement-no-git-'));
    process.chdir(outside);
    try {
      process.env.GH_REPO = 'installed-owner/installed-repo';
      expect(mergedPrsLast24h(now)).toBe(1);
      expect(readFileSync(argsFile, 'utf8')).toContain('--repo installed-owner/installed-repo ');
      // No --repo · no harness.repo · no GH_REPO · not a git checkout → a user error naming what to set (no bare `gh`).
      delete process.env.GH_REPO;
      let thrown: unknown;
      try { mergedPrsLast24h(now); } catch (error) { thrown = error; }
      expect(thrown).toBeInstanceOf(CliUserError);
      expect(String((thrown as Error).message)).toContain('저장소를 못 정했다');
      expect((thrown as CliUserError).hint).toContain('harness.repo');
      expect((thrown as CliUserError).hint).toContain('GH_REPO');
    } finally { process.chdir(cwd); rmSync(outside, { recursive: true, force: true }); }
  }
  finally { if (path === undefined) delete process.env.PATH; else process.env.PATH = path; }
}, 60_000);

test('P0 next; P1 named deadline; P2 earliest capacity, seat cap and predecessor after its release', () => {
  setup();
  expect(placeCell(cell('incident', 'P0'), deps()).version).toBe('0.2.14');
  expect(placeCell({ ...cell('event', 'P1'), owner: 'MK', deadlineVersion: '0.2.15' }, deps()).version).toBe('0.2.15');
  expect(placeCell(cell('ordinary'), deps()).version).toBe('0.2.15');
  expect(placeCell({ ...cell('dependent'), predecessors: ['ordinary'] }, deps()).version).toBe('0.2.16');
  expect(() => placeCell({ ...cell('blocked', 'P0'), predecessors: ['ordinary'] }, deps())).toThrow('배치할 판이 없다');
  expect(listChecklist('0.2.16').items[0]).toMatchObject({ priority: 'P2', predecessors: ['ordinary'] });
  expect(placeCell(cell('overflow'), { ...deps(), seatCap: { TC: 1 } }).version).toBe('0.2.17');
}, 60_000);

test('rubric grades defer discretionary P3, keep P1/P2 earliest, and leave priority distinct', () => {
  setup();
  const options = { ...deps(), dryRun: true };
  expect(placeCell({ ...cell('grade-p1'), grade: 'P1' }, options).version).toBe('0.2.14');
  expect(placeCell({ ...cell('grade-p2'), grade: 'P2' }, options).version).toBe('0.2.14');
  expect(placeCell({ ...cell('grade-p3'), grade: 'P3' }, options).version).toBe('0.2.17');
  expect(placeCell({ ...cell('deadline', 'P1'), grade: 'P3', deadlineVersion: '0.2.15' }, options).version).toBe('0.2.15');
  expect(placeCell({ ...cell('incident', 'P0'), grade: 'P4' }, options).version).toBe('0.2.14');
  expect(() => placeCell({ ...cell('no-deadline'), grade: 'P1', priority: 'P1' }, options)).toThrow('P1 칸의 마감 판이 없다');
  expect(() => placeCell({ ...cell('drop'), grade: 'P4' }, deps())).toThrow('루브릭 P4 칸은 합치거나 빼야 한다');
  expect(() => placeCell({ ...cell('invalid'), grade: 'P0' as 'P1' }, options)).toThrow('잘못된 루브릭 등급');
  expect(listChecklist('0.2.17').items).toHaveLength(0);
}, 60_000);

test('cards-supplied rubric grade changes only discretionary release order, not ledger priority or capacity', () => {
  setup();
  addItem('0.2.17', { ...cell('full') });
  const options = { ...deps(), merged24h: 10, seatCap: { TC: 1 }, dryRun: true };
  const high = placeCell({ ...cell('high'), grade: 'P1' }, options);
  const low = placeCell({ ...cell('low'), grade: 'P3' }, options);
  expect(high.version).toBe('0.2.14');
  expect(low.version).toBe('0.2.16');
  expect(low.reason).toContain('P2 루브릭 P3: 착지 마감 내 가장 늦은 여유 판부터');
  expect(low.displaced).toEqual([]);
  expect(listChecklist('0.2.16').items).toHaveLength(0);
  expect(listChecklist('0.2.17').items.map((item) => item.id)).toEqual(['full']);
}, 60_000);

test('rubric P3 remains bounded by capacity, deadline and predecessor releases', () => {
  setup();
  addItem('0.2.14', { ...cell('base') });
  addItem('0.2.17', { ...cell('full') });
  const options = { ...deps(), seatCap: { TC: 1 }, merged24h: 10, dryRun: true };
  expect(placeCell({ ...cell('deferred'), grade: 'P3', predecessors: ['base'], deadlineVersion: '0.2.16' }, options).version).toBe('0.2.16');
  expect(placeCell({ ...cell('fallback'), grade: 'P3', predecessors: ['base'] }, options).version).toBe('0.2.16');
  expect(() => placeCell({ ...cell('too-late'), grade: 'P3', predecessors: ['full'], deadlineVersion: '0.2.16' }, options)).toThrow('배치할 판이 없다');
  expect(listChecklist('0.2.16').items).toHaveLength(0);
  expect(listChecklist('0.2.17').items.map((item) => item.id)).toEqual(['full']);
}, 60_000);

test('rubric P3 cannot defer an existing predecessor onto or past its dependent', () => {
  setup();
  addItem('0.2.14', { ...cell('base') });
  addItem('0.2.15', { ...cell('dependent'), owner: 'MK', predecessors: ['base'] });
  expect(placeCell({ ...cell('base'), grade: 'P3' }, { ...deps(), merged24h: 10 }).version).toBe('0.2.14');
  expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['base']);
  expect(checklistHistory('base').filter((row) => row.field === 'move')).toHaveLength(0);
}, 60_000);

test('rubric grade is not a ledger priority or a rebalance score', () => {
  setup();
  const decision = placeCell({ ...cell('deferred'), grade: 'P3' }, { ...deps(), merged24h: 10 });
  expect(decision.version).toBe('0.2.17');
  expect(listChecklist('0.2.17').items[0]).toMatchObject({ priority: 'P2' });
  expect(listChecklist('0.2.17').items[0]).not.toHaveProperty('grade');
  setSchedule('0.2.18', { cutAt: '2026-10-08T02:00:00Z', landBy: '2026-10-08T02:00:00Z' }, 'OP');
  const near = new Date('2026-10-07T01:00:00Z');
  expect(rebalance('0.2.17', { now: near, merged24h: 10, dryRun: true }).decisions.map((row) => row.id)).toEqual(['deferred']);
  expect(listChecklist('0.2.17').items.map((item) => item.id)).toEqual(['deferred']);
}, 60_000);

test('P0 incident goes to next release even if its old P2 deadline has expired', () => {
  setup();
  addItem('0.2.14', { ...cell('incident'), deadlineVersion: '0.2.14' });
  const later = new Date('2026-10-05T03:00:00Z');
  expect(placeCell({ ...cell('incident', 'P0'), deadlineVersion: '0.2.14' }, { now: later, merged24h: 10 }).version).toBe('0.2.15');
}, 60_000);

test('P1 displaces P2 into next release, with persisted move reason; dry run leaves ledger untouched', () => {
  setup();
  addItem('0.2.15', { ...cell('flex') });
  addItem('0.2.15', { id: 'existing', title: 'existing', owner: 'MK' });
  const p1 = { ...cell('urgent', 'P1'), deadlineVersion: '0.2.15' };
  const preview = placeCell(p1, { ...deps(), dryRun: true });
  expect(preview.displaced).toMatchObject([{ id: 'flex', from: '0.2.15', to: '0.2.16' }]);
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toEqual(['flex', 'existing']);
  expect(placeCell(p1, deps()).displaced).toEqual(preview.displaced);
  expect(lastMoveRow('flex')).toMatchObject({ field: 'move', from: '0.2.15', to: '0.2.16', reason: expect.stringContaining('P1 urgent') });
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toEqual(['existing', 'urgent']);
}, 60_000);

test('release without landing deadline cannot borrow its cut time as placement capacity', () => {
  setup();
  const schedules = [setSchedule('0.2.18', { cutAt: '2026-10-07T12:00Z' }, 'OP')];
  expect(() => placeCell(cell('no-deadline'), { ...deps(), schedules })).toThrow('배치할 판이 없다');
}, 60_000);

test('one displacement cannot hide an overfull release or exceed the destination seat cap', () => {
  setup();
  addItem('0.2.15', { ...cell('flex') });
  addItem('0.2.15', { ...cell('extra') });
  addItem('0.2.15', { id: 'other', title: 'other', owner: 'MK' });
  const before = listChecklist('0.2.15').items.map((item) => item.id);
  expect(() => placeCell({ ...cell('urgent', 'P1'), deadlineVersion: '0.2.15' }, deps())).toThrow('배치할 판이 없다');
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toEqual(before);
  move('extra', '0.2.15', '0.2.17', 'OP', undefined, undefined, 'free one slot');
  addItem('0.2.16', { ...cell('seat-full') });
  expect(() => placeCell({ ...cell('urgent', 'P1'), deadlineVersion: '0.2.15' }, { ...deps(), seatCap: { TC: 1 } })).toThrow('배치할 판이 없다');
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toEqual(['flex', 'other']);
}, 60_000);

test('P1 cannot displace a P2 predecessor onto its dependent in the next release', () => {
  setup();
  addItem('0.2.15', { ...cell('base') });
  addItem('0.2.15', { id: 'other', title: 'other', owner: 'MK', priority: 'P1' });
  addItem('0.2.16', { ...cell('dependent'), owner: 'MK', predecessors: ['base'] });
  expect(() => placeCell({ ...cell('urgent', 'P1'), deadlineVersion: '0.2.15' }, deps())).toThrow('배치할 판이 없다');
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toEqual(['base', 'other']);
  expect(listChecklist('0.2.16').items.map((item) => item.id)).toEqual(['dependent']);
  expect(checklistHistory('base').filter((row) => row.field === 'move')).toHaveLength(0);
}, 60_000);

test('P1 displaces an independent P2, not a predecessor of a cell in a later release', () => {
  setup();
  addItem('0.2.15', { ...cell('flex') });
  addItem('0.2.15', { ...cell('base') });
  addItem('0.2.16', { ...cell('dependent'), owner: 'MK', predecessors: ['base'] });
  const decision = placeCell({ ...cell('urgent', 'P1'), deadlineVersion: '0.2.15' }, { ...deps(), merged24h: 3 });
  expect(decision.displaced).toMatchObject([{ id: 'flex', from: '0.2.15', to: '0.2.16' }]);
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toEqual(['base', 'urgent']);
  expect(listChecklist('0.2.16').items.map((item) => item.id).sort()).toEqual(['dependent', 'flex']);
  expect(checklistHistory('base').filter((row) => row.field === 'move')).toHaveLength(0);
  expect(lastMoveRow('flex')).toMatchObject({ field: 'move', reason: expect.stringContaining('P1 urgent') });
}, 60_000);

test('existing cell cannot move onto or past a dependent in a later release', () => {
  setup();
  addItem('0.2.14', { ...cell('base') });
  addItem('0.2.15', { ...cell('dependent'), owner: 'MK', predecessors: ['base'] });
  const later = new Date('2026-10-05T03:00:00Z');
  expect(() => placeCell(cell('base', 'P0'), { now: later, merged24h: 10 })).toThrow('배치할 판이 없다');
  expect(() => placeCell(cell('base'), { now: later, merged24h: 10 })).toThrow('배치할 판이 없다');
  expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['base']);
  expect(checklistHistory('base').filter((row) => row.field === 'move')).toHaveLength(0);
}, 60_000);

test('existing cell priority override persists in the checklist and capacity rule uses the next release', () => {
  setup();
  addItem('0.2.14', { id: 'existing', title: 'existing', owner: 'TC', priority: 'P2' });
  expect(placeCell(cell('existing', 'P0'), deps()).version).toBe('0.2.14');
  expect(listChecklist('0.2.14').items[0]?.priority).toBe('P0');
  expect(checklistHistory('existing').find((row) => row.field === 'priority')).toMatchObject({ field: 'priority', from: 'P2', to: 'P0' });
}, 60_000);

test('freeze window holds operational rollout only — the frozen release still takes cells, including a P1 deadline', () => {
  setup();
  setSchedule('0.2.15', { freezeFrom: '2026-10-05T01:00Z', freezeUntil: '2026-10-05T03:00Z' }, 'OP');
  const duringFreeze = new Date('2026-10-05T01:30:00Z');
  expect(placeCell(cell('ordinary'), { now: duringFreeze, merged24h: 10 }).version).toBe('0.2.15');
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toContain('ordinary');
  expect(placeCell({ ...cell('event', 'P1'), deadlineVersion: '0.2.15' }, { now: duringFreeze, merged24h: 10 }).version).toBe('0.2.15');
}, 60_000);

test('backlog 0.9.0 is a placement source only: its cell moves out to a dated release and nothing is placed into it', () => {
  setup();
  setSchedule('0.9.0', { cutAt: '2026-12-31T00:00Z', landBy: '2026-12-31T00:00Z' }, 'OP');
  addItem('0.9.0', { id: 'later', title: 'later', owner: 'TC', priority: 'P2' });
  const decision = placeCell(cell('later'), { ...deps(), merged24h: 10 });
  expect(decision).toMatchObject({ from: '0.9.0', version: '0.2.14' });
  expect(listChecklist('0.9.0').items.map((item) => item.id)).not.toContain('later');
  expect(listChecklist('0.2.14').items.map((item) => item.id)).toContain('later');
  for (const version of ['0.2.14', '0.2.15', '0.2.16', '0.2.17']) for (let i = 0; i < 2; i++) addItem(version, { id: `fill-${version}-${i}`, title: 'fill', owner: 'MK' });
  expect(() => placeCell(cell('nowhere'), { ...deps(), merged24h: 1, seatCap: {} })).toThrow('배치할 판이 없다');
  expect(listChecklist('0.9.0').items.map((item) => item.id)).not.toContain('nowhere');
}, 60_000);

test('a second forward rollover needs a 쪼개기/닫기/\u{1F451} reason; first rollover and pull stay as before', () => {
  setup();
  const options = { ...deps(), merged24h: 10, seatCap: { TC: 10 } };
  addItem('0.2.14', { id: 'carry', title: 'carry', owner: 'TC' });
  // 첫 이월은 그대로 통과한다.
  seatMove('carry', '0.2.14', '0.2.15', 'TC', 'capacity', options);
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toContain('carry');
  // 두 번째 이월은 접두 없는 이유로 거부된다.
  expect(() => seatMove('carry', '0.2.15', '0.2.16', 'TC', 'again', options)).toThrow('두 번째 이월');
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toContain('carry');
  expect(listChecklist('0.2.16').items.map((item) => item.id)).not.toContain('carry');
  // «쪼개기:» 접두 이유로는 통과한다.
  seatMove('carry', '0.2.15', '0.2.16', 'TC', '쪼개기: 둘로 나눈다', options);
  expect(listChecklist('0.2.16').items.map((item) => item.id)).toContain('carry');
  expect(lastMoveRow('carry')).toMatchObject({ field: 'move', reason: '쪼개기: 둘로 나눈다' });

  for (const [id, reason] of [['close', '닫기: 완료 범위 고정'], ['ordered', `${String.fromCodePoint(0x1F451)}: 이번 판 착지`]] as const) {
    addItem('0.2.14', { id, title: id, owner: 'TC' });
    seatMove(id, '0.2.14', '0.2.15', 'TC', 'first move', options);
    seatMove(id, '0.2.15', '0.2.16', 'TC', reason, options);
    expect(lastMoveRow(id)).toMatchObject({ field: 'move', reason });
  }
}, 60_000);

test('seat moves only its own cell one release with reason; other owner pull denied with COO request', () => {
  setup();
  addItem('0.2.14', { id: 'mk', title: 'MK cell', owner: 'MK' });
  expect(() => seatMove('mk', '0.2.14', '0.2.15', 'TC', 'pull')).toThrow('COO 에 요청');
  expect(() => seatMove('mk', '0.2.14', '0.2.15', 'MK', ' ')).toThrow('이유');
  expect(() => seatMove('mk', '0.2.14', '0.2.16', 'MK', 'skip')).toThrow('COO 에 요청');
  seatMove('mk', '0.2.14', '0.2.15', 'MK/sub', 'capacity', { ...deps(), merged24h: 10 });
  expect(lastMoveRow('mk')).toMatchObject({ reason: 'capacity', by: 'MK/sub' });
}, 60_000);

test('CLI place/rebalance dry runs preserve ledger; seat CLI denies foreign pull with COO request', async () => {
  setup();
  const lines: string[] = [];
  const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
  const previous = process.env.ELANOUS_TRACK;
  const path = process.env.PATH;
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const recent = new Date(Date.now() - 3_600_000).toISOString();
  writeFileSync(join(bin, 'pr.json'), JSON.stringify(Array.from({ length: 40 }, (_, number) => ({ number, mergedAt: recent }))));
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncat '${join(bin, 'pr.json')}'\n`);
  chmodSync(join(bin, 'gh'), 0o700);
  process.env.PATH = `${bin}:${path ?? ''}`;
  // The CLI reads the real clock, so its schedule must stay in the future whenever the suite runs.
  for (const [index, version] of ['0.2.14', '0.2.15', '0.2.16', '0.2.17'].entries()) {
    const at = new Date(Date.now() + (index + 1) * 86_400_000).toISOString();
    setSchedule(version, { cutAt: at, landBy: at }, 'OP');
  }
  try {
    addItem('0.2.14', { id: 'K', title: 'K', owner: 'MK', priority: 'P2' });

    const cmd = new Command(); registerReleaseCommands(cmd);
    const run = async (...args: string[]) => cmd.parseAsync(['release', ...args], { from: 'user' });
    await run('checklist', 'set', 'K', '--version', '0.2.14', '--deadline-version', '0.2.16');
    expect(listChecklist('0.2.14').items[0]?.deadlineVersion).toBe('0.2.16');
    delete process.env.ELANOUS_TRACK;
    await expect(run('checklist', 'move', 'K', '--from', '0.2.14', '--to', '0.2.15')).rejects.toThrow('이동 이유');
    await expect(run('place', 'K', '--priority', 'P0')).rejects.toThrow('COO 에 요청');
    process.env.ELANOUS_TRACK = 'TC';
    await expect(run('checklist', 'move', 'K', '--from', '0.2.14', '--to', '0.2.15', '--reason', 'pull')).rejects.toThrow('COO 에 요청');
    expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['K']);
    process.env.ELANOUS_TRACK = 'OP';
    await run('place', 'K', '--priority', 'P0', '--dry-run');
    expect(lines.at(-1)).toContain('드라이런');
    expect(listChecklist('0.2.14').history.filter((row) => row.id === 'K')).toHaveLength(2);
    await run('rebalance', '--version', '0.2.14', '--dry-run');
    expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['K']);
    delete process.env.ELANOUS_TRACK;
    await run('checklist', 'move', 'K', '--from', '0.2.14', '--to', '0.2.15', '--reason', 'anonymous session');
    expect(listChecklist('0.2.15').items.map((item) => item.id)).toEqual(['K']);
  } finally {
    output.mockRestore();
    if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
    if (previous === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previous;
  }
}, 60_000);

test('CLI refuses to assert P2 for a cell without recorded priority', async () => {
  setup();
  addItem('0.2.14', { id: 'unknown', title: 'unknown', owner: 'TC' });
  const previous = process.env.ELANOUS_TRACK;
  process.env.ELANOUS_TRACK = 'OP';
  const lines: string[] = [];
  const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
  try {
    const cmd = new Command(); registerReleaseCommands(cmd);
    await expect(cmd.parseAsync(['release', 'place', 'unknown', '--dry-run'], { from: 'user' })).rejects.toThrow('--priority P0|P1|P2');
    expect(lines.join(' ')).not.toContain('P2');
    expect(listChecklist('0.2.14').items[0]?.priority).toBeUndefined();
  } finally {
    output.mockRestore();
    if (previous === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previous;
  }
}, 60_000);

test('rebalance checks cumulative PR/seat capacity and does not move a predecessor onto its dependent', () => {
  setup();
  const near = new Date('2026-10-05T01:00:00Z');
  addItem('0.2.14', { ...cell('first') });
  addItem('0.2.14', { ...cell('second') });
  expect(rebalance('0.2.14', { now: near, merged24h: 4, seatCap: { TC: 1 } }).decisions.map((row) => row.id)).toEqual(['first']);
  expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['second']);
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toEqual(['first']);
  addItem('0.2.14', { ...cell('base') });
  addItem('0.2.15', { ...cell('dependent'), owner: 'MK', predecessors: ['base'] });
  expect(rebalance('0.2.14', { now: near, merged24h: 20 }).decisions.map((row) => row.id)).toEqual(['second']);
  expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['base']);
  expect(checklistHistory('base').filter((row) => row.field === 'move')).toHaveLength(0);
}, 60_000);

test('CEO load blocks rebalance with named adjustments and CLI never calls the blocked cell absent', async () => {
  setup();
  const current = new Date(Date.now() + 3_600_000).toISOString();
  const destination = new Date(Date.now() + 86_400_000).toISOString();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(destination));
  setSchedule('0.2.14', { cutAt: current, landBy: current }, 'OP');
  setSchedule('0.2.15', { cutAt: destination, landBy: destination }, 'OP');
  addItem('0.2.14', { ...cell('sns'), owner: 'MK', ceoMinutes: 20, ceoDate: day });
  addItem('0.2.15', { ...cell('youtube'), owner: 'MK', ceoMinutes: 20, ceoDate: day });
  const preview = rebalance('0.2.14', { merged24h: 40, dryRun: true });
  expect(preview.decisions).toEqual([]);
  const blocked = preview.blocked[0]!;
  expect([blocked.id, blocked.from, blocked.to]).toEqual(['sns', '0.2.14', '0.2.15']);
  expect(blocked.reason.includes('대표 손 과부하')).toBe(true);
  expect(blocked.reason.includes('40분 > 하루 상한 30분')).toBe(true);
  for (const alternative of ['늦추기', '자리 대행', '묶기']) expect(blocked.reason.includes(alternative)).toBe(true);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const recent = new Date().toISOString();
  writeFileSync(join(bin, 'pr.json'), JSON.stringify(Array.from({ length: 40 }, (_, number) => ({ number, mergedAt: recent }))));
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncat '${join(bin, 'pr.json')}'\n`);
  chmodSync(join(bin, 'gh'), 0o700);
  const path = process.env.PATH;
  const track = process.env.ELANOUS_TRACK;
  const lines: string[] = [];
  const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
  try {
    process.env.PATH = `${bin}:${path ?? ''}`;
    process.env.ELANOUS_TRACK = 'OP';
    const cmd = new Command(); registerReleaseCommands(cmd);
    await cmd.parseAsync(['release', 'rebalance', '--version', '0.2.14'], { from: 'user' });
    expect(lines.join('\n')).toContain('⛔ sns 0.2.14 → 0.2.15 이월 거부');
    for (const alternative of ['늦추기', '자리 대행', '묶기']) expect(lines.join('\n')).toContain(alternative);
    expect(lines.join('\n')).not.toContain('이월할 미시작 칸 없음');
    expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['sns']);
    expect(checklistHistory('sns').filter((row) => row.field === 'move')).toHaveLength(0);
  } finally {
    output.mockRestore();
    if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
    if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
  }
}, 60_000);

test('rebalance enforces cumulative destination PR capacity across seats', () => {
  setup();
  const near = new Date('2026-10-05T01:00:00Z');
  addItem('0.2.14', { ...cell('tc') });
  addItem('0.2.14', { ...cell('mk'), owner: 'MK' });
  expect(rebalance('0.2.14', { now: near, merged24h: 4, dryRun: true }).decisions.map((row) => row.id)).toEqual(['tc']);
  expect(listChecklist('0.2.15').items).toHaveLength(0);
  expect(rebalance('0.2.14', { now: near, merged24h: 4 }).decisions.map((row) => row.id)).toEqual(['tc']);
  expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['mk']);
}, 60_000);

test('rebalance defers lower rubric score first and leaves the higher score in the current release', () => {
  setup();
  const near = new Date('2026-10-05T01:00:00Z');
  addItem('0.2.14', { ...cell('hi'), title: 'hi 루브릭: A3 E3 R3 D3 M3 B3 S0 X0' });
  addItem('0.2.14', { ...cell('lo'), title: 'lo 루브릭: A0 E0 R0 D0 M0 B0 S0 X0' });
  const result = rebalance('0.2.14', { now: near, merged24h: 4 });
  expect(result.decisions.map((row) => row.id)).toEqual(['lo']);
  expect(result.blocked).toContainEqual({ id: 'hi', from: '0.2.14', to: '0.2.15', reason: '다음 판 PR 용량 초과' });
  expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['hi']);
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toEqual(['lo']);
  expect(result.decisions[0]?.reason).toBe('0.2.14 착지 마감 2시간 전 미시작 칸 이월 · 루브릭 0');
  expect(lastMoveRow('lo')?.reason).toBe(result.decisions[0]?.reason);
}, 60_000);

test('rebalance sorts scored cells before unscored cells and preserves original order for ties', () => {
  setup();
  const near = new Date('2026-10-05T01:00:00Z');
  addItem('0.2.14', { ...cell('plain-first') });
  addItem('0.2.14', { ...cell('score-first'), title: 'score-first 루브릭: A0 E0 R0 D0 M0 B0 S0 X0' });
  addItem('0.2.14', { ...cell('score-second'), title: 'score-second 루브릭: A0 E0 R0 D0 M0 B0 S0 X0' });
  addItem('0.2.14', { ...cell('plain-second') });
  const result = rebalance('0.2.14', { now: near, merged24h: 40, seatCap: { TC: 4 }, dryRun: true });
  expect(result.decisions.map((row) => row.id)).toEqual(['score-first', 'score-second', 'plain-first', 'plain-second']);
  expect(result.decisions.map((row) => row.reason)).toEqual([
    '0.2.14 착지 마감 2시간 전 미시작 칸 이월 · 루브릭 0',
    '0.2.14 착지 마감 2시간 전 미시작 칸 이월 · 루브릭 0',
    '0.2.14 착지 마감 2시간 전 미시작 칸 이월',
    '0.2.14 착지 마감 2시간 전 미시작 칸 이월',
  ]);
  expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['plain-first', 'score-first', 'score-second', 'plain-second']);
}, 60_000);

test('seat move rejects deadline, capacity, and dependent constraints before writing history (a freeze window does not block it)', () => {
  setup();
  const options = { ...deps(), merged24h: 10 };
  addItem('0.2.14', { ...cell('base'), deadlineVersion: '0.2.14' });
  expect(() => seatMove('base', '0.2.14', '0.2.15', 'TC', 'delay', options)).toThrow('마감 판');
  setSchedule('0.2.15', { freezeFrom: '2026-10-04T00:00Z', freezeUntil: '2026-10-04T01:00Z' }, 'OP');
  addItem('0.2.14', { ...cell('flex') });
  addItem('0.2.15', { ...cell('full') });
  expect(() => seatMove('flex', '0.2.14', '0.2.15', 'TC', 'delay', { ...options, seatCap: { TC: 1 } })).toThrow('자리 용량');
  expect(() => seatMove('flex', '0.2.14', '0.2.15', 'TC', 'delay', { ...options, merged24h: 1 })).toThrow('PR 용량');
  addItem('0.2.15', { ...cell('dependent'), owner: 'MK', predecessors: ['flex'] });
  expect(() => seatMove('flex', '0.2.14', '0.2.15', 'TC', 'delay', options)).toThrow('의존 칸');
  expect(checklistHistory('flex').filter((row) => row.field === 'move')).toHaveLength(0);
}, 60_000);

test('same priority places the accelerator cell first by displacing an unmarked peer', () => {
  setup();
  addItem('0.2.14', { ...cell('ordinary'), title: '일반 칸' });
  const decision = placeCell({ ...cell('accel'), title: '스마트 머지', accelerator: true }, { ...deps(), seatCap: { TC: 1 }, merged24h: 2 });
  expect(decision.version).toBe('0.2.14');
  expect(decision.displaced.map((row) => row.id)).toEqual(['ordinary']);
  expect(decision.reason).toContain('가속 등급');
  expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['accel']);
  expect(listChecklist('0.2.14').items[0]?.accelerator).toBe(true);
  expect(lastMoveRow('ordinary')).toMatchObject({ field: 'move', reason: expect.stringContaining('가속 등급 accel') });
}, 60_000);

test('an accelerator cell still takes the earliest version with room and displaces nobody', () => {
  setup();
  const decision = placeCell({ ...cell('accel'), accelerator: true }, { ...deps(), seatCap: { TC: 2 }, merged24h: 2 });
  expect(decision.version).toBe('0.2.14');
  expect(decision.displaced).toEqual([]);
  expect(listChecklist('0.2.14').items[0]?.accelerator).toBe(true);
}, 60_000);

test('a P1 accelerator keeps the P1 rule of pushing a P2 cell', () => {
  setup();
  addItem('0.2.14', { ...cell('low', 'P2'), title: 'low' });
  const decision = placeCell({ ...cell('accel', 'P1'), deadlineVersion: '0.2.14', accelerator: true }, { ...deps(), seatCap: { TC: 1 }, merged24h: 2 });
  expect(decision.version).toBe('0.2.14');
  expect(decision.displaced.map((row) => row.id)).toEqual(['low']);
}, 60_000);

test('the accelerator flag round-trips on the ledger and can be cleared', () => {
  setup();
  addItem('0.2.16', { id: 'X', title: 'x', owner: 'TC', priority: 'P2' });
  setItem('0.2.16', 'X', { accelerator: true }, 'OP');
  expect(listChecklist('0.2.16').items[0]?.accelerator).toBe(true);
  expect(checklistHistory('X').find((row) => row.field === 'accelerator')).toMatchObject({ from: null, to: true, by: 'OP' });
  setItem('0.2.16', 'X', { accelerator: null }, 'OP');
  expect(listChecklist('0.2.16').items[0]?.accelerator).toBeUndefined();
}, 60_000);

test('rebalance moves only unstarted yellow cells in two-hour pre-deadline window', () => {
  setup();
  addItem('0.2.14', { id: 'new', title: 'new', owner: 'TC' });
  addItem('0.2.14', { id: 'started', title: 'started', owner: 'MK' });
  setItem('0.2.14', 'started', { evidence: 'started' }, 'MK');
  const near = new Date('2026-10-05T01:00:00Z');
  expect(rebalance('0.2.14', { now, dryRun: true })).toEqual({ decisions: [], blocked: [] });
  expect(rebalance('0.2.14', { now: near, merged24h: 10, dryRun: true }).decisions.map((row) => row.id)).toEqual(['new']);
  expect(listChecklist('0.2.14').items).toHaveLength(2);
  rebalance('0.2.14', { now: near, merged24h: 10 });
  expect(lastMoveRow('new')).toMatchObject({ field: 'move', reason: expect.stringContaining('2시간 전') });
  expect(listChecklist('0.2.14').items.map((item) => item.id)).toEqual(['started']);
  addItem('0.2.15', { id: 'late', title: 'late', owner: 'MK', deadlineVersion: '0.2.15' });
  const before = listChecklist('0.2.15').items.map((item) => item.id);
  expect(rebalance('0.2.15', { now: new Date('2026-10-05T11:00:00Z'), merged24h: 10 }).decisions.map((row) => row.id)).toEqual(['new']);
  expect(listChecklist('0.2.15').items.map((item) => item.id)).toEqual(['late']);
  expect(before).toEqual(['new', 'late']);
}, 60_000);

test('ORCH-LIVE-1008: a released copy of an id never blocks placement (open copy wins); two open copies still do', () => {
  setup();
  for (const version of ['0.2.10', '0.2.11']) {
    setSchedule(version, { cutAt: '2026-10-01T02:00:00Z', landBy: '2026-10-01T02:00:00Z' }, 'OP');
    addItem(version, { id: 'IA1', title: `IA1 of ${version}`, owner: 'TC' }, { allowDuplicateId: true });
  }
  addItem('0.2.11', { id: 'INSIDE1', title: 'old INSIDE1', owner: 'UX' }, { allowDuplicateId: true });
  addItem('0.2.15', { id: 'INSIDE1', title: 'INSIDE1', owner: 'TC' }, { allowDuplicateId: true });
  expect(placeCell(cell('fresh'), { ...deps(), released: '0.2.13', dryRun: true }).version).toBe('0.2.14');
  // released-only copy: still refused as history
  expect(() => placeCell(cell('IA1'), { ...deps(), released: '0.2.13', dryRun: true })).toThrow('이미 발행된 판의 칸은 배치하지 않는다: IA1');
  // the open copy (0.2.15) is the one placement sees, not the 0.2.11 history
  expect(placeCell(cell('INSIDE1'), { ...deps(), released: '0.2.13', dryRun: true }).version).not.toBe('0.2.11');
  // a released cell that once depended on the old INSIDE1 is history: it does not pin the open INSIDE1
  addItem('0.2.10', { id: 'OLDDEP', title: 'old dependent', owner: 'UX', predecessors: ['INSIDE1'] });
  expect(placeCell(cell('INSIDE1'), { ...deps(), released: '0.2.13', dryRun: true }).version).not.toBe('0.2.11');
  addItem('0.2.14', { id: 'INSIDE1', title: 'INSIDE1 twice', owner: 'TC' }, { allowDuplicateId: true });
  expect(() => placeCell(cell('fresh2'), { ...deps(), released: '0.2.13', dryRun: true })).toThrow('여러 판의 같은 칸: INSIDE1');
}, 60_000);

test('ORCH-LIVE-1008: a pre-existing dependency violation elsewhere on the board does not block an unrelated placement', () => {
  setup();
  // CELL-DEPENDS-ID: a predecessor must exist when it is named, so the predecessor goes in first — same board.
  addItem('0.2.15', { id: 'after', title: 'after', owner: 'MK' });
  addItem('0.2.14', { id: 'before', title: 'before', owner: 'MK', predecessors: ['after'] });
  expect(placeCell(cell('unrelated'), { ...deps(), released: '0.2.13', dryRun: true }).version).toMatch(/^0\.2\.1[4-7]$/);
  // a placement that depends on a cell is still placed after it
  const after = placeCell({ ...cell('needs-after'), predecessors: ['after'] }, { ...deps(), released: '0.2.13', dryRun: true }).version;
  expect(['0.2.16', '0.2.17']).toContain(after);
}, 60_000);

test('ORCH-LIVE-1008: a released cell that once depended on an id does not pin a seat move of the open cell', () => {
  setup();
  setSchedule('0.2.10', { cutAt: '2026-10-01T02:00:00Z', landBy: '2026-10-01T02:00:00Z' }, 'OP');
  addItem('0.2.14', { id: 'mk2', title: 'MK cell', owner: 'MK' });
  addItem('0.2.10', { id: 'OLDDEP', title: 'old dependent', owner: 'MK', predecessors: ['mk2'] }, { allowDuplicateId: true });
  expect(() => seatMove('mk2', '0.2.14', '0.2.15', 'MK', 'capacity', { ...deps(), merged24h: 10, released: '0.2.13', dryRun: true })).not.toThrow();
}, 60_000);


test('ORCH-LIVE-1008: rebalance and seat moves of an open cell are not blocked by a released copy of its id or a released dependent', () => {
  setup();
  const near = new Date('2026-10-05T01:00:00Z');
  setSchedule('0.2.10', { cutAt: '2026-10-01T02:00:00Z', landBy: '2026-10-01T02:00:00Z' }, 'OP');
  addItem('0.2.10', { id: 'dup', title: 'old dup', owner: 'TC' });
  addItem('0.2.10', { id: 'OLDDEP2', title: 'old dependent', owner: 'TC', predecessors: ['dup'] });
  addItem('0.2.14', { ...cell('dup') }, { allowDuplicateId: true });
  const balanced = rebalance('0.2.14', { now: near, merged24h: 4, released: '0.2.13', dryRun: true });
  expect(balanced.blocked).toEqual([]);
  expect(balanced.decisions.map((row) => row.id)).toEqual(['dup']);
  addItem('0.2.10', { id: 'mkdup', title: 'old mk', owner: 'MK' }, { allowDuplicateId: true });
  addItem('0.2.14', { id: 'mkdup', title: 'MK cell', owner: 'MK' }, { allowDuplicateId: true });
  expect(() => seatMove('mkdup', '0.2.14', '0.2.15', 'MK', 'capacity', { ...deps(), merged24h: 10, released: '0.2.13', dryRun: true })).not.toThrow();
}, 60_000);

const pullCell = (id: string, priority: 'P0' | 'P1' | 'P2' = 'P1') =>
  ({ ...cell(id, priority), title: `대상 경로: src/release-loop/placement.ts\n${id}` });
const pullDeps = () => {
  const schedules = listSchedules();
  return { ...deps(), schedules, checklists: new Map(schedules.map(({ version }) => [version, listChecklist(version).items] as const)),
    released: '0.2.13', seatCap: { TC: 2, MK: 2 }, ceoDailyCap: 30, ceoCalendar: {},
    signal: { order: [] as string[], hold: [] as string[] }, targetPathExists: (path: string) => path === 'src/release-loop/placement.ts' };
};

test('planPullForward selects next-release signal order then P0/P1, caps at five, and excludes unsafe cells', () => {
  setup();
  for (const id of ['a', 'b']) addItem('0.2.14', { ...cell(id, 'P0'), owner: 'MK' });
  addItem('0.2.14', { ...cell('finished', 'P0'), owner: 'MK' });
  setItem('0.2.14', 'finished', { status: 'green' }, 'OP');
  for (const id of ['p1a', 'p1b', 'p1c', 'p1d', 'p0a', 'p0b', 'p0c']) addItem('0.2.15', pullCell(id, id.startsWith('p0') ? 'P0' : 'P1'));
  addItem('0.2.15', pullCell('p2', 'P2'));
  addItem('0.2.15', pullCell('held', 'P0'));
  addItem('0.2.15', { ...pullCell('human'), title: '대상 경로: src/release-loop/placement.ts\n실기기 확인' });
  addItem('0.2.15', { ...pullCell('approval'), title: '대상 경로: src/release-loop/placement.ts\n\u{1F451} 승인' });
  addItem('0.2.15', { ...pullCell('manual-approval'), title: '대상 경로: src/release-loop/placement.ts\n수동 승인' });
  for (const [id, label] of [['manual-en', 'manual approval'], ['human-en', 'human review'], ['hand-work', '손 구현 착수']] as const)
    addItem('0.2.15', { ...pullCell(id), title: `대상 경로: src/release-loop/placement.ts\n${label}` });
  addItem('0.2.15', { ...pullCell('no-path'), title: '설명만 있는 칸' });
  addItem('0.2.15', { ...pullCell('fake-path'), title: '대상 경로: 없음\n설명' });
  addItem('0.2.15', { ...pullCell('no-file'), title: '대상 경로: src/not-real-pull-forward.ts\n설명' });
  addItem('0.2.15', { ...pullCell('later-path'), title: '설명\n대상 경로: src/release-loop/placement.ts' });
  addItem('0.2.14', { ...cell('unresolved'), owner: 'MK' });
  addItem('0.2.15', { ...pullCell('dependent'), predecessors: ['unresolved'] });
  const plan = planPullForward({ ...pullDeps(), merged24h: 100, seatCap: { TC: 20, MK: 20 },
    signal: { order: ['p1d', 'p0c', 'p1d'], hold: ['held'] } });
  expect(plan.decisions.map((row) => row.id)).toEqual(['p1d', 'p0c', 'p0a', 'p0b', 'p1a']);
  expect(plan.decisions.every((row) => row.from === '0.2.15' && row.version === '0.2.14')).toBe(true);
  expect(listChecklist('0.2.15').items).toHaveLength(20);
  expect(checklistHistory('p1d').filter((row) => row.field === 'move')).toHaveLength(0);
}, 60_000);

test('a completed historical copy cannot hide an incomplete predecessor with the same id', () => {
  setup();
  setSchedule('0.2.10', { cutAt: '2026-10-01T00:00Z', landBy: '2026-10-01T00:00Z' }, 'OP');
  addItem('0.2.10', { ...cell('predecessor'), owner: 'MK' });
  setItem('0.2.10', 'predecessor', { status: 'green' }, 'OP');
  addItem('0.2.14', { ...cell('predecessor'), owner: 'MK' }, { allowDuplicateId: true });
  addItem('0.2.15', { ...pullCell('dependent'), predecessors: ['predecessor'] });
  const plan = planPullForward({ ...pullDeps(), merged24h: 100 });
  expect(plan).toEqual({ decisions: [], blocked: [], excluded: [
    { id: 'dependent', from: '0.2.15', to: '0.2.14', reason: '선행 칸 predecessor 미완료 — 당겨오기 제외' },
  ] });
}, 60_000);

test('missing traffic order uses P0 before P1 while preserving ledger order within a priority', () => {
  setup();
  addItem('0.2.15', pullCell('p1-first', 'P1'));
  addItem('0.2.15', pullCell('p0', 'P0'));
  addItem('0.2.15', pullCell('p1-second', 'P1'));
  const plan = planPullForward({ ...pullDeps(), merged24h: 100, seatCap: { TC: 20 }, signal: { hold: [] } });
  expect(plan.decisions.map((row) => row.id)).toEqual(['p0', 'p1-first', 'p1-second']);
}, 60_000);

test('target declaration is on the first line; an explicitly new file remains eligible', () => {
  setup();
  addItem('0.2.15', { ...pullCell('later-only'), title: '설명만 있음\n대상 경로: src/release-loop/placement.ts' });
  addItem('0.2.15', { ...pullCell('human-review'), title: '대상 경로: src/release-loop/placement.ts\n\u{1F451} 검토' });
  addItem('0.2.15', { ...pullCell('new-file'), title: '대상 경로: src/new-pull-forward.ts\n신설: 신규 모듈' });
  addItem('0.2.15', { ...pullCell('new-empty'), title: '대상 경로: src/new-empty.ts\n신설:' });
  addItem('0.2.15', { ...pullCell('new-other'), title: '대상 경로: src/new-other.ts\n신설: src/old.ts' });
  expect(planPullForward({ ...pullDeps(), seatCap: { TC: 10, MK: 2 }, merged24h: 100 }).decisions.map((row) => row.id))
    .toEqual(['new-file', 'new-empty', 'new-other']);
}, 60_000);

test('pull-forward keeps comma-separated existing target paths eligible', () => {
  setup();
  addItem('0.2.15', { ...pullCell('two-files'), title: '대상 경로: src/release-loop/placement.ts, src/release-loop/checklist.ts\n기존 칸' });
  const base = pullDeps();
  expect(planPullForward({ ...base, targetPathExists: (path) =>
    path === 'src/release-loop/placement.ts' || path === 'src/release-loop/checklist.ts',
    seatCap: { TC: 10, MK: 2 }, merged24h: 100 }).decisions.map((row) => row.id)).toEqual(['two-files']);
}, 60_000);

test('planPullForward applies P0 ≤3 and the inclusive four-hour landing deadline boundary', () => {
  setup();
  addItem('0.2.15', pullCell('ready', 'P0'));
  addItem('0.2.15', { ...pullCell('missing'), title: '대상 경로: src/not-real-pull-forward.ts\nmissing' });
  for (const index of [0, 1, 2, 3]) addItem('0.2.14', { ...cell(`p0-${index}`, 'P0'), owner: 'MK' });
  const base = () => ({ ...pullDeps(), merged24h: 100, seatCap: { TC: 20, MK: 20 } });
  expect(planPullForward(base()).decisions).toEqual([]);
  expect(planPullForward(base()).blocked[0]?.reason).toContain('남은 P0 4 > 3');
  setItem('0.2.14', 'p0-3', { status: 'green' }, 'OP');
  expect(planPullForward(base()).decisions.map((row) => row.id)).toEqual(['ready']);
  const land = Date.parse('2026-10-05T02:00:00Z');
  expect(planPullForward({ ...base(), now: new Date(land - 4 * 60 * 60 * 1000) }).decisions.map((row) => row.id)).toEqual(['ready']);
  const tooLate = planPullForward({ ...base(), now: new Date(land - 4 * 60 * 60 * 1000 + 1) });
  expect(tooLate.decisions).toEqual([]);
  expect(tooLate.blocked).toEqual([expect.objectContaining({ id: 'ready', reason: expect.stringContaining('4시간 미만') })]);
  const distinct = listSchedules().map((row) => row.version === '0.2.14'
    ? { ...row, cutAt: new Date(land + 60 * 60 * 1000).toISOString() } : row);
  const boundary = new Date(land - 3.5 * 60 * 60 * 1000);
  expect(planPullForward({ ...base(), schedules: distinct, now: boundary }).decisions).toEqual([]);
  const noLandBy = distinct.map((row) => row.version === '0.2.14' ? { ...row, landBy: null } : row);
  expect(planPullForward({ ...base(), schedules: noLandBy, now: boundary })
    .decisions.map((row) => row.id)).toEqual(['ready']);
}, 60_000);

test('pull-forward uses only the supplied checkout path probe', () => {
  setup();
  addItem('0.2.15', pullCell('ready', 'P1'));
  const base = { ...pullDeps(), merged24h: 100, seatCap: { TC: 20 } };
  expect(planPullForward({ ...base, targetPathExists: () => false }).decisions).toEqual([]);
  expect(planPullForward({ ...base, targetPathExists: (path) => path === 'src/release-loop/placement.ts' })
    .decisions.map((row) => row.id)).toEqual(['ready']);
  expect(() => planPullForward({ ...base, targetPathExists: undefined as unknown as (path: string) => boolean })).toThrow('경로 판정기');
}, 60_000);

test('pull-forward CLI exposes a read-only production caller and requires readable traffic', async () => {
  setup();
  const land = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const nextLand = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toISOString();
  setSchedule('0.2.14', { cutAt: land, landBy: land }, 'OP');
  setSchedule('0.2.15', { cutAt: nextLand, landBy: nextLand }, 'OP');
  addItem('0.2.14', { ...cell('unresolved'), owner: 'MK' });
  addItem('0.2.15', pullCell('ready', 'P0'));
  addItem('0.2.15', pullCell('signal-first', 'P1'));
  addItem('0.2.15', pullCell('held', 'P1'));
  addItem('0.2.15', { ...pullCell('no-path', 'P1'), title: '설명만 있는 칸' });
  addItem('0.2.15', { ...pullCell('dependent', 'P1'), predecessors: ['unresolved'] });
  const traffic = join(dir, 'traffic.json');
  writeFileSync(traffic, JSON.stringify({ global: 'green', order: ['signal-first', 'ready'], hold: ['held'] }));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const gh = join(bin, 'gh');
  const mergedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  writeFileSync(gh, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(Array.from({ length: 10 }, (_, index) => ({ number: index + 1, mergedAt })))}'\n`);
  chmodSync(gh, 0o700);
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath ?? ''}`;
  const checkout = join(import.meta.dir, '..', '..');
  const targetFile = join(checkout, 'src/release-loop/placement.ts');
  const targetBefore = readFileSync(targetFile);
  const cmd = new Command();
  registerReleaseCommands(cmd);
  const lines: string[] = [];
  const output = spyOn(console, 'log').mockImplementation((value: string) => { lines.push(String(value)); });
  const jsonLines: string[] = [];
  const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
    jsonLines.push(String(chunk).trim());
    (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.();
    return true;
  }) as typeof process.stdout.write);
  try {
    await cmd.parseAsync(['release', 'pull-forward', '--dry-run', '--traffic', traffic, '--checkout', checkout], { from: 'user' });
    const selected = lines.filter((line) => line.startsWith('· 드라이런 '));
    expect(selected[0]).toContain('signal-first 0.2.15 → 0.2.14');
    expect(selected[1]).toContain('ready 0.2.15 → 0.2.14');
    expect(lines.some((line) => line.includes('missing'))).toBe(false);
    expect(checklistHistory('ready').filter((row) => row.field === 'move')).toHaveLength(0);
    expect(readFileSync(targetFile).equals(targetBefore)).toBe(true);
    await cmd.parseAsync(['release', 'pull-forward', '--dry-run', '--json', '--traffic', traffic, '--checkout', checkout], { from: 'user' });
    const json = JSON.parse(jsonLines.at(-1)!);
    expect(json.decisions.map((row: { id: string }) => row.id)).toEqual(['signal-first', 'ready']);
    expect(json.excluded).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'held', reason: expect.stringContaining('hold') }),
      expect.objectContaining({ id: 'no-path', reason: expect.stringContaining('경로') }),
      expect.objectContaining({ id: 'dependent', reason: expect.stringContaining('선행') }),
    ]));
    expect(checklistHistory('ready').filter((row) => row.field === 'move')).toHaveLength(0);
    const linkedCheckout = join(dir, 'linked-checkout');
    mkdirSync(join(linkedCheckout, 'src', 'release-loop'), { recursive: true });
    expect(spawnSync('git', ['init', linkedCheckout], { encoding: 'utf8' }).status).toBe(0);
    symlinkSync(targetFile, join(linkedCheckout, 'src', 'release-loop', 'placement.ts'));
    lines.length = 0;
    await cmd.parseAsync(['release', 'pull-forward', '--dry-run', '--traffic', traffic, '--checkout', linkedCheckout], { from: 'user' });
    expect(lines.some((line) => line.startsWith('· 드라이런 '))).toBe(false);
    await expect(cmd.parseAsync(['release', 'pull-forward', '--dry-run', '--traffic', traffic, '--checkout', dir], { from: 'user' }))
      .rejects.toThrow('Git 체크아웃 루트');
    await expect(cmd.parseAsync(['release', 'pull-forward', '--traffic', traffic, '--checkout', checkout], { from: 'user' }))
      .rejects.toThrow('--dry-run');
    await expect(cmd.parseAsync(['release', 'pull-forward', '--dry-run', '--traffic', join(dir, 'missing.json'), '--checkout', checkout], { from: 'user' }))
      .rejects.toThrow('traffic.json');
  } finally {
    jsonOutput.mockRestore();
    output.mockRestore();
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
}, 60_000);

test('CELL-DOOR-NO-KIND-MEANS-CODE: a kind-less new cell without a contract is refused before any displaced cell moves (terra r1)', () => {
  setup();
  addItem('0.2.15', { ...cell('flex') });
  addItem('0.2.15', { ...cell('base') });
  addItem('0.2.16', { ...cell('dependent'), owner: 'MK', predecessors: ['base'] });
  // the same P1 that displaces «flex» above — but a code cell (no dispatchKind) with no goal-contract@1
  expect(() => placeCellAt({ ...cell('urgent', 'P1'), deadlineVersion: '0.2.15' }, { ...deps(), merged24h: 3 })).toThrow('core-edge-proof');
  expect(listChecklist('0.2.15').items.map((item) => item.id).sort()).toEqual(['base', 'flex']);
  expect(listChecklist('0.2.16').items.map((item) => item.id)).toEqual(['dependent']);
  expect(checklistHistory('flex').filter((row) => row.field === 'move')).toHaveLength(0);
}, 60_000);

test('placement drafts a code contract from its own completion criterion and target before the cell door', () => {
  setup();
  const result = placeCellAt({ ...cell('FLOW-DRAFT'), title: 'Improve src/flow/cards.ts', doneCriterion: 'The flow keeps the completion criterion' }, deps());
  const stored = listChecklist(result.version).items.find(item => item.id === 'FLOW-DRAFT');
  expect(stored?.doneCriterion).toBe('The flow keeps the completion criterion');
  expect(stored?.contract?.core[0]?.claim).toBe('The flow keeps the completion criterion');
  expect(stored?.contract?.core[0]?.security4).toBe('unknown');
  expect(stored?.contract?.core[0]?.proof.status).toBe('new');
});

test('PLACEHOLDER-PROOF-CELL-CREATORS — a placed cell with a contract stores the contract proof, not deps.doneProof', async () => {
  setup();
  const contract = simCellContract('PLACED-BOTH');
  placeCell({ ...cell('PLACED-BOTH', 'P2'), dispatchKind: 'code', contract }, { ...deps(), doneProof: { universe: 'ops-synthetic', command: 'eln work who PLACED-BOTH' } });
  const stored = ['0.2.14', '0.2.15', '0.2.16', '0.2.17'].flatMap(v => listChecklist(v).items).find(x => x.id === 'PLACED-BOTH');
  expect(stored?.doneProof?.command).toBe("eln sim run 'fleet/PLACED-BOTH'");
  expect(stored?.doneProof?.command).not.toBe('eln work who PLACED-BOTH');
});
