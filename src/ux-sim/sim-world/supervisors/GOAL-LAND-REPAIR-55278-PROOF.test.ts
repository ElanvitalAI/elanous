import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OutOfTrainDoors, OutOfTrainState } from '../../../kit/out-of-train-merge/index.js';
import { OUT_OF_TRAIN_STATE_FILE, readOutOfTrainPolicy, runOutOfTrainMergeDetect } from '../../../loop-agent/v3/out-of-train-merge-door.js';

const oneMinuteMs = 60_000; // 출처: #55278 1분(ms) 시뮬레이션 시각 단위

function gitExec(repo: string, args: string[], env: Record<string, string> = {}): string {
  const r = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'sim',
      GIT_AUTHOR_EMAIL: 'sim@example.invalid',
      GIT_COMMITTER_NAME: 'sim',
      GIT_COMMITTER_EMAIL: 'sim@example.invalid',
      ...env,
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function repoGitDoor(repo: string): OutOfTrainDoors['git'] {
  return (args) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    if (r.status !== 0) return { ok: false, why: (r.stderr || '').trim() || `exit ${r.status}` };
    return { ok: true, lines: r.stdout.split('\n').filter(Boolean) };
  };
}

test('missing state starts at main head and an unreadable range recovers for later landings', () => {
  const { policy } = readOutOfTrainPolicy();
  expect(policy).not.toBeNull();
  const root = mkdtempSync(join(tmpdir(), 'land-55278-'));
  try {
    const repo = join(root, 'repo');
    const stateRoot = join(root, 'state');
    const home = join(root, 'home');
    const lg = join(stateRoot, 'land-graph');
    mkdirSync(repo, { recursive: true });
    mkdirSync(lg, { recursive: true });
    mkdirSync(home, { recursive: true });

    const T0 = Date.parse('2026-12-26T05:00:00Z');
    gitExec(repo, ['init', '-q', '-b', 'main']);

    const land = (fileContent: string, subject: string, atMs: number): string => {
      writeFileSync(join(repo, 'f.txt'), `${fileContent}\n`);
      gitExec(repo, ['add', '.']);
      const date = `@${Math.floor(atMs / 1000)} +0000`;
      gitExec(repo, ['commit', '-q', '-m', subject], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date });
      gitExec(repo, ['update-ref', policy!.ref, 'HEAD']);
      return gitExec(repo, ['rev-parse', 'HEAD']);
    };

    const c1 = land('one', 'feat: initial (#101)', T0 - 10 * oneMinuteMs);
    writeFileSync(join(lg, 'ledger.jsonl'), `${JSON.stringify({ mode: 'live', event: 'landed', pr: 101 })}\n`);
    writeFileSync(join(lg, 'train.jsonl'), '');

    const statePath = join(home, OUT_OF_TRAIN_STATE_FILE);
    expect(existsSync(statePath)).toBe(false);

    const posts: { key: string; to: string; body: string }[] = [];
    const seenKeys = new Set<string>();
    const rechecks: { pr: number; sha: string }[] = [];
    const runAt = (atMs: number) => runOutOfTrainMergeDetect(policy!.carrier, {
      stateRoot,
      home,
      git: repoGitDoor(repo),
      post(key, to, body) {
        if (seenKeys.has(key)) return null;
        seenKeys.add(key);
        posts.push({ key, to, body });
        return posts.length;
      },
      recheck(pr, sha) {
        rechecks.push({ pr, sha });
        return { ok: true, job: `job-${sha.slice(0, 8)}` };
      },
    }, new Date(atMs));

    const readState = () => JSON.parse(readFileSync(statePath, 'utf8')) as OutOfTrainState;

    // 1. Missing state starts at main head, and repeating the tick is idempotent.
    runAt(T0);
    expect(existsSync(statePath)).toBe(true);
    expect(readState()).toEqual({ head: c1, pending: [], done: [] });
    expect(posts).toEqual([]);

    runAt(T0 + oneMinuteMs);
    expect(readState()).toEqual({ head: c1, pending: [], done: [] });
    expect(posts).toEqual([]);

    // 2. An unreadable range (missing/pruned state.head) falls back and recovers state.head to main head.
    const badHead = '0'.repeat(40);
    writeFileSync(statePath, JSON.stringify({ head: badHead, pending: [], done: [] }));
    const recoveredFacts = runAt(T0 + 2 * oneMinuteMs);
    expect(recoveredFacts.some(f => f.includes('범위 못 읽음'))).toBe(true);
    expect(readState().head).toBe(c1);
    expect(posts).toEqual([]);

    // 3. Later landings after recovery use the recovered head..ref range and alert once past grace.
    const c2 = land('two', 'hotfix: later direct landing', T0 + 3 * oneMinuteMs);
    const arriveFacts = runAt(T0 + 3 * oneMinuteMs);
    expect(arriveFacts.some(f => f.includes('범위 못 읽음'))).toBe(false);
    expect(readState().head).toBe(c2);
    expect(readState().pending.map(c => c.sha)).toEqual([c2]);
    expect(posts).toEqual([]);

    runAt(T0 + (3 + policy!.graceMin + 1) * oneMinuteMs);
    expect(posts.map(p => p.key)).toEqual([`out-of-train:${c2}`]);
    expect(rechecks).toEqual([{ pr: null as unknown as number, sha: c2 }]);
    expect(readState()).toEqual({ head: c2, pending: [], done: [c2] });

    // 4. Unreadable state file holds without overwriting or alerting.
    writeFileSync(statePath, '{broken');
    const holdFacts = runAt(T0 + (3 + policy!.graceMin + 2) * oneMinuteMs);
    expect(holdFacts.some(f => f.includes('판정 보류'))).toBe(true);
    expect(readFileSync(statePath, 'utf8')).toBe('{broken');
    expect(posts).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
