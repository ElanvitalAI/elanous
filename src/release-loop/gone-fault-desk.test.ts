import { expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { fileDeskStore, type Job } from '../kit/gate-desk/index.js';
import { loadJobKinds, offloadOutPaths } from '../kit/gate-desk/live.js';
import { addItem, listChecklist, setItem, writeCellAnswers } from './checklist.js';
import * as boardStore from './feature-store.js';
import { deskReading, tickGoneDesk } from './gone-fault-desk.js';
import { FAULT_CELL, closeGoneFaults, recordedTest } from './fault-gone.js';
import type { GoalContract } from '../kit/goal-contract/index.js';

/** Commits an hour ahead: a green counts only on a main that is newer than the cell it ends. */
const gitOf = (repo: string) => (...args: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args],
  { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: new Date(Date.now() + 3_600_000).toISOString() } }).trim();

test('desk round queues remote readings, collects, closes, also while a landing check waits', () => {
  const root = mkdtempSync(join(tmpdir(), 'gone-desk-')); setElanousConfigDir(root);
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = gitOf(repo);
    git('init', '-q', '-b', 'main');
    const files = ['a.test.ts', 'b.test.ts', 'c.test.ts'];
    files.forEach(f => writeFileSync(join(repo, f), "test('case', () => {});\n"));
    git('add', '.'); git('commit', '-qm', 'tests'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    const version = '9.9.9', ids = files.map((_, i) => `FU-MAIN-0000000${i}`);
    const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'test passes', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/GONE-FAULTS-CLOSE-BY-THEMSELVES', status: 'exists' } }], edges: [], universe: [{ id: 'U1', event: 'failure', universe: 'test', proof: { kind: 'sim', ref: 'supervisors/GONE-FAULTS-CLOSE-BY-THEMSELVES', status: 'exists' } }], fault_without_edge: 'no edge' };
    files.forEach((f, i) => addItem(version, { id: ids[i]!, title: `Failure ${i}`, body: `${f} > case`, doneCriterion: 'it passes', contract }));
    const store = fileDeskStore(join(root, 'gate-desk'));
    const p = { version, repo, main, now: new Date('2026-12-28T00:00:00Z'), policy: { filesPerRound: 3, retryHours: 24, runsPerDay: 7, writeSeconds: 200 }, stateRoot: root, store, kinds: loadJobKinds() };
    const land = { schema: 1, key: 'land-wait', kind: 'land-run', by: 'train', params: {}, status: 'queued', attempt: 1, submittedAt: p.now.toISOString(), queuedAt: p.now.toISOString(), updatedAt: p.now.toISOString() } as Job;
    store.write(land);
    expect(tickGoneDesk(p)).toMatchObject({ waiting: 3, submitted: 3, completed: 0, runsToday: 3 });
    const finish = (job: Job, host: string, fail: boolean) => {
      const file = job.params.file!; const path = offloadOutPaths(root, job.key).stdout; mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `<testsuites tests="1" failures="${+fail}"><testsuite name="${file}" file="${file}" tests="1" failures="${+fail}"><testcase name="case" file="${file}">${fail ? '<failure message="failed"/>' : ''}</testcase></testsuite></testsuites>`);
      store.write({ ...job, status: 'done', host, result: { rc: fail ? 1 : 0 } });
    };
    const mine = () => store.open().filter(j => j.by === 'gone-faults');
    mine().forEach(j => finish(j, 'server-a', false));
    expect(tickGoneDesk(p).submitted).toBe(3);
    for (const j of mine()) { expect(j.params.avoid_hosts).toBe('server-a'); finish(j, 'server-b', j.params.file === files[1]); }
    const board = spyOn(boardStore, 'mutate').mockImplementation(() => { throw new Error('database is locked'); });
    try { expect(tickGoneDesk(p)).toMatchObject({ waiting: 3, submitted: 0, completed: 0, left: 3 }); expect(board).toHaveBeenCalledTimes(1); } finally { board.mockRestore(); }
    expect(listChecklist(version).items.map(c => c.evidence ?? '')).toEqual(['', '', '']);
    expect(tickGoneDesk(p)).toMatchObject({ waiting: 1, submitted: 0, completed: 2, runsToday: 6 });
    const cells = listChecklist(version).items;
    expect(cells.find(c => c.id === ids[0])?.status).toBe('done');
    expect(cells.find(c => c.id === ids[1])?.evidence).toContain('did not pass');
    expect(tickGoneDesk(p).submitted).toBe(0);
    const later = new Date(p.now.getTime() + 24 * 3_600_000);
    expect(tickGoneDesk({ ...p, now: later, policy: { ...p.policy, runsPerDay: 0 } })).toMatchObject({ submitted: 0, why: 'the 0 runs of a day are used' });
    expect(tickGoneDesk({ ...p, now: new Date(p.now.getTime() + 24 * 3_600_000) }).submitted).toBe(1);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('the answers of a round go in with one write, and a cell somebody changed meanwhile takes only itself out', () => {
  const root = mkdtempSync(join(tmpdir(), 'gone-answers-')); setElanousConfigDir(root);
  try {
    const version = '9.9.9', ids = [0, 1, 2].map(i => `FU-MAIN-0000000${i}`);
    ids.forEach((id, i) => addItem(version, { id, title: `Failure ${i}`, body: `a.test.ts > case ${i}`, doneCriterion: 'it passes' }));
    const read = () => listChecklist(version).items, cell = (id: string) => read().find(c => c.id === id)!;
    const answers = (line: string) => read().map(item => ({ item, evidence: [item.evidence, line].filter(Boolean).join('\n') }));
    expect(writeCellAnswers(version, answers('read once'), 'gone-faults', false).size).toBe(0);
    expect(ids.map(id => [cell(id).status, cell(id).evidence])).toEqual(ids.map(() => ['yellow', 'read once']));
    const old = answers('gone');
    setItem(version, ids[1]!, { evidence: 'a hand wrote here' }, 'HAND-01');
    expect([...writeCellAnswers(version, old, 'RECOVERY', true).keys()]).toEqual([ids[1]!]);
    expect(ids.map(id => cell(id).status)).toEqual(['done', 'yellow', 'done']);
    expect([cell(ids[0]!).evidence, cell(ids[1]!).evidence]).toEqual(['read once\ngone', 'a hand wrote here']);
    expect(writeCellAnswers(version, [], 'RECOVERY', true).size).toBe(0);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a piece that a repair left ends like its cell when the named test passes on two servers, and one that names no test stays', () => {
  const root = mkdtempSync(join(tmpdir(), 'gone-rest-')); setElanousConfigDir(root);
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = gitOf(repo);
    git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a.test.ts'), "test('works (twice)', () => {});\n"); git('add', '.'); git('commit', '-qm', 'tests');
    const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    const version = '9.9.9', cell = (n: number) => `FU-MAIN-0000000${n}-REST-REMAINING`, promise = 'C1: This recorded failure does not come back: ';
    const add = (id: string, doneCriterion: string) => addItem(version, { id, title: 'REMAINING: remaining piece', body: 'Missing failure evidence', doneCriterion });
    add(cell(0), `${promise}a.test.ts > works (twice) (not-measured: duplicate answers)`);
    add(cell(1), `${promise}a.test.ts > fails (not-done: no PR)`);
    add(cell(2), 'C1: Reproduce first. (not-measured: gone)');
    add('OTHER-REST-REMAINING', `${promise}a.test.ts > works (twice)`);
    const items = listChecklist(version).items;
    expect(items.map(i => FAULT_CELL.test(i.id) ? recordedTest(i) : null)).toEqual(['a.test.ts > works (twice)', 'a.test.ts > fails', null, null]);
    // the marks and the remark a worker put around the name are not part of it; a name without its folder stays as it was written
    expect(['src/a.test.ts` > `works (twice)` — red on main too', 'src/a.test.ts` > a > works', 'src/a.test.ts > works` — not mine', 'src/a.test.ts > `els` works — twice', 'a.test.ts` > works'].map(body => recordedTest({ body })))
      .toEqual(['src/a.test.ts > works (twice)', 'src/a.test.ts > a > works', 'src/a.test.ts > works', 'src/a.test.ts > `els` works — twice', null]);
    const readings = ['a', 'b'].map(host => ({ file: 'a.test.ts', main, host, cases: { 'a.test.ts > works (twice)': 'pass' as const, 'a.test.ts > fails': 'fail' as const } }));
    closeGoneFaults(version, readings, { repo, dryRun: false, now: () => new Date('2026-12-30T00:00:00Z'), repairOf: () => undefined });
    expect(listChecklist(version).items.map(i => i.status)).toEqual(['done', 'yellow', 'yellow', 'yellow']);

    // A sensitive word keeps a cell open until a person says what it means there; the note counts only for the cells that were read.
    const word = ['a.test.ts > snapshot token diet', 'a.test.ts > login token'], ids = ['FU-MAIN-0000000A', 'FU-MAIN-0000000B'];
    writeFileSync(join(repo, 'a.test.ts'), "test('snapshot token diet', () => {});\ntest('login token', () => {});\n"); git('commit', '-qam', 'words');
    const now = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', now);
    ids.forEach((id, i) => addItem(version, { id, title: 'A red test', body: word[i]!, doneCriterion: 'it passes' }));
    const passes = ['a', 'b'].map(host => ({ file: 'a.test.ts', main: now, host, cases: Object.fromEntries(word.map(w => [w, 'pass' as const])) }));
    const end = (more: { read?: string[]; readNote?: { seat: string; text: string } }) => {
      closeGoneFaults(version, passes, { repo, dryRun: false, now: () => new Date('2026-12-30T00:00:00Z'), repairOf: () => undefined, ...more });
      return ids.map(id => listChecklist(version).items.find(i => i.id === id)!);
    };
    expect(end({ read: [ids[0]!] }).map(c => c.status)).toEqual(['yellow', 'yellow']);
    const text = 'text length, not a secret';
    for (const seat of ['TC', 'JUD', 'OP2', '', 'gone-faults']) expect(end({ read: [ids[0]!], readNote: { seat, text } }).map(c => c.status)).toEqual(['yellow', 'yellow']);
    const [read, unread] = end({ read: [ids[0]!], readNote: { seat: 'DIRECTOR', text } });
    expect([read!.status, unread!.status]).toEqual(['done', 'yellow']);
    expect(read!.evidence).toContain('the word was read by DIRECTOR: text length, not a secret');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('3 changed cells of 40 cost no write of their own, a busy board is asked once, and no write starts after the time', () => {
  const root = mkdtempSync(join(tmpdir(), 'gone-one-write-')); setElanousConfigDir(root);
  const writes = spyOn(boardStore, 'mutate');
  try {
    const version = '9.9.9', n = 40, ids = Array.from({ length: n }, (_, i) => `FU-MAIN-000000${String(i).padStart(2, '0')}`);
    ids.forEach((id, i) => addItem(version, { id, title: `Failure ${i}`, body: `a.test.ts > case ${i}`, doneCriterion: 'it passes' }));
    const read = () => listChecklist(version).items, statuses = () => read().map(c => c.status);
    const old = read().map(item => ({ item, evidence: 'gone' })), changed = [ids[3]!, ids[17]!, ids[39]!];
    changed.forEach(id => setItem(version, id, { evidence: 'a hand wrote here' }, 'HAND-01'));

    writes.mockClear(); writes.mockImplementation(() => { throw new Error('database is locked'); });
    const busy = writeCellAnswers(version, [...old, ...old.map(a => ({ ...a, item: { ...a.item, id: `${a.item.id}F` } }))], 'RECOVERY', true);
    expect(writes).toHaveBeenCalledTimes(1);   // 80 answers are two writes, and the second is not tried either
    expect([busy.size, [...busy.values()].every(r => r.unwritten && r.why.includes('database is locked'))]).toEqual([2 * n, true]);
    writes.mockRestore();
    expect(statuses().every(s => s === 'yellow')).toBe(true);

    const counted = spyOn(boardStore, 'mutate');
    try {
      const late = writeCellAnswers(version, old, 'RECOVERY', true, () => false);
      expect([counted.mock.calls.length, late.size, late.get(ids[0]!)?.unwritten]).toEqual([0, n, true]);
      const refused = writeCellAnswers(version, old, 'RECOVERY', true);
      expect(counted).toHaveBeenCalledTimes(1);
      expect([...refused.keys()]).toEqual(changed);
      expect([...refused.values()].some(r => r.unwritten)).toBe(false);
    } finally { counted.mockRestore(); }
    expect(read().filter(c => c.status === 'done').length).toBe(n - 3);
    expect(read().filter(c => changed.includes(c.id)).map(c => [c.status, c.evidence])).toEqual(changed.map(() => ['yellow', 'a hand wrote here']));
  } finally { writes.mockRestore(); resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a newer incomplete desk round cannot reuse the preceding pair', () => {
  const root = mkdtempSync(join(tmpdir(), 'gone-newest-')); setElanousConfigDir(root);
  try {
    const repo = join(root, 'repo'); mkdirSync(repo); const git = gitOf(repo);
    git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a.test.ts'), "test('case', () => {});\n"); git('add', '.'); git('commit', '-qm', 'tests');
    const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    const version = '9.9.9', id = 'FU-MAIN-123456789ABCDEF0-1';
    addItem(version, { id, title: 'red', body: 'a.test.ts > case', doneCriterion: 'passes' });
    const store = fileDeskStore(join(root, 'gate-desk')), now = new Date();
    const p = { version, repo, main, now, stateRoot: root, store, kinds: loadJobKinds(), policy: { filesPerRound: 1, retryHours: 24, runsPerDay: 10, writeSeconds: 30 } };
    expect(tickGoneDesk(p).submitted).toBe(1);
    const first = store.open()[0]!;
    const finish = (j: Job, host: string) => { const path = offloadOutPaths(root, j.key).stdout; mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '<testsuites tests="1" failures="1"><testsuite file="a.test.ts" tests="1" failures="1"><testcase name="case" file="a.test.ts"><failure message="failed"/></testcase></testsuite></testsuites>');
      store.write({ ...j, status: 'done', host, result: { rc: 1 } }); };
    finish(first, 'server-a'); expect(tickGoneDesk(p).submitted).toBe(1);
    const second = store.open()[0]!; finish(second, 'server-b');
    store.write({ ...second, key: 'newer-orphan', submittedAt: new Date(+now + 1000).toISOString(), params: { ...second.params, gone_round: 'newer-round' } });
    tickGoneDesk({ ...p, now: new Date(+now + 2000) });
    expect(listChecklist(version).items[0]!.evidence).not.toContain('the test did not pass on server-a');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('a main failure record with an occurrence suffix is a red-test cell', () => {
  expect(FAULT_CELL.test('FU-MAIN-12345678ABCDEF12-42')).toBeTrue();
  expect(FAULT_CELL.test('FU-MAIN-12345678ABCDEF12-42-REST-REMAINING')).toBeTrue();
  expect(FAULT_CELL.test('FU-MAIN-12345678ABCDEF12-OTHER')).toBeFalse();
});

test('the daily receipt keeps the first diagnostic line only for its named failing test', () => {
  const root = mkdtempSync(join(tmpdir(), 'gone-diagnostic-'));
  try {
    const job = { key: 'reading', status: 'done', host: 'server-a', params: { file: 'a.test.ts', snapshot: 'a'.repeat(40) }, result: { rc: 1 } } as unknown as Job;
    const path = offloadOutPaths(root, job.key).stdout; mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '<testsuites tests="1" failures="1"><testsuite file="a.test.ts" tests="1" failures="1"><testcase name="case" file="a.test.ts"><failure message="expected true">stack line</failure></testcase></testsuite></testsuites>');
    const reading = deskReading(job, root, ['a.test.ts > case', 'a.test.ts > missing']);
    expect(reading?.failureLines).toEqual({ 'a.test.ts > case': 'expected true' });
    expect(reading?.matchedTests).toEqual({ 'a.test.ts > case': 'a.test.ts > case' });
    expect(reading?.cases['a.test.ts > missing']).toBeNull();
    expect(deskReading({ ...job, result: { rc: 0 } }, root, ['a.test.ts > case'])).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
