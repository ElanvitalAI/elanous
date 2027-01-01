import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures } from '../../kit/failure-inbox/index.js';
import { readLedger } from '../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../kit/pipeline-check/index.js';
import { knownTestTick } from './known-test-repair.js';
import { inbox, reportMission, reportTests } from './known-tests.js';

const TEST = 'src/sample.test.ts > returns the sum', NO_GIT = (() => ({ status: 1, stdout: '', stderr: '' })) as never;
async function world(run: (w: { red: (min: number, host?: string) => Promise<number>; goals: () => { id: string; status: string }[]; dir: string; root: string }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'second-red-')), dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root), start = Date.parse('2026-12-29T09:00:00Z');
  mkdirSync(dir, { recursive: true });
  const goals = () => Object.values(readLedger({ dir }).goals).map(g => ({ id: g.id, status: g.status }));
  try {
    await run({ root, dir, goals, red: async (min, host) => {
      const at = new Date(start + min * 60_000); // not-policy: minutes of a made-up clock
      reportTests(root, 'pregate:one', at, [TEST], undefined, undefined, host);
      await knownTestTick(root, at, undefined, NO_GIT);
      return failures(root).length;
    } });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('a red on one server asks for no repair, also when it comes again there; the red of a second server does', () => world(async w => {
  expect([await w.red(0, 'server-a'), await w.red(1, 'server-a'), await w.red(2, '')]).toEqual([0, 0, 0]);
  expect(w.goals()).toEqual([]);
  expect(await w.red(3, 'server-b')).toBe(1);
  expect(w.goals().map(g => g.status)).toEqual(['verified']);
}));

test('a server that is not known proves nothing: two known ones are needed', () => world(async w => {
  expect([await w.red(0, ''), await w.red(1, 'server-a'), await w.red(2, 'server-b')]).toEqual([0, 0, 1]);
}));

test('who measured main itself needs no second server', () => world(async w => {
  expect(await w.red(0)).toBe(1);
}));

test('a repair that ended green is over; a later red on two servers is written down as reported again', () => world(async w => {
  await w.red(0);
  const file = join(w.dir, 'ledger.json'), ledger = JSON.parse(readFileSync(file, 'utf8')), goal = Object.values(ledger.goals)[0] as Record<string, unknown>;
  Object.assign(goal, { status: 'done', greenReceipt: 'test green', greenAt: '2026-12-29T09:10:00.000Z' });
  writeFileSync(file, JSON.stringify(ledger));
  await w.red(5, 'server-a');   // older than the green: says nothing about it
  expect(w.goals().map(g => g.status)).toEqual(['done']);
  const green = Date.parse('2026-12-29T09:10:00Z'), last = () => Math.max(...failures(w.root).flatMap(r => [r.submitted, r.lastSeen ?? 0]));
  await w.red(20, 'server-a');
  expect(last()).toBeLessThan(green);
  // The record now says it was reported after the green. The conductor's next read after an install brings the goal back (green-repair-rests.test.ts).
  await w.red(21, 'server-b');
  expect(last()).toBeGreaterThan(green);
  const known = () => JSON.parse(readFileSync(join(w.root, 'land-graph', 'known-tests.json'), 'utf8')).rows.map((r: { closed?: string }) => r.closed);
  await knownTestTick(w.root, new Date('2026-12-29T09:30:00Z'), undefined, NO_GIT);
  expect(known()).toEqual([undefined]);   // still a known failure: that green was before it
}));

test('a red after the green that comes before the next look is a new red: it waits for its second server and is not lost', () => world(async w => {
  await w.red(0);
  const file = join(w.dir, 'ledger.json'), ledger = JSON.parse(readFileSync(file, 'utf8')), goal = Object.values(ledger.goals)[0] as Record<string, unknown>;
  Object.assign(goal, { status: 'done', greenReceipt: 'test green', greenAt: '2026-12-29T09:10:00.000Z' });
  writeFileSync(file, JSON.stringify(ledger));
  const rows = () => JSON.parse(readFileSync(join(w.root, 'land-graph', 'known-tests.json'), 'utf8')).rows.map((r: { firstSeen: string; closed?: string; waits?: string }) => [r.firstSeen.slice(11, 16), r.closed, r.waits]);
  await w.red(20, 'server-a');   // the first look after the green finds the new red already there
  expect(rows()).toEqual([['09:20', undefined, 'server-a']]);
  await w.red(21, 'server-b');
  expect(rows()).toEqual([['09:20', undefined, undefined]]);
  expect(Math.max(...failures(w.root).map(r => r.lastSeen ?? 0))).toBeGreaterThan(Date.parse('2026-12-29T09:10:00Z'));
}));

test('a green without a readable time is not known: it closes nothing', () => world(async w => {
  await w.red(0);
  const file = join(w.dir, 'ledger.json'), ledger = JSON.parse(readFileSync(file, 'utf8')), goal = Object.values(ledger.goals)[0] as Record<string, unknown>;
  Object.assign(goal, { status: 'done', greenReceipt: 'test green', greenAt: 'some time today' });
  writeFileSync(file, JSON.stringify(ledger));
  await w.red(5, 'server-a');
  expect(JSON.parse(readFileSync(join(w.root, 'land-graph', 'known-tests.json'), 'utf8')).rows.map((r: { closed?: string }) => r.closed)).toEqual([undefined]);
  expect(failures(w.root).map(r => r.closed)).toEqual([undefined]);
}));

test('the short name and the full name of a server are one server', () => world(async w => {
  expect([await w.red(0, 'server-a'), await w.red(1, 'Server-A.example.internal'), await w.red(2, 'server-b.example.internal')]).toEqual([0, 0, 1]);
}));

test('a red in a file that main never had asks for no repair; one that main has, once had, or cannot say does', async () => {
  const root = mkdtempSync(join(tmpdir(), 'never-main-')), at = new Date('2026-12-29T09:00:00Z'), HEAD = 'a'.repeat(40);
  mkdirSync(loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root), { recursive: true });
  const has = 'src/here.test.ts', once = 'src/once.test.ts', broken = 'src/broken.test.ts';
  const git = ((args: readonly string[]) => {
    const file = args.at(-1)!;
    if (args[0] === 'ls-tree') return { status: 0, stdout: has + '\n', stderr: '' };
    if (args.includes('--is-shallow-repository')) return { status: 0, stdout: 'false\n', stderr: '' };
    if (args[0] === 'log' && file === broken) return { status: 128, stdout: '', stderr: 'broken' };
    if (args[0] === 'log' && args.includes('-1')) return { status: 0, stdout: file === once ? HEAD + '\n' : '', stderr: '' };
    return { status: 1, stdout: '', stderr: '' };
  }) as never;
  try {
    reportTests(root, 'mission:one', at, [has, once, broken, 'src/branch-only.test.ts', '/scratch/x.test.ts'].map(f => `${f} > a case`));
    await knownTestTick(root, at, undefined, git);
    expect(failures(root).map(r => r.ref!.split(' > ')[0]).sort()).toEqual([broken, has, once]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the marks around the file and around the case are no part of the name', () => {
  const root = mkdtempSync(join(tmpdir(), 'marks-'));
  try {
    reportMission(root, 'one', new Date('2026-12-29T09:00:00Z'), 'MAIN_FAIL: `src/a.test.ts` > `does it`\nMAIN_FAIL: `src/a.test.ts > keeps `x` in its name`');
    const file = join(inbox(root), readdirSync(inbox(root))[0]!);
    expect(JSON.parse(readFileSync(file, 'utf8')).tests).toEqual(['src/a.test.ts > does it', 'src/a.test.ts > keeps `x` in its name']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('MAIN-REPAIR-HAS-ITS-OUTPUT: the record of a repair says where the test was red, what it printed, when it was green and which landing is suspected', () => world(async w => {
  const main = 'a'.repeat(40), at = new Date('2026-12-29T09:00:00Z');
  mkdirSync(join(w.root, 'land-graph'), { recursive: true });
  writeFileSync(join(w.root, 'land-graph', 'landed-red.json'), JSON.stringify({ cases: { 7: { pr: 7, tests: { [TEST]: { hosts: ['server-a'] } } }, 8: { pr: 8, tests: { [TEST]: { hosts: [] } } } } }));
  reportTests(w.root, 'pregate:one', at, [TEST + ' [3.20ms]'], undefined, undefined, 'server-a', main, { [TEST]: 'error: expected 3, received 4', 'src/other.test.ts > x': 'not asked' });
  reportTests(w.root, 'pregate:two', new Date(+at + 60_000), [TEST], undefined, undefined, 'server-b');   // a later report without output takes nothing away
  await knownTestTick(w.root, new Date(+at + 120_000), undefined, NO_GIT);
  expect(failures(w.root).map(f => f.evidence)).toEqual([`Red on server-a on main ${main}.\nRed after this landing and green right before it: #7.\nIt printed:\nerror: expected 3, received 4`]);
}));

test('a report without output, server or commit adds no words of ours', () => world(async w => {
  await w.red(0);
  expect(failures(w.root).map(f => f.evidence)).toEqual([undefined]);
}));

test('GREEN-AGAIN-IS-UNSTEADY: the third time a test is red and then green without a repair makes one cell with the three outputs, and its next red no repair', () => world(async w => {
  const file = join(w.dir, 'ledger.json'), day = 24 * 60, minute = (n: number) => new Date(Date.parse('2026-12-29T09:00:00Z') + n * 60_000); // not-policy: a made-up clock
  const round = async (n: number) => {
    for (const host of ['server-a', 'server-b']) reportTests(w.root, 'pregate:one', minute(n), [TEST], undefined, undefined, host, String(n % 10).repeat(40), { [TEST]: `error: round ${n / day}` });
    await knownTestTick(w.root, minute(n), undefined, NO_GIT);
    const row = JSON.parse(readFileSync(join(w.root, 'land-graph', 'known-tests.json'), 'utf8')).rows[0], ledger = JSON.parse(readFileSync(file, 'utf8'));
    if (row.unsteady) return;
    Object.assign(ledger.goals[row.goalId], { status: 'done', greenReceipt: `test green ${'b'.repeat(40)} 2 pass 0 fail`, greenAt: minute(n + 5).toISOString() });
    writeFileSync(file, JSON.stringify(ledger));
    await knownTestTick(w.root, minute(n + 6), undefined, NO_GIT);
  };
  const cells = () => failures(w.root).filter(f => f.by === 'unsteady');
  await round(0); await round(day);
  expect(cells()).toEqual([]);
  await round(2 * day);
  expect(cells().map(c => c.line)).toEqual([`${TEST} is unsteady on main: red and then green without a repair, 3 times in 7 days`]);
  expect([...(cells()[0]!.evidence!.match(/It printed:\nerror: round \d/gu) ?? [])]).toEqual([0, 1, 2].map(n => `It printed:\nerror: round ${n}`));
  const goals = w.goals().length;
  await round(3 * day);
  expect([cells().length, w.goals().length]).toEqual([1, goals]);
}));
