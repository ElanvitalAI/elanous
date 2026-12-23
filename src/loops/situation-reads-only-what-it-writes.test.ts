// SITUATION-READS-ONLY-WHAT-IT-WRITES: the situation step asked GitHub twice and scanned every receipt, and was cut at 90 s in 17 of 22 runs.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { liveGhTargetDeps, resolveGhTarget } from '../steward/space/sources.js';
import { snapshotPath } from '../kit/gh-governor/open-pr-snapshot.js';
import { scanRecentPregateReceipts } from '../kit/receipt/index.js';

test('the situation read never starts gh, the full read does', () => {
  const dir = mkdtempSync(join(tmpdir(), 'situation-reads-')), repo = join(dir, 'repo'), bin = join(dir, 'bin'), log = join(dir, 'gh.log');
  try {
    for (const d of [repo, bin, join(dir, 'home'), join(dir, 'state')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$@" >> ${log}\necho '[]'\n`); chmodSync(join(bin, 'gh'), 0o755);
    const git = (...a: string[]) => expect(spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo }).status).toBe(0);
    git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'one'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const read = (situationOnly: boolean) => {
      rmSync(log, { force: true });
      const code = `(await import(${JSON.stringify(resolve(import.meta.dir, '../storage/cli-bin.ts'))}))._setCliBinSearchForTesting(() => [${JSON.stringify(join(bin, 'gh'))}]);
        const { liveThroughputSnapshot } = await import(${JSON.stringify(resolve(import.meta.dir, 'throughput-controller-live.ts'))});
        const s = await liveThroughputSnapshot({ stateRoot: ${JSON.stringify(join(dir, 'state'))}, seatState: ${JSON.stringify(join(dir, 'seat'))} }, new Date(), { situationOnly: ${situationOnly}, panes: async () => [], handPool: async () => [] });
        console.log(JSON.stringify({ lands: s.landsLastHour, targets: typeof s.targets.landsPerH, hands: s.hands })); process.exit(0);`;
      const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 60_000, env: { PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: join(dir, 'home'), ELANOUS_STATE_DIR: join(dir, 'state'), ELANOUS_REPO: repo, NODE_ENV: 'test' } });
      return { out: r.stdout.trim().split('\n').at(-1), err: r.stderr, gh: existsSync(log) ? readFileSync(log, 'utf8') : '' };
    };
    const only = read(true);
    expect({ ...only, err: '' }).toEqual({ out: JSON.stringify({ lands: 1, targets: 'number', hands: { free: [], holdingIdle: [], working: 0 } }), err: '', gh: '' });
    expect(read(false).gh).toContain('pr list --state open');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);

test('the open PRs come from the list of the repository the run works in, not of the one its code lives in', () => {
  const dir = mkdtempSync(join(tmpdir(), 'situation-repo-')), repo = join(dir, 'repo'), state = join(dir, 'state');
  try {
    for (const d of [repo, state, join(dir, 'home')]) mkdirSync(d, { recursive: true });
    const git = (...a: string[]) => expect(spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo }).status).toBe(0);
    git('init', '-q'); git('remote', 'add', 'origin', 'https://github.com/other-owner/other-repo.git');
    git('commit', '-q', '--allow-empty', '-m', 'one'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const code = resolveGhTarget(undefined, liveGhTargetDeps());
    const put = (slug: string | null, cwd: string | undefined, number: number, ageMin = 0) => {
      const file = snapshotPath(state, { slug, ...(cwd ? { cwd } : {}) }); mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ v: 1, fetchedAt: Date.now() - ageMin * 60_000, prs: [{ number, headRefOid: 'a'.repeat(40), isDraft: false, files: [] }] }));
    };
    put(code.args[1] ?? null, code.cwd, 1); put('other-owner/other-repo', repo, 2);
    const run = `const { liveThroughputSnapshot } = await import(${JSON.stringify(resolve(import.meta.dir, 'throughput-controller-live.ts'))});
      const s = await liveThroughputSnapshot({ stateRoot: ${JSON.stringify(state)}, seatState: ${JSON.stringify(join(dir, 'seat'))} }, new Date(), { situationOnly: true, panes: async () => [], handPool: async () => [] });
      console.log(JSON.stringify(s.openPrs?.map(p => p.pr) ?? null)); process.exit(0);`;
    const read = () => spawnSync(process.execPath, ['-e', run], { encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, HOME: join(dir, 'home'), ELANOUS_STATE_DIR: state, ELANOUS_REPO: repo, NODE_ENV: 'test' } }).stdout.trim().split('\n').at(-1);
    expect(read()).toBe('[2]');
    put('other-owner/other-repo', repo, 2, 31);
    expect(read()).toBe('null'); // an old list is not read as today's
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);

test('a receipt scan for named PRs leaves the others out and keeps the unreadable ones it was asked about', () => {
  const lane = mkdtempSync(join(tmpdir(), 'lane-'));
  try {
    for (const pr of [7, 8]) { const d = join(lane, `${pr}-0123456789ab-aws8`); mkdirSync(d); writeFileSync(join(d, 'receipt.json'), JSON.stringify({ pr, status: 'PASS', steps: [] })); }
    mkdirSync(join(lane, '7-abcdefabcdef-aws9')); mkdirSync(join(lane, '8-abcdefabcdef-aws9'));
    const scan = (prs?: Set<number>) => scanRecentPregateReceipts(lane, { nowMs: Date.now(), maxAgeMs: 3_600_000, includeUnreadable: true, ...(prs ? { prs } : {}) }).map(r => `${r.pr} ${r.status}`).sort();
    expect(scan(new Set([7]))).toEqual(['7 PASS', '7 unreadable']);
    expect(scan()).toEqual(['7 PASS', '7 unreadable', '8 PASS', '8 unreadable']);
  } finally { rmSync(lane, { recursive: true, force: true }); }
});
