import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDeskStore } from '../../kit/gate-desk/live.js';
import type { Job } from '../../kit/gate-desk/index.js';
import { setOpsValue } from '../../kit/ops-values/door.js';
import { OpsValueStore } from '../../kit/ops-values/store.js';
import { landedRedPass, systemLanded, reachReader } from './landed-red-live.js';
import { systemTakes, trainPolicyReader } from './live.js';

const root = () => mkdtempSync(join(tmpdir(), 'landed-red-live-'));
const put = (dir: string, file: string, text: string) => { mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), text); };

test('landings: the rows of the train and of the single lane, newest first; no torn line, no drill, nothing older', () => {
  const dir = root(), file = join(dir, 'train.jsonl'), sha = (c: string) => c.repeat(40), row = (o: object) => JSON.stringify(o) + '\n';
  expect(systemLanded(file, 1e6, 0)).toEqual([]);
  writeFileSync(file, row({ at: '2026-12-23T01:00:00Z', event: 'train.landed', pr: 1, head: 'h', mergeSha: sha('a') }) + row({ at: '2026-12-23T03:00:00Z', event: 'individual.landed', pr: 2, head: 'h', mergeSha: sha('b') })
    + row({ at: '2026-12-23T03:00:00Z', event: 'train.landed', pr: 3, head: 'h', mergeSha: sha('c'), synthetic: true }) + row({ at: '2026-12-23T03:00:00Z', event: 'train.landed-by-other', pr: 4, mergeSha: sha('d') })
    + row({ at: '2026-12-20T03:00:00Z', event: 'train.landed', pr: 5, head: 'h', mergeSha: sha('e') }) + '{"at":"2026-12-23T04:00:00Z","event":"train.land');
  expect(systemLanded(file, 1e6, Date.parse('2026-12-22T00:00:00Z')).map(l => l.pr)).toEqual([2, 1]);
});

test('a test reaches a file through its imports; a document reaches nothing; what cannot be followed counts as reached', () => {
  const dir = root();
  put(dir, 'src/a/x.test.ts', "import { y } from './y.js';"); put(dir, 'src/a/y.ts', "export * from '../b/z.js';"); put(dir, 'src/b/z.ts', ''); put(dir, 'src/c/other.ts', '');
  const reaches = reachReader(dir);
  expect(reaches('src/a/x.test.ts > one', ['src/b/z.ts'])).toBe(true);
  expect(reaches('src/a/x.test.ts > one', ['src/c/other.ts'])).toBe(false);
  expect(reaches('src/a/x.test.ts > one', ['docs/a.md'])).toBe(false);
  expect(reaches('src/a/x.test.ts > one', ['graphs/policies/a.yaml'])).toBe(true);
  expect(reaches('src/gone.test.ts > one', ['src/c/other.ts'])).toBe(true);
  // 599 red tests and 5 landings each walked the tree anew, and nothing landed meanwhile: a file is read once, whoever asks
  put(dir, 'src/a/w.test.ts', "import './y.js'; import './not-here.js';"); rmSync(join(dir, 'src/a/y.ts'));
  expect(reaches('src/a/w.test.ts > one', ['src/b/z.ts'])).toBe(true);
  expect(reaches('src/a/w.test.ts > one', ['src/a/not-here.ts'])).toBe(true);
  expect(reaches('src/a/w.test.ts > one', ['src/c/other.ts'])).toBe(false);
});

test('a pass asks the desk about the landing before the red, then a second server, and writes the proof', async () => {
  const dir = root(), repo = join(dir, 'repo'), git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  mkdirSync(repo); git('init', '-q', '-b', 'main'); put(repo, 'src/a/x.test.ts', "import './y.js';"); put(repo, 'src/a/y.ts', '1'); git('add', '-A'); git('commit', '-qm', 'one');
  const parent = git('rev-parse', 'HEAD'); put(repo, 'src/a/y.ts', '2'); git('commit', '-qam', 'two (#7)'); const merged = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', merged);
  const now = Date.now(), red = 'src/a/x.test.ts > one', iso = (min: number) => new Date(now + min * 60_000).toISOString();
  put(dir, 'land-graph/train.jsonl', JSON.stringify({ at: iso(-60), event: 'individual.landed', pr: 7, head: 'h', mergeSha: merged }) + '\n');
  put(dir, 'land-graph/known-tests.json', JSON.stringify({ rows: [{ testId: red, firstSeen: iso(-30), reporter: 'pregate', goalId: 'FU-MAIN-1', dispatched: iso(-29) }, { testId: 'src/a/x.test.ts > old', firstSeen: iso(-90), reporter: 'pregate', goalId: 'FU-MAIN-0' }] }));
  const paths = { stateRoot: dir, repo, ledgerFile: join(dir, 'land-graph/train.jsonl') }, store = liveDeskStore(dir), jobs = () => store.list('cheap-check-');
  const answer = (host: string) => { const j = jobs()[0]!, receiptPath = join(dir, `receipt-${j.attempt}.json`);
    writeFileSync(receiptPath, JSON.stringify({ key: j.key, attempt: j.attempt, head: j.params.head, main: j.params.main, rc: 1, verdict: 'RED', failures: [red] }));
    store.write({ ...j, status: 'done', host, endedAt: iso(0), result: { rc: 1, outTail: red, receiptPath } } as unknown as Job); };
  await landedRedPass(paths, now);
  expect(jobs().map(j => [j.params.pr, j.params.head, j.params.main, j.params.only])).toEqual([['7', merged, parent, 'landed src/a/x.test.ts']]);
  await landedRedPass(paths, now + 61_000); expect(jobs()[0]!.status).toBe('queued');
  answer('server-1'); await landedRedPass(paths, now + 122_000);
  await landedRedPass(paths, now + 183_000); expect([jobs()[0]!.status, jobs()[0]!.params.avoid_hosts]).toEqual(['queued', 'server-1']);
  answer('server-2'); await landedRedPass(paths, now + 244_000);
  const c = JSON.parse(readFileSync(join(dir, 'land-graph/landed-red.json'), 'utf8')).cases['7'];
  expect([Object.keys(c.tests), c.tests[red].proven, c.repairId, typeof c.repairAt]).toEqual([[red], true, 'FU-MAIN-1', 'number']);
});

test('three reverts stop system_share_pct, and clearing the 72h window restores it so unrelated PRs may land again', async () => {
  const dir = root(), repo = join(dir, 'repo');
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  mkdirSync(repo); git('init', '-q', '-b', 'main');
  put(repo, 'docs/a.md', 'one\n'); git('add', '-A'); git('commit', '-qm', 'base');
  const merges: string[] = [];
  for (let i = 0; i < 3; i++) {
    put(repo, `docs/a-${i}.md`, `v${i}\n`); git('add', '-A'); git('commit', '-qm', `land #${900 + i}`);
    merges.push(git('rev-parse', 'HEAD'));
  }
  git('update-ref', 'refs/remotes/origin/main', merges[2]!);
  put(repo, 'docs/unrelated.md', 'ok\n'); git('add', '-A'); git('commit', '-qm', 'unrelated doc PR');
  const docHead = git('rev-parse', 'HEAD');

  const now = Date.UTC(2026, 11, 23, 12, 0, 0);
  const paths = { stateRoot: dir, repo, ledgerFile: join(dir, 'land-graph/train.jsonl') };
  // Every PR is measured before it lands already (READS-AFTER-LANDING 0): the next step is the stop these tests are about.
  expect((await setOpsValue({ key: 'land-train.yaml#freshness.reads_after_landing', value: 0, by: 'OP', why: 'strict' }, { stateRoot: dir, now: new Date(now) })).ok).toBe(true);
  expect((await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 25, by: 'OP', why: 'open share' }, { stateRoot: dir, now: new Date(now) })).ok).toBe(true);
  expect((await setOpsValue({ key: 'land-train.yaml#system_lands.named', value: 'docs', by: 'OP', why: 'docs' }, { stateRoot: dir, now: new Date(now) })).ok).toBe(true);
  expect((await setOpsValue({ key: 'land-train.yaml#system_lands.left', value: 10, by: 'OP', why: 'left' }, { stateRoot: dir, now: new Date(now) })).ok).toBe(true);

  const readShare = trainPolicyReader(dir);
  expect(readShare().systemSharePct).toBe(25);
  expect(systemTakes(paths, 905, docHead)).toBe('');

  const rows = merges.map((mergeSha, i) => JSON.stringify({ at: new Date(now - (i + 1) * 60_000).toISOString(), event: 'train.landed', pr: 900 + i, head: mergeSha, mergeSha })).join('\n') + '\n';
  put(dir, 'land-graph/train.jsonl', rows);
  const cases = Object.fromEntries(merges.map((_, i) => [String(900 + i), { pr: 900 + i, at: now - (i + 1) * 60_000, tests: {}, reverted: true, closed: true }]));
  put(dir, 'land-graph/landed-red.json', JSON.stringify({ cases }));
  put(dir, 'land-graph/known-tests.json', JSON.stringify({ rows: [] }));

  const told: string[] = [];
  await landedRedPass(paths, now, { tell: line => told.push(line) });
  expect(readShare().systemSharePct).toBe(0);
  expect(systemTakes(paths, 905, docHead)).not.toBe('');

  await landedRedPass(paths, now + 73 * 3_600_000, { tell: line => told.push(line) });
  expect(readShare().systemSharePct).toBe(25);
  expect(systemTakes(paths, 905, docHead)).toBe('');
  expect(told.length).toBe(2);
});

test('clearing the 72h window does not overwrite an operator share change made while stopped', async () => {
  const dir = root(), repo = join(dir, 'repo');
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  mkdirSync(repo); git('init', '-q', '-b', 'main');
  put(repo, 'docs/a.md', 'one\n'); git('add', '-A'); git('commit', '-qm', 'base');
  const merges: string[] = [];
  for (let i = 0; i < 3; i++) {
    put(repo, `docs/a-${i}.md`, `v${i}\n`); git('add', '-A'); git('commit', '-qm', `land #${910 + i}`);
    merges.push(git('rev-parse', 'HEAD'));
  }
  const now = Date.UTC(2026, 11, 23, 14, 0, 0);
  const paths = { stateRoot: dir, repo, ledgerFile: join(dir, 'land-graph/train.jsonl') };
  // Every PR is measured before it lands already (READS-AFTER-LANDING 0): the next step is the stop these tests are about.
  expect((await setOpsValue({ key: 'land-train.yaml#freshness.reads_after_landing', value: 0, by: 'OP', why: 'strict' }, { stateRoot: dir, now: new Date(now) })).ok).toBe(true);
  expect((await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 25, by: 'OP', why: 'open' }, { stateRoot: dir, now: new Date(now) })).ok).toBe(true);
  put(dir, 'land-graph/train.jsonl', merges.map((mergeSha, i) => JSON.stringify({ at: new Date(now - (i + 1) * 60_000).toISOString(), event: 'train.landed', pr: 910 + i, head: mergeSha, mergeSha })).join('\n') + '\n');
  put(dir, 'land-graph/landed-red.json', JSON.stringify({ cases: Object.fromEntries(merges.map((_, i) => [String(910 + i), { pr: 910 + i, at: now - (i + 1) * 60_000, tests: {}, reverted: true, closed: true }])) }));
  put(dir, 'land-graph/known-tests.json', JSON.stringify({ rows: [] }));

  await landedRedPass(paths, now, { tell: () => {} });
  expect(trainPolicyReader(dir)().systemSharePct).toBe(0);
  expect((await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 10, by: 'OP', why: 'manual 10' }, { stateRoot: dir, now: new Date(now + 1000) })).ok).toBe(true);

  await landedRedPass(paths, now + 73 * 3_600_000, { tell: () => {} });
  expect(trainPolicyReader(dir)().systemSharePct).toBe(10);
});

test('the restored share keeps the end time it had, and one whose time is over stays stopped', async () => {
  for (const [hours, share] of [[80, 25], [24, 0]] as const) {
    const dir = root(), repo = join(dir, 'repo'), now = Date.UTC(2026, 11, 23, 14), end = now + hours * 3_600_000;
    const git = (...x: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...x], { encoding: 'utf8' }).trim();
    mkdirSync(repo); git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'base');
    const shas = [1, 2, 3].map(i => { put(repo, `docs/${i}.md`, 'x\n'); git('add', '-A'); git('commit', '-qm', `land ${i}`); return git('rev-parse', 'HEAD'); });
    const paths = { stateRoot: dir, repo, ledgerFile: join(dir, 'land-graph/train.jsonl') };
    // Every PR is measured before it lands already (READS-AFTER-LANDING 0): the next step is the stop these tests are about.
    expect((await setOpsValue({ key: 'land-train.yaml#freshness.reads_after_landing', value: 0, by: 'OP', why: 'strict' }, { stateRoot: dir, now: new Date(now) })).ok).toBe(true);
    expect((await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 25, by: 'OP', why: 'open', untilMs: end }, { stateRoot: dir, now: new Date(now) })).ok).toBe(true);
    put(dir, 'land-graph/train.jsonl', [1, 2, 3].map(i => JSON.stringify({ at: new Date(now - i * 60_000).toISOString(), event: 'train.landed', pr: 920 + i, head: shas[i - 1], mergeSha: shas[i - 1] })).join('\n') + '\n');
    put(dir, 'land-graph/landed-red.json', JSON.stringify({ cases: Object.fromEntries([1, 2, 3].map(i => [String(920 + i), { pr: 920 + i, at: now - i * 60_000, tests: {}, reverted: true, closed: true }])) }));
    put(dir, 'land-graph/known-tests.json', JSON.stringify({ rows: [] }));
    await landedRedPass(paths, now, { tell: () => {} });
    await landedRedPass(paths, now + 73 * 3_600_000, { tell: () => {} });
    const row = OpsValueStore.open(dir)!.get('land-train.yaml#system_share_pct')!;
    expect([row.value, row.until]).toEqual([share, share ? new Date(end).toISOString() : null]);
  }
});
