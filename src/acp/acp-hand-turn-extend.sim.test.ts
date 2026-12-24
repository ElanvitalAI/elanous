import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { AGY_ACP_HAND_SPEC, runAcpHandTurn } from './acp-hand-runner.js';
import { loadHandTurnLimits, startHandTurnClock, type HandTurnClock } from './hand-turn-clock.js';
import { makeAcpImplementer } from '../agent-substrate/acp-implementer.js';
import { runCodexExec } from '../agent-mission/codex-exec.js';
import { runClaudeHeadless } from '../agent-mission/claude-headless.js';

interface ScheduledTimer {
  id: number;
  runAt: number;
  fn: () => void;
}

function createFakeClock(startMs = 1_700_000_000_000) {
  let currentMs = startMs;
  let nextId = 1;
  const timers = new Map<number, ScheduledTimer>();

  const clock: HandTurnClock = {
    now: () => currentMs,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { id, runAt: currentMs + Math.max(0, ms), fn });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as unknown as number);
    },
  };

  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };

  const advanceBy = async (deltaMs: number): Promise<void> => {
    await flushMicrotasks();
    const targetMs = currentMs + deltaMs;
    while (true) {
      let earliest: ScheduledTimer | undefined;
      for (const t of timers.values()) {
        if (t.runAt <= targetMs && (!earliest || t.runAt < earliest.runAt)) {
          earliest = t;
        }
      }
      if (!earliest) break;
      timers.delete(earliest.id);
      currentMs = earliest.runAt;
      earliest.fn();
      await flushMicrotasks();
    }
    currentMs = targetMs;
    await flushMicrotasks();
  };

  return { clock, advanceBy, now: () => currentMs };
}

function fakeChildProcess() {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  Object.assign(child, {
    pid: 9999,
    stdin,
    stdout,
    stderr,
    kill: () => {
      child.emit('close', null);
      return true;
    },
  });
  return { child, stdout };
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

describe('HAND-TURN-EXTENDS-WHILE-ACTIVE', () => {
  const policy = loadHandTurnLimits();

  type Update = { sessionUpdate: string; [key: string]: unknown };
  /** One ACP turn on the fake clock: `say` sends an update of the peer, `end` answers the prompt. */
  const acpTurn = (extra: { timeoutMs?: number } = {}) => {
    const fake = createFakeClock();
    let send: ((u: Update) => void) | undefined;
    let finish: ((res: { stopReason: string }) => void) | undefined;
    const state = { cancelled: 0 };
    const turn = runAcpHandTurn({
      spec: AGY_ACP_HAND_SPEC, cwd: '/tmp', prompt: 'work', clock: fake.clock, checkFileActivity: () => false, emit: () => {}, ...extra,
      createAgent: () => ({
        start: async () => {}, newSession: async () => 'session', selectSessionModel: async () => null, stop: async () => {},
        cancel: async () => { state.cancelled++; },
        prompt: (_sid, _content, update) => { send = update as unknown as typeof send; return new Promise((resolve) => { finish = resolve as never; }); },
      }),
    });
    const text = (t: string): Update => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } });
    return { fake, turn, state, minutes: (m: number) => fake.advanceBy(m * 60_000), say: (u: Update | string) => send?.(typeof u === 'string' ? text(u) : u), end: () => finish?.({ stopReason: 'end_turn' }) };
  };

  test('Scene 1: a turn at work for over two hours completes and says how long it held its seat', async () => {
    const t = acpTurn();
    await t.minutes(5); t.say('on it');
    for (let m = 0; m < 150; m += 25) { await t.minutes(25); t.say('still at it'); }
    t.end();
    expect(await t.turn).toMatchObject({ ok: true, durationMs: 155 * 60_000, endReason: 'completed' });
  });

  test('Scene 1b: a tool that runs long and says nothing is work; after it ended, silence is not', async () => {
    const t = acpTurn();
    t.say('start');                                                // before the prompt = nothing
    await t.minutes(1);
    t.say({ sessionUpdate: 'tool_call', toolCallId: 'test', title: 'bun test', status: 'in_progress' });
    await t.minutes(100);
    expect(t.state.cancelled).toBe(0);
    t.say({ sessionUpdate: 'tool_call_update', toolCallId: 'test', status: 'completed' });
    t.say({ sessionUpdate: 'tool_call_update', toolCallId: 'test', title: 'bun test (done)' }); // a late title opens nothing
    await t.minutes(30);
    expect(await t.turn).toMatchObject({ ok: false, durationMs: 131 * 60_000, endReason: 'no_progress', failure: { class: 'timeout' } });
    expect(t.state.cancelled).toBe(1);
  });

  test('Scene 1c: a peer that never reports a tool\'s end does not run to the last limit once the model spoke again', async () => {
    const t = acpTurn();
    await t.minutes(1);
    t.say({ sessionUpdate: 'tool_call', toolCallId: 'lost', title: 'read' });
    await t.minutes(1);
    t.say('done with that');
    await t.minutes(30);
    expect(await t.turn).toMatchObject({ durationMs: 32 * 60_000, endReason: 'no_progress' });
  });

  test('Scene 1d: a long test beside other work: another tool ends and the model speaks, the test still counts', async () => {
    const t = acpTurn();
    await t.minutes(1);
    t.say({ sessionUpdate: 'tool_call', toolCallId: 'test', title: 'bun test', status: 'in_progress' });
    t.say({ sessionUpdate: 'tool_call', toolCallId: 'read', title: 'read', status: 'pending' });
    await t.minutes(1);
    t.say({ sessionUpdate: 'tool_call_update', toolCallId: 'read', status: 'completed' });
    t.say('read it while the test runs');
    await t.minutes(100);
    expect(t.state.cancelled).toBe(0);
    t.say({ sessionUpdate: 'tool_call_update', toolCallId: 'test', status: 'completed' });
    await t.minutes(30);
    expect(await t.turn).toMatchObject({ durationMs: 132 * 60_000, endReason: 'no_progress' });
  });

  test('Scene 1e: of two tools whose peer never says how they stand, words end neither, also when one of them is over', async () => {
    const t = acpTurn();
    await t.minutes(1);
    t.say({ sessionUpdate: 'tool_call', toolCallId: 'test', title: 'bun test' });
    t.say({ sessionUpdate: 'tool_call', toolCallId: 'read', title: 'read' });
    await t.minutes(1);
    t.say('read it while the test runs');
    await t.minutes(100);
    expect(t.state.cancelled).toBe(0);
    t.say({ sessionUpdate: 'tool_call_update', toolCallId: 'read', status: 'completed' });
    t.say('read is done');                                         // the test still runs: it did not run alone, so words never end it
    await t.minutes(100);
    expect(t.state.cancelled).toBe(0);
    t.say({ sessionUpdate: 'tool_call_update', toolCallId: 'test', status: 'completed' });
    await t.minutes(30);
    expect(await t.turn).toMatchObject({ durationMs: 232 * 60_000, endReason: 'no_progress' });
  });

  test('Scene 1f: a long test without a status beside a short tool that has one, in either order: words about the short one do not end the test', async () => {
    for (const first of ['test', 'read']) {
      const t = acpTurn();
      await t.minutes(1);
      const open = { test: { title: 'bun test' }, read: { title: 'read', status: 'in_progress' } };
      for (const id of first === 'test' ? ['test', 'read'] as const : ['read', 'test'] as const) t.say({ sessionUpdate: 'tool_call', toolCallId: id, ...open[id] });
      t.say('reading while the test runs');
      t.say({ sessionUpdate: 'tool_call_update', toolCallId: 'read', status: 'completed' });
      t.say('read it');
      await t.minutes(100);
      expect(t.state.cancelled).toBe(0);
      t.say({ sessionUpdate: 'tool_call_update', toolCallId: 'test', status: 'completed' });
      await t.minutes(30);
      expect(await t.turn).toMatchObject({ durationMs: 131 * 60_000, endReason: 'no_progress' });
    }
  });

  test('Scene 2: a turn that never stops working ends at the total limit', async () => {
    const t = acpTurn();
    await t.minutes(5); t.say('on it');
    for (let m = 0; m < 250; m += 10) { await t.minutes(10); t.say({ sessionUpdate: 'tool_call', toolCallId: `c${m}`, title: 'Edit' }); }
    expect(await t.turn).toMatchObject({ ok: false, durationMs: policy.maxTotalMs, endReason: 'max_timeout', failure: { class: 'timeout' } });
    expect(policy.maxTotalMs).toBe(240 * 60_000);
    expect(t.state.cancelled).toBe(1);
  });

  test('Scene 2b: a tool in codex exec and in the claude CLI counts the same way', async () => {
    const run = async (kind: 'codex' | 'claude', open: string, close: string) => {
      const fake = createFakeClock(); const { child, stdout } = fakeChildProcess();
      const common = { cwd: '/tmp', prompt: 'work', env: {}, clock: fake.clock, checkFileActivity: () => false, spawn: () => child };
      const turn = kind === 'codex' ? runCodexExec(common) : runClaudeHeadless(common);
      await fake.advanceBy(60_000); stdout.write(`${open}\n`);
      await fake.advanceBy(100 * 60_000); stdout.write(`${close}\n`);
      await fake.advanceBy(policy.noProgressMs);
      const r = await turn;
      return [r.reason, r.heldMs, r.endReason];
    };
    expect(await run('codex', '{"type":"item.started","item":{"id":"i1","type":"command_execution"}}', '{"type":"item.completed","item":{"id":"i1","type":"command_execution"}}'))
      .toEqual(['timeout', 131 * 60_000, 'no_progress']);
    expect(await run('claude', '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1"}]}}', '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1"}]}}'))
      .toEqual(['timeout', 131 * 60_000, 'no_progress']);
  });

  test('Scene 3: hand turn with no signal ends at 10 quiet minutes', async () => {
    const fake = createFakeClock();
    let cancelled = 0;

    const turn = runAcpHandTurn({
      spec: AGY_ACP_HAND_SPEC,
      cwd: '/tmp',
      prompt: 'silent task',
      clock: fake.clock,
      checkFileActivity: () => false,
      emit: () => {},
      createAgent: () => ({
        start: async () => {},
        newSession: async () => 'session-quiet',
        selectSessionModel: async () => null,
        cancel: async () => { cancelled++; },
        stop: async () => {},
        prompt: () => new Promise<never>(() => {}),
      }),
    });

    await fake.advanceBy(policy.noSignalMs);

    const result = await turn;
    expect(result.ok).toBe(false);
    expect(result.failure?.class).toBe('timeout');
    expect(result.durationMs).toBe(policy.noSignalMs);
    expect(result.endReason).toBe('no_signal');
    expect(cancelled).toBe(1);
  });

  test('Scene 4: a cut saves the non-secret changed files beside the branch and touches nothing (ACP, Codex, Claude)', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'hand-turn-commit-'));
    try {
      git(repo, ['init', '-b', 'main']);
      git(repo, ['config', 'user.email', 'hand@example.com']);
      git(repo, ['config', 'user.name', 'Hand Bot']);
      writeFileSync(join(repo, 'tracked.txt'), 'v1\n');
      git(repo, ['add', 'tracked.txt']);
      git(repo, ['commit', '-m', 'init']);
      git(repo, ['checkout', '-b', 'OP/hand-work']);

      // somebody else's unfinished work, there before this turn: one file staged, one not
      writeFileSync(join(repo, 'their-staged.ts'), 'export const theirs = 1;\n');
      git(repo, ['add', 'their-staged.ts']);
      writeFileSync(join(repo, 'their-note.md'), 'not yours\n');
      const head = git(repo, ['rev-parse', 'HEAD']);
      const work = () => {
        writeFileSync(join(repo, 'tracked.txt'), 'v2\n');
        writeFileSync(join(repo, 'new-work.ts'), 'export const x = 1;\n');
        writeFileSync(join(repo, 'their-staged.ts'), 'export const theirs = 2;\n');   // the turn also edits a file that was changed before it
        writeFileSync(join(repo, '.env'), 'SECRET=123\n');
        writeFileSync(join(repo, 'credentials.json'), '{"token":"abc"}\n');
      };

      const fake = createFakeClock();
      const { child, stdout } = fakeChildProcess();
      const codexTurn = runCodexExec({
        cwd: repo, ownFolder: repo,
        prompt: 'work',
        env: {},
        clock: fake.clock,
        checkFileActivity: () => false,
        spawn: () => child,
      });

      await fake.advanceBy(1 * 60_000);
      stdout.write('{"type":"thread.started","thread_id":"t-1"}\n');
      work();
      await fake.advanceBy(policy.noProgressMs); // nothing new since minute 1

      const codexRes = await codexTurn;
      expect(codexRes.ok).toBe(false);
      expect(codexRes.reason).toBe('timeout');
      expect(codexRes.heldMs).toBe(31 * 60_000);
      expect(codexRes.endReason).toBe('no_progress');

      expect(git(repo, ['rev-parse', 'HEAD'])).toBe(head);            // the branch did not move
      expect(savedFiles(repo, saved(repo)[0]!)).toBe('new-work.ts\ntheir-staged.ts\ntracked.txt');
      const untracked = git(repo, ['status', '--porcelain']);
      expect(untracked).toContain('.env');
      expect(untracked).toContain('credentials.json');
      expect(untracked).toContain('AM their-staged.ts');
      expect(untracked).toContain('?? their-note.md');

      const fake2 = createFakeClock();
      const claudeChild = fakeChildProcess();
      const claudeTurn = runClaudeHeadless({
        cwd: repo, ownFolder: repo,
        prompt: 'work',
        env: {},
        clock: fake2.clock,
        checkFileActivity: () => false,
        spawn: () => claudeChild.child,
      });
      await fake2.advanceBy(policy.noSignalMs);
      const claudeRes = await claudeTurn;
      expect(claudeRes.ok).toBe(false);
      expect(claudeRes.reason).toBe('timeout');
      expect(claudeRes.heldMs).toBe(policy.noSignalMs);
      expect(claudeRes.endReason).toBe('no_signal');

      // ACP: a turn that owns its folder leaves a saved copy; a question asked over ACP (no `ownFolder`) leaves the folder alone.
      const cutAcp = async (own: boolean, file: string): Promise<string> => {
        const clock = createFakeClock(); const known = new Set(saved(repo));
        const turn = runAcpHandTurn({
          spec: AGY_ACP_HAND_SPEC, cwd: repo, prompt: 'work', ...(own ? { ownFolder: repo } : {}), clock: clock.clock, checkFileActivity: () => false, emit: () => {},
          createAgent: () => ({
            start: async () => {}, newSession: async () => 'session-cut', selectSessionModel: async () => null, cancel: async () => {}, stop: async () => {},
            prompt: () => { writeFileSync(join(repo, file), 'export {};\n'); return new Promise<never>(() => {}); },
          }),
        });
        await clock.advanceBy(policy.noSignalMs);
        expect((await turn).endReason).toBe('no_signal');
        return saved(repo).filter((ref) => !known.has(ref)).map((ref) => savedFiles(repo, ref)).join();
      };
      expect(await cutAcp(false, 'asked.ts')).toBe('');
      expect(await cutAcp(true, 'owned.ts')).toBe('owned.ts');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  const saved = (repo: string): string[] => git(repo, ['for-each-ref', '--sort=creatordate', '--format=%(refname)', 'refs/elanous/cut-turn']).split('\n').filter(Boolean);
  const savedFiles = (repo: string, ref: string): string => git(repo, ['show', '--no-renames', '--name-only', '--pretty=format:', ref]);

  const repoOnBranch = (): string => {
    const repo = mkdtempSync(join(tmpdir(), 'hand-turn-'));
    git(repo, ['init', '-b', 'main']);
    git(repo, ['config', 'user.email', 'hand@example.com']);
    git(repo, ['config', 'user.name', 'Hand Bot']);
    for (const f of ['old-1.ts', 'old-2.ts']) writeFileSync(join(repo, f), 'export {};\n');
    git(repo, ['add', '.']); git(repo, ['commit', '-m', 'init']); git(repo, ['checkout', '-q', '-b', 'OP/work']);
    return repo;
  };

  test('Scene 4b: a turn that only deletes files is at work, and what a body writes while it is being stopped is kept', async () => {
    const repo = repoOnBranch();
    try {
      const fake = createFakeClock();
      const { child } = fakeChildProcess();
      Object.assign(child, { kill: () => { queueMicrotask(() => { writeFileSync(join(repo, 'last-words.ts'), 'export {};\n'); child.emit('close', null); }); return true; } });
      const turn = runCodexExec({ cwd: repo, ownFolder: repo, prompt: 'clean up', env: {}, clock: fake.clock, spawn: () => child });
      rmSync(join(repo, 'old-1.ts'));
      await fake.advanceBy(policy.noSignalMs);                     // no output at all, but a file is gone: goes on
      rmSync(join(repo, 'old-2.ts'));
      await fake.advanceBy(policy.noProgressMs);
      await fake.advanceBy(policy.noProgressMs);
      expect(await turn).toMatchObject({ heldMs: policy.noSignalMs + 2 * policy.noProgressMs, endReason: 'no_progress' });
      expect(savedFiles(repo, saved(repo)[0]!)).toBe('last-words.ts\nold-1.ts\nold-2.ts');
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test('Scene 4c: a child that does not close after the kill still ends the turn', async () => {
    const fake = createFakeClock(); const { child } = fakeChildProcess();
    Object.assign(child, { kill: () => true });
    const turn = runClaudeHeadless({ cwd: '/tmp', prompt: 'work', env: {}, clock: fake.clock, checkFileActivity: () => false, spawn: () => child });
    await fake.advanceBy(policy.noSignalMs + policy.stopMs);
    expect(await turn).toMatchObject({ reason: 'timeout', heldMs: policy.noSignalMs, endReason: 'no_signal' });
  });

  test('Scene 4d: the ACP implementer ends although its peer never answers, keeps the work, and says how long it held the seat', async () => {
    const repo = repoOnBranch();
    try {
      const run = (answers: boolean, clock: HandTurnClock) => makeAcpImplementer({
        worktree: repo, ownFolder: true, clock, createAgent: () => ({
          start: async () => {}, newSession: async () => 's', cancel: async () => {}, stop: async () => {},
          gone: async () => { writeFileSync(join(repo, 'late.ts'), 'export {};\n'); },
          prompt: () => answers ? Promise.resolve({ stopReason: 'end_turn' }) : new Promise<never>(() => {}),
        }) as never,
      })('implement').catch((e: unknown) => e);
      const fake = createFakeClock();
      expect(await run(true, fake.clock)).toMatchObject({ heldMs: 0, endReason: 'completed' });
      const cut = run(false, fake.clock);
      await fake.advanceBy(policy.noSignalMs);
      expect(await cut).toMatchObject({ heldMs: policy.noSignalMs, endReason: 'no_signal' });
      expect(savedFiles(repo, saved(repo)[0]!)).toBe('late.ts');
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test('Scene 5 (E1): caller-provided timeoutMs pins the total cap', async () => {
    const t = acpTurn({ timeoutMs: 45 * 60_000 });
    await t.minutes(5); t.say('on it');
    for (let m = 0; m < 50; m += 10) { await t.minutes(10); t.say('working'); }
    expect(await t.turn).toMatchObject({ durationMs: 45 * 60_000, endReason: 'max_timeout', failure: { class: 'timeout' } });
  });

  test('Scene 5b (C1): work that goes on without a pause ends at 90 minutes when the caller says 90', async () => {
    const t = acpTurn({ timeoutMs: 90 * 60_000 });
    for (let m = 0; m < 85; m += 5) { await t.minutes(5); t.say('working'); }
    expect(t.state.cancelled).toBe(0);
    await t.minutes(5);
    expect(await t.turn).toMatchObject({ durationMs: 90 * 60_000, endReason: 'max_timeout', failure: { class: 'timeout' } });
  });

  test('Scene 4e: a peer whose stop never ends does not hold the caller, and the work is kept', async () => {
    const repo = repoOnBranch();
    const never = new Promise<never>(() => {});
    try {
      for (const body of ['implementer', 'hand'] as const) {
        const fake = createFakeClock();
        const agent = { start: async () => {}, newSession: async () => 's', selectSessionModel: async () => null, cancel: async () => {}, stop: () => never,
          prompt: () => { writeFileSync(join(repo, `${body}.ts`), 'export {};\n'); return never; } };
        const cut = body === 'implementer' ? makeAcpImplementer({ worktree: repo, ownFolder: true, clock: fake.clock, createAgent: () => agent as never })('go').catch((e: unknown) => e)
          : runAcpHandTurn({ spec: AGY_ACP_HAND_SPEC, cwd: repo, prompt: 'go', ownFolder: repo, clock: fake.clock, checkFileActivity: () => false, emit: () => {}, createAgent: () => agent as never });
        await fake.advanceBy(policy.noProgressMs + policy.noSignalMs); await fake.advanceBy(policy.stopMs);
        expect(await cut).toMatchObject({ endReason: body === 'implementer' ? 'no_progress' : 'no_signal' });
        expect(saved(repo).map((ref) => savedFiles(repo, ref))).toContain(`${body}.ts`);
        rmSync(join(repo, `${body}.ts`));
      }
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test('Scene 6b: silence is counted from the file\'s own time, not from the look that found it', async () => {
    const repo = repoOnBranch();
    try {
      const start = Date.now(); const fake = createFakeClock(start);
      const turn = runCodexExec({ cwd: repo, ownFolder: repo, prompt: 'work', env: {}, clock: fake.clock, spawn: () => fakeChildProcess().child });
      writeFileSync(join(repo, 'a.ts'), 'export {};\n'); utimesSync(join(repo, 'a.ts'), (start + 60_000) / 1000, (start + 60_000) / 1000);
      await fake.advanceBy(45 * 60_000);                           // looked at 10 min, written at 1 min
      expect(await turn).toMatchObject({ heldMs: 31 * 60_000, endReason: 'no_progress' });
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test('Scene 6c: in the caller\'s own folder file changes count as work and nothing is committed', async () => {
    const repo = repoOnBranch();
    try {
      const fake = createFakeClock(); const head = git(repo, ['rev-parse', 'HEAD']);
      const turn = runAcpHandTurn({ spec: AGY_ACP_HAND_SPEC, cwd: repo, prompt: 'go', watchFiles: true, clock: fake.clock, emit: () => {},
        createAgent: () => ({ start: async () => {}, newSession: async () => 's', selectSessionModel: async () => null, cancel: async () => {}, stop: async () => {}, prompt: () => new Promise<never>(() => {}) }) });
      await fake.advanceBy(0);
      writeFileSync(join(repo, 'somebody.ts'), 'export {};\n'); git(repo, ['add', 'somebody.ts']);
      await fake.advanceBy(policy.noSignalMs + policy.noProgressMs);
      expect(await turn).toMatchObject({ endReason: 'no_progress' });
      const node = makeAcpImplementer({ worktree: repo, clock: fake.clock, createAgent: () => ({ start: async () => {}, newSession: async () => 's', cancel: async () => {}, stop: async () => {}, prompt: () => new Promise<never>(() => {}) }) as never })('go').catch((e: unknown) => e);
      await fake.advanceBy(0); writeFileSync(join(repo, 'else.ts'), 'export {};\n');
      await fake.advanceBy(policy.noSignalMs + policy.noProgressMs);
      expect(await node).toMatchObject({ endReason: 'no_progress' });
      expect(git(repo, ['rev-parse', 'HEAD'])).toBe(head);
      expect(git(repo, ['diff', '--cached', '--name-only'])).toBe('somebody.ts');
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test('Scene 6d: the clock itself refuses to save outside the worktree made for the run, and says why', async () => {
    const repo = repoOnBranch(); const other = repoOnBranch();
    try {
      const head = git(repo, ['rev-parse', 'HEAD']);
      for (const [ownFolder, why] of [[undefined, 'not a folder made for this run'], [other, 'the folder made for this run is not this worktree'], [join(repo, 'sub'), 'the folder made for this run is not this worktree'], [repo, null]] as const) {
        const fake = createFakeClock();
        const handle = startHandTurnClock({ cwd: repo, watchFiles: true, ownFolder, clock: fake.clock, checkFileActivity: () => false, onTimeout: () => {} });
        writeFileSync(join(repo, 'work.ts'), 'export {};\n');
        await fake.advanceBy(policy.noSignalMs);
        expect(handle.keepWork()).toMatchObject(why === null ? { kept: true, ref: expect.stringContaining('refs/elanous/cut-turn/') } : { kept: false, why });
        expect(saved(repo)).toHaveLength(why === null ? 1 : 0);
        expect(git(repo, ['rev-parse', 'HEAD'])).toBe(head);
        if (why !== null) rmSync(join(repo, 'work.ts'));
      }
    } finally { rmSync(repo, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
  });

  test('Scene 6e: newly staged work is saved while the index, file and branch stay as they were', async () => {
    const repo = repoOnBranch();
    try {
      const head = git(repo, ['rev-parse', 'HEAD']); const fake = createFakeClock();
      const turn = runCodexExec({ cwd: repo, ownFolder: repo, prompt: 'work', env: {}, clock: fake.clock, spawn: () => fakeChildProcess().child });
      writeFileSync(join(repo, 'turn.ts'), 'export {};\n');
      writeFileSync(join(repo, 'theirs.ts'), 'one\n'); git(repo, ['add', 'theirs.ts']); writeFileSync(join(repo, 'theirs.ts'), 'two\n');
      const status = git(repo, ['status', '--porcelain']); const index = git(repo, ['ls-files', '--stage']);
      await fake.advanceBy(policy.noSignalMs + policy.noProgressMs); await fake.advanceBy(policy.stopMs);
      expect(await turn).toMatchObject({ endReason: 'no_progress' });
      expect([git(repo, ['rev-parse', 'HEAD']), git(repo, ['status', '--porcelain']), git(repo, ['ls-files', '--stage'])]).toEqual([head, status, index]);
      expect(git(repo, ['show', `${saved(repo)[0]}:turn.ts`])).toBe('export {};');
      const files = savedFiles(repo, saved(repo)[0]!);
      // Newer rule: an owned folder cannot identify who staged a changed file; keep its current worktree content.
      expect(files).toBe('theirs.ts\nturn.ts');
      expect(git(repo, ['show', `${saved(repo)[0]}:theirs.ts`])).toBe('two');
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test('Scene 6: a turn that only changes files is at work', async () => {
    const fake = createFakeClock();
    let changed = true;
    const turn = runCodexExec({ cwd: '/tmp', prompt: 'work', env: {}, clock: fake.clock, checkFileActivity: () => changed, spawn: () => fakeChildProcess().child });
    await fake.advanceBy(policy.noSignalMs); changed = false;
    await fake.advanceBy(policy.noProgressMs);
    expect(await turn).toMatchObject({ heldMs: policy.noSignalMs + policy.noProgressMs, endReason: 'no_progress' });
  });
});
