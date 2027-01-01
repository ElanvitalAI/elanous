// CHILD-HARNESS-SALVAGE-PUSH + CHILD-HARNESS-BG-SUBAGENT-WAIT sim pack (fleet 12-04 evidence). Literal expectations.
//   S1 a child said done but never pushed (uncommitted, tests green) → the parent commits · pushes capsule/<id> · opens a DRAFT
//      PR → the end is done WITH that PR (one path with DONE-NEEDS-ARTIFACT)
//   S2 tool-cap budget end with commits only → pushed, state kept, reason «— continue there»
//   S3 a supervisor's stop is never pushed · S4 nothing after the base → nothing pushed · S5 push fails → named, state kept
//   S6 through the REAL driver: an agent capsule ends «done» with no PR and a dirty worktree → envelope done with the draft PR
//   B1 background subagents: one finishes after two polls, one stays past the wait → follow-up turn names both
//   B2 only a capsule child waits · policy literals from the repo YAML
//   B3 sim-world seeds 1–5: the shipped turn-end waits on concurrent background children and records head, command, result
import { expect, test } from 'bun:test';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { endAfterSalvage, loadSalvagePushPolicy, needsSalvagePush, salvageCheckout, salvageDraftBody, salvagePush, type SalvagePushOps } from './capsule-salvage-push.js';
import {
  backgroundResultsTurn, isCapsuleChild, liveBackgroundTasks, loadBackgroundWaitPolicy, waitForBackgroundTasks, type BackgroundTaskView,
} from './capsule-background-wait.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from './fleet-child-harness.js';
import { loadWorkerFleetPolicy } from './fleet.js';
import { continueAfterBackgroundSubagents, type BackgroundContinueHooks } from '../cli/agent-cli.js';
import { HARNESS_POLICY_ENV } from '../self-implement/harness-policy.js';

const TREE = resolve(import.meta.dir, '..', '..');
const POLICY_PATH = join(TREE, 'graphs', 'policies', 'worker-fleet.yaml');
const SP = { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'capsule salvage:' };

function fakeOps(state: { dirty: boolean; ahead: number; pushFails?: boolean; noRemoteHead?: boolean }) {
  const calls: string[] = [];
  const prs: { head: string; base: string; title: string }[] = [];
  const ops: SalvagePushOps = {
    git(args) {
      calls.push(args.filter((a) => !a.startsWith('user.')).join(' ').replace(/ -m .*/, ' -m …'));
      if (args[0] === 'status') return state.dirty ? ' M src/x.ts\n' : '';
      if (args.includes('commit')) { state.dirty = false; state.ahead += 1; return ''; }
      if (args[0] === 'rev-list') return `${state.ahead}\n`;
      if (args[0] === 'push' && state.pushFails) throw new Error('fatal: could not read Username for https://github.com');
      if (args[0] === 'symbolic-ref' && state.noRemoteHead) throw new Error('Command failed: git symbolic-ref --quiet --short refs/remotes/origin/HEAD');
      if (args[0] === 'symbolic-ref') return 'origin/main\n';
      return '';
    },
    openDraftPr(pr) { prs.push({ head: pr.head, base: pr.base, title: pr.title }); return 'https://github.com/o/r/pull/50001'; },
  };
  return { ops, calls, prs };
}
const end = (state: 'done' | 'blocked' | 'budget', reason: string) => ({ state, turns: 1, sessionId: 'S1', reply: 'r', reason });

test('draft PR body is compact and its card block parses back', () => {
  const body = salvageDraftBody('capsule-1', 'PR-BODY-CARD', 'blocked', 'capsule/capsule-1');
  expect(Buffer.byteLength(body, 'utf8')).toBeLessThanOrEqual(2048);
  const card = JSON.parse(body.match(/<!-- pr-card@1 -->\n```json\n([^\n]+)\n```/)?.[1] ?? 'null');
  expect(card).toMatchObject({ card: 'pr-card@1', goal: { id: 'PR-BODY-CARD' }, train: { s: 'draft' } });
  expect(body).toContain('## CONTRACT');
  expect(body).not.toContain('Verification:');
});

test('real git preserves a dirty capsule diff in the pushed salvage branch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'salvage-real-'));
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git(dir, 'init', '--bare', remote);
    git(dir, 'clone', remote, work);
    git(work, 'config', 'user.name', 'Test');
    git(work, 'config', 'user.email', 'test@example.invalid');
    writeFileSync(join(work, 'source.txt'), 'before\n');
    git(work, 'add', 'source.txt');
    git(work, 'commit', '-m', 'base');
    const base = git(work, 'rev-parse', 'HEAD').trim();
    git(work, 'push', 'origin', 'HEAD:refs/heads/main');
    git(work, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    writeFileSync(join(work, 'source.txt'), 'after\n');
    const originalDiff = git(work, 'diff', 'HEAD');
    const outcome = end('blocked', 'done without artifact: no PR named');
    let draftBody = '';
    const result = salvagePush({ id: 'real', goal: 'preserve work', baseSha: base, end: outcome, policy: SP, ops: {
      git: (args) => git(work, ...args),
      openDraftPr: (pr) => { draftBody = pr.body; return 'https://example.invalid/draft/1'; },
    } });
    expect(result.pushed).toBe(true);
    expect(Buffer.byteLength(draftBody, 'utf8')).toBeLessThanOrEqual(2048);
    expect(JSON.parse(draftBody.match(/<!-- pr-card@1 -->\n```json\n([^\n]+)\n```/)?.[1] ?? 'null').train.s).toBe('draft');
    expect(git(dir, '--git-dir', remote, 'diff', base, 'refs/heads/capsule/real')).toBe(originalDiff);
    expect(endAfterSalvage(outcome, result).state).toBe('done');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SALVAGE-NO-REMOTE-HEAD real git: a clone without origin/HEAD — the committed nested checkout is chosen, pushed, and its draft PR opens on main', () => {
  const dir = mkdtempSync(join(tmpdir(), 'salvage-nohead-'));
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  const nested = join(dir, 'work.worktrees', 'self-impl-a');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git(dir, 'init', '--bare', remote);
    git(dir, 'clone', remote, work);
    git(work, 'config', 'user.name', 'Test');
    git(work, 'config', 'user.email', 'test@example.invalid');
    writeFileSync(join(work, 'source.txt'), 'before\n');
    git(work, 'add', 'source.txt');
    git(work, 'commit', '-m', 'base');
    const base = git(work, 'rev-parse', 'HEAD').trim();
    git(work, 'push', 'origin', 'HEAD:refs/heads/main');
    git(work, 'fetch', 'origin');
    expect(() => git(work, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD')).toThrow();   // the msb1 fleet clone shape
    mkdirSync(join(dir, 'work.worktrees'), { recursive: true });
    git(work, 'worktree', 'add', '--detach', nested, base);
    writeFileSync(join(nested, 'source.txt'), 'after\n');
    git(nested, 'commit', '-qam', 'graph engine commit');
    const head = git(nested, 'rev-parse', 'HEAD').trim();
    const at = salvageCheckout(work, [work, nested], base, 'origin', (cwd, args) => git(cwd, ...args));
    expect(at).toBe(nested);
    const prs: { head: string; base: string }[] = [];
    const result = salvagePush({ id: 'nohead', goal: 'keep the timeout work', baseSha: base, end: end('blocked', 'stopped: goal timeout: over 90 min'),
      policy: SP, ops: { git: (args) => git(at, ...args), openDraftPr: (pr) => { prs.push({ head: pr.head, base: pr.base }); return 'https://example.invalid/pull/2'; } } });
    expect(result.pushed).toBe(true);
    expect(prs).toEqual([{ head: 'capsule/nohead', base: 'main' }]);
    expect(git(dir, '--git-dir', remote, 'rev-parse', 'refs/heads/capsule/nohead').trim()).toBe(head);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('real git push failure keeps the capsule commit for recovery', () => {
  const dir = mkdtempSync(join(tmpdir(), 'salvage-reject-'));
  const work = join(dir, 'work');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git(dir, 'init', work);
    git(work, 'config', 'user.name', 'Test');
    git(work, 'config', 'user.email', 'test@example.invalid');
    writeFileSync(join(work, 'source.txt'), 'before\n');
    git(work, 'add', 'source.txt');
    git(work, 'commit', '-m', 'base');
    const base = git(work, 'rev-parse', 'HEAD').trim();
    git(work, 'remote', 'add', 'origin', join(dir, 'missing.git'));
    writeFileSync(join(work, 'source.txt'), 'after\n');
    const originalDiff = git(work, 'diff', 'HEAD');
    const outcome = end('budget', 'tool cap');
    const result = salvagePush({ id: 'reject', goal: 'preserve work', baseSha: base, end: outcome, policy: SP, ops: {
      git: (args) => git(work, ...args),
      openDraftPr: () => { throw new Error('must not open PR after push failure'); },
    } });
    expect(result.pushed).toBe(false);
    expect(result.line).toContain('salvage push failed:');
    expect(git(work, 'diff', base, 'HEAD')).toBe(originalDiff);
    expect(endAfterSalvage(outcome, result).state).toBe('budget');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('S1 done without its PR, uncommitted green work → commit · push capsule/<id> · draft PR → done WITH that PR', () => {
  const f = fakeOps({ dirty: true, ahead: 0 });
  const e0 = end('blocked', 'done without artifact: no PR named (197/0 · staged, not pushed)');
  expect(needsSalvagePush(e0, false)).toBe(true);
  const s = salvagePush({ id: 'cap1', goal: 'fix the lane test\nmore', baseSha: 'base0', end: e0, policy: SP, ops: f.ops });
  expect(s).toEqual({ pushed: true, branch: 'capsule/cap1', prUrl: 'https://github.com/o/r/pull/50001', line: 'salvaged to https://github.com/o/r/pull/50001 (draft · capsule/cap1)' });
  expect(f.calls).toEqual(['status --porcelain', 'diff --name-only -z HEAD --', 'diff --cached --name-only -z HEAD --', 'ls-files --others --exclude-standard -z', 'add -A -- .', 'diff --name-only -z HEAD --', 'diff --cached --name-only -z HEAD --', 'ls-files --others --exclude-standard -z', // what is new at the top, and what is there to commit
    'ls-tree --name-only -z HEAD', 'rev-parse -q --verify MERGE_HEAD^{commit}', 'ls-tree --name-only -z MERGE_HEAD', 'rev-parse -q --verify refs/remotes/origin/main^{commit}', 'ls-tree --name-only -z refs/remotes/origin/main', 'diff --cached --name-only -z HEAD --', 'diff --cached --name-only --diff-filter=A -z HEAD --',
    '-c -c commit -q --no-verify -m …', 'rev-list --count base0..HEAD', 'rev-parse --verify -q refs/remotes/origin/main',
    'rev-list --count base0..HEAD ^refs/remotes/origin/main', 'rev-list --count --no-merges base0..HEAD ^refs/remotes/origin/main',
    'log -z --no-merges --format= --name-only --diff-filter=A base0..HEAD ^refs/remotes/origin/main', // no key-named file in its own commits
    'push -q origin HEAD:refs/heads/capsule/cap1', 'symbolic-ref --quiet --short refs/remotes/origin/HEAD']);
  expect(f.prs).toEqual([{ head: 'capsule/cap1', base: 'main', title: 'capsule salvage: fix the lane test' }]);
  const e1 = endAfterSalvage(e0, s);
  expect([e1.state, e1.reason]).toEqual(['done', 'salvaged to https://github.com/o/r/pull/50001 (draft · capsule/cap1) (was: done without artifact: no PR named (197/0 · staged, not pushed))']);
  expect(e1.reply.endsWith('https://github.com/o/r/pull/50001')).toBe(true);
});

test('SALVAGE-NO-REMOTE-HEAD: a clone without refs/remotes/origin/HEAD still opens the draft PR on main (12-12 msb1 5/5 lost)', () => {
  const f = fakeOps({ dirty: false, ahead: 3, noRemoteHead: true });
  const e0 = end('blocked', 'stopped: goal timeout: over 90 min');
  const s = salvagePush({ id: 'f88c8497-042', goal: 'HOMEOSTASIS-INNER-RESPAWN-ON-INSTALL', baseSha: 'b0', end: e0, policy: SP, ops: f.ops });
  expect(s.pushed).toBe(true);
  expect(s.prUrl).toBe('https://github.com/o/r/pull/50001');
  expect(s.line).not.toContain('salvage push failed');
  expect(f.prs).toEqual([{ head: 'capsule/f88c8497-042', base: 'main', title: 'capsule salvage: HOMEOSTASIS-INNER-RESPAWN-ON-INSTALL' }]);
});

test('S2 tool-cap budget end with commits only → pushed · state kept · «continue there»', () => {
  const f = fakeOps({ dirty: false, ahead: 2 });
  const e0 = end('budget', 'continue cap 4 spent · last exit 0 · still interim');
  const e1 = endAfterSalvage(e0, salvagePush({ id: 'cap2', goal: 'g', baseSha: 'b', end: e0, policy: SP, ops: f.ops }));
  expect([e1.state, e1.reason]).toEqual(['budget', 'continue cap 4 spent · last exit 0 · still interim · salvaged to https://github.com/o/r/pull/50001 (draft · capsule/cap2) — continue there']);
  expect(f.calls.some((c) => c.includes('commit'))).toBe(false);
});

test('S3 stop is never pushed · done with its PR is never pushed · S4 nothing after base → unchanged · S5 push fails → named', () => {
  expect(needsSalvagePush(end('blocked', 'stopped: batch stopped'), true)).toBe(false);
  expect(needsSalvagePush(end('done', 'ok · PR 7'), false)).toBe(false);
  const e0 = end('blocked', 'tests red');
  const none = salvagePush({ id: 'c', goal: 'g', baseSha: 'b', end: e0, policy: SP, ops: fakeOps({ dirty: false, ahead: 0 }).ops });
  expect(endAfterSalvage(e0, none)).toEqual(e0);
  const failed = salvagePush({ id: 'c', goal: 'g', baseSha: 'b', end: e0, policy: SP, ops: fakeOps({ dirty: true, ahead: 0, pushFails: true }).ops });
  expect(failed.pushed).toBe(false);
  expect(endAfterSalvage(e0, failed)).toMatchObject({ state: 'blocked', reason: 'tests red · salvage push failed: fatal: could not read Username for https://github.com' });
});

for (const changed of [true, false]) test(`S6 real driver: local salvage ${changed ? 'opens a draft for changes' : 'reports no-change for the assigned goal'}`, async () => {
  const repo = mkdtempSync(join(tmpdir(), 'salvage-sim-'));
  try {
    let dirty = changed; let ahead = 0;
    const pushed: string[] = [];
    const host: ChildHarnessHost = {
      git: (_cwd, args) => {
        if (args[0] === 'worktree' && args[1] === 'add') { mkdirSync(args.at(-2)!, { recursive: true }); return ''; }
        if (args[0] === 'worktree' && args[1] === 'remove') { rmSync(args.at(-1)!, { recursive: true, force: true }); return ''; }
        if (args[0] === 'rev-parse') return 'a'.repeat(40) + '\n';
        if (args[0] === 'status') return dirty ? ' M src/x.ts\n' : '';
        if (args.includes('commit')) { dirty = false; ahead = 1; return ''; }
        if (args[0] === 'rev-list') return args[1] === '--count' ? `${ahead}\n` : '';
        if (args[0] === 'push') { pushed.push(args.at(-1)!); return ''; }
        if (args[0] === 'symbolic-ref') return 'origin/main\n';
        return '';
      },
      start() {
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => { child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId: 'S1', reply: 'scene GREEN · 197/0\nCHILD_HARNESS_END done staged' })}\n`)); child.emit('close', 0); }, 2);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
      prExists: () => true,
      openDraftPr: () => 'https://github.com/o/r/pull/50002',
    };
    const d = createChildHarnessFleetDriver(host);
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const s = await d.spawn({ goal: 'port the scene', owner: 'sim', params: { repo, runtime: 'eln', goalId: 'SYNTHETIC-PATCH' } }, policy, () => {});
    const clean: { removed: readonly (string | undefined)[] } = await d.cleanup!(s.ref, policy);
    const e = d.end(s.ref)!;
    if (changed) {
      expect(e.state).toBe('done');
      expect(e.reason.startsWith('salvaged to https://github.com/o/r/pull/50002 (draft · capsule/')).toBe(true);
      expect(pushed).toEqual([`HEAD:refs/heads/capsule/${s.ref}`]);
    } else {
      expect(e.state).toBe('blocked');
      expect(e.reply).toContain(`CAPSULE_NO_CHANGE SYNTHETIC-PATCH base=${'a'.repeat(40)}`);
      expect(pushed).toEqual([]);
    }
    expect(clean.removed).toEqual(changed ? [d.folder!(s.ref)] : []);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('B1 background wait: one subagent finishes after two polls · one stays past the wait → the follow-up turn names both', async () => {
  let t = 0; let polls = 0;
  const tasks: Record<string, BackgroundTaskView> = {
    a1: { id: 'a1', state: 'running', background: true, description: 'run the scene' },
    a2: { id: 'a2', state: 'running', background: true },
  };
  const live = liveBackgroundTasks([...Object.values(tasks), { id: 'x', state: 'done', background: true }, { id: 'fg', state: 'running' }]);
  expect(live.map((x) => x.id)).toEqual(['a1', 'a2']);
  const r = await waitForBackgroundTasks({
    ids: ['a1', 'a2'], get: (id) => tasks[id],
    policy: { pollMs: 1000, maxWaitMs: 5000, maxRounds: 3, resultChars: 20 },
    now: () => t,
    sleep: async (ms) => { t += ms; polls += 1; if (polls === 2) tasks.a1 = { ...tasks.a1!, state: 'done', result: 'scene GREEN · test 1/0 · file src/x.sim.test.ts' }; },
  });
  expect(r.finished.map((x) => x.id)).toEqual(['a1']);
  expect(r.stillRunning.map((x) => x.id)).toEqual(['a2']);
  expect(polls).toBe(5);
  expect(backgroundResultsTurn(r.finished, r.stillRunning, 20)).toBe([
    'Your background subagents have reported. Use their results and continue the SAME work until done-when is met.',
    '- subagent a1 (run the scene) · done: scene GREEN · test 1 …[clipped]',
    '- subagent a2 · still running past the wait — finish without it or report it.',
    'Commit and push your work, open the PR, and end with one line: CHILD_HARNESS_END done <PR> — or CHILD_HARNESS_END blocked <reason>.',
  ].join('\n'));
});

test('B2 only a capsule child waits · repo policy literals', () => {
  expect(isCapsuleChild(undefined)).toBe(false);
  expect(isCapsuleChild('be helpful')).toBe(false);
  expect(isCapsuleChild('… end with one line that starts with CHILD_HARNESS_END done …')).toBe(true);
  expect(loadBackgroundWaitPolicy(POLICY_PATH)).toEqual({ pollMs: 2000, maxWaitMs: 1_800_000, maxRounds: 3, resultChars: 1500 });
  expect(loadSalvagePushPolicy(POLICY_PATH)).toEqual({ remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'capsule salvage:' });
});

/** Seeded sim-world through the shipped turn-end. Two concurrent children; a child that never finishes is not result 0. */
const BG_SEEDS = [1, 2, 3, 4, 5] as const;

function writeFastWaitPolicy(path: string): void {
  writeFileSync(path, [
    'drivers:',
    '  child-harness:',
    '    background_wait:',
    '      poll_ms: 1000',
    '      max_wait_min: 0.05',
    '      max_rounds: 1',
    '      result_chars: 200',
    '',
  ].join('\n'));
}

test('B3 shipped turn-end · seeds 1–5 · concurrent children · head, command and result are the receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bg-subagent-wait-'));
  const policyPath = join(root, 'wait.yaml');
  writeFastWaitPolicy(policyPath);
  const previous = process.env[HARNESS_POLICY_ENV];
  process.env[HARNESS_POLICY_ENV] = 'end with one line that starts with CHILD_HARNESS_END done';
  try {
    const rows: { seed: number; head: string; command: string; followUp: string; results: Record<string, string>; stillRunning: string[] }[] = [];
    for (const seed of BG_SEEDS) {
      const head = `bgwait-seed-${seed}`;
      const command = `eln agent --json --session capsule/bg-wait/${seed}`;
      const tasks: Record<string, BackgroundTaskView> = {
        a1: { id: 'a1', state: 'running', background: true, description: `${command} · scene` },
        a2: { id: 'a2', state: 'running', background: true, description: `${command} · check` },
      };
      let polls = 0;
      const followUps: string[] = [];
      const hooks: BackgroundContinueHooks = {
        registry: { list: () => Object.values(tasks), get: (id) => tasks[id] },
        sessionId: `session-${head}`,
        policyPath,
        now: () => polls * 1000,
        sleep: async () => {
          polls += 1;
          // Both children are live together. a1 finishes on poll 1; a2 finishes inside the wait except on seed 5.
          if (polls === 1) tasks.a1 = { ...tasks.a1!, state: 'done', result: `${head} scene GREEN` };
          if (polls === 2 && seed !== 5) tasks.a2 = { ...tasks.a2!, state: 'done', result: `${head} check GREEN` };
        },
        runTurn: async (userText) => { followUps.push(userText); },
      };
      await continueAfterBackgroundSubagents({} as never, false, hooks);
      const followUp = followUps.join('\n');
      expect(followUps.length).toBeGreaterThan(0);
      expect(followUp).toContain(command);
      expect(followUp).toContain(`${head} scene GREEN`);
      expect(followUp).not.toContain('result: 0');
      const results: Record<string, string> = {};
      if (tasks.a1?.state === 'done') results.a1 = tasks.a1.result ?? '';
      if (tasks.a2?.state === 'done') results.a2 = tasks.a2.result ?? '';
      const stillRunning = Object.values(tasks).filter((t) => t.state === 'running').map((t) => t.id);
      if (seed === 5) {
        expect(stillRunning).toEqual(['a2']);
        expect(followUp).toContain('a2');
        expect(followUp).toContain('still running');
      } else {
        expect(stillRunning).toEqual([]);
        expect(results.a2).toBe(`${head} check GREEN`);
      }
      expect(results.a1).not.toBe('0');
      rows.push({ seed, head, command, followUp, results, stillRunning });
    }
    const out = join(root, 'seeds.json');
    writeFileSync(out, `${JSON.stringify(rows.map(({ followUp: _followUp, ...row }) => row), null, 2)}\n`);
    const readBack = JSON.parse(readFileSync(out, 'utf8')) as typeof rows;
    expect(readBack).toHaveLength(5);
    expect(readBack.map((r) => r.head)).toEqual(BG_SEEDS.map((s) => `bgwait-seed-${s}`));
    expect(readBack.every((r) => r.command.startsWith('eln agent --json'))).toBe(true);
    expect(readBack[4]!.stillRunning).toEqual(['a2']);
    expect(readBack[4]!.results.a2).toBeUndefined();
    expect(Object.values(readBack[0]!.results)).toEqual(['bgwait-seed-1 scene GREEN', 'bgwait-seed-1 check GREEN']);
  } finally {
    if (previous === undefined) delete process.env[HARNESS_POLICY_ENV];
    else process.env[HARNESS_POLICY_ENV] = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
