import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCodexExec } from './codex-exec.js';
import { codexMissionModel } from './mission-model.js';
import { resetLlmAccountPackCache } from '../kit/resource-facts/llm-accounts.js';
import { llmAccountsViewYaml } from '../kit/resource-facts/llm-pack.js';
import { catalogRoute } from '../kit/resource-facts/llm-catalog.js';

type Spawn = NonNullable<Parameters<typeof runCodexExec>[0]['spawn']>;

function fakeProcess() {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const writes: Buffer[] = [];
  stdin.on('data', chunk => writes.push(Buffer.from(chunk)));
  Object.assign(child, { stdin, stdout, stderr, kill: () => { child.emit('close', null); return true; } });
  const calls: Array<{ command: string; args: string[]; options: Parameters<Spawn>[2] }> = [];
  const spawn: Spawn = (command, args, options) => { calls.push({ command, args, options }); return child; };
  return { child, stdin, stdout, writes, calls, spawn };
}

describe('runCodexExec resumable turns', () => {
  it('starts a JSONL exec session and resumes the same thread for follow-up', async () => {
    const first = fakeProcess();
    const firstRun = runCodexExec({ cwd: '/tmp/worktree', prompt: 'first question', env: { HOME: '/tmp/home' }, spawn: first.spawn });
    expect(first.calls).toEqual([{
      command: 'codex',
      args: ['exec', '--json', '--skip-git-repo-check', '--approve-for-me', '-'],
      options: { cwd: '/tmp/worktree', env: { HOME: '/tmp/home' }, stdio: ['pipe', 'pipe', 'pipe'] },
    }]);
    const asked = Buffer.concat(first.writes).toString();
    expect(asked).toEndWith('\n\nfirst question');
    // a refused write is retried through the reviewer, not reported as a block (12-22: terra stopped at `bun install` 7 of 7)
    expect(asked).toContain('require_escalated');
    first.stdout.write('{"type":"thread.started","thread_id":"thread-123"}\n{"type":"turn.started","turn_id":"turn-1"}\n{"type":"item.completed","item":{"type":"agent_message","text":"initial draft"}}\n{"type":"turn.completed","turn_id":"turn-1"}\n');
    first.child.emit('close', 0);
    expect(await firstRun).toEqual({
      ok: true, reason: 'success', exitCode: 0, sessionId: 'thread-123', result: 'initial draft', numTurns: 1, malformedLines: 0,
      heldMs: expect.any(Number), endReason: 'completed',
    });

    const follow = fakeProcess();
    const followRun = runCodexExec({ cwd: '/tmp/worktree', prompt: 'follow-up', resumeSessionId: 'thread-123', env: { HOME: '/tmp/home' }, spawn: follow.spawn });
    expect(follow.calls[0]?.args).toEqual([
      'exec', 'resume', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="workspace-write"', '-c', 'approval_policy="never"', 'thread-123', '-',
    ]);
    expect(Buffer.concat(follow.writes).toString()).toBe('follow-up');
    follow.stdout.write('{"type":"thread.started","thread_id":"thread-123"}\n{"type":"turn.started","turn_id":"turn-2"}\n{"type":"item.completed","item":{"type":"agent_message","text":"revised result"}}\n{"type":"turn.completed","turn_id":"turn-2"}\n');
    follow.child.emit('close', 0);
    expect(await followRun).toMatchObject({ ok: true, reason: 'success', sessionId: 'thread-123', result: 'revised result', numTurns: 1 });
  });

  it('fails closed if an initial exec completes without a thread id', async () => {
    const f = fakeProcess();
    const running = runCodexExec({ cwd: '/tmp/worktree', prompt: 'question', env: {}, spawn: f.spawn });
    f.stdout.write('{"type":"item.completed","item":{"type":"agent_message","text":"answer"}}\n{"type":"turn.completed"}\n');
    f.child.emit('close', 0);
    expect(await running).toMatchObject({ ok: false, reason: 'no-session', result: 'answer' });
  });

  it('preserves a different thread.started id from a resume stream so the driver can reject it', async () => {
    const f = fakeProcess();
    const running = runCodexExec({ cwd: '/tmp/worktree', prompt: 'follow-up', resumeSessionId: 'thread-123', env: {}, spawn: f.spawn });
    f.stdout.write('{"type":"thread.started","thread_id":"thread-other"}\n{"type":"item.completed","item":{"type":"agent_message","text":"answer"}}\n{"type":"turn.completed"}\n');
    f.child.emit('close', 0);
    expect(await running).toMatchObject({ ok: true, sessionId: 'thread-other', result: 'answer' });
  });

  it('fails closed if a resume stream completes without a thread id', async () => {
    const f = fakeProcess();
    const running = runCodexExec({ cwd: '/tmp/worktree', prompt: 'follow-up', resumeSessionId: 'thread-123', env: {}, spawn: f.spawn });
    f.stdout.write('{"type":"item.completed","item":{"type":"agent_message","text":"answer"}}\n{"type":"turn.completed"}\n');
    f.child.emit('close', 0);
    expect(await running).toMatchObject({ ok: false, reason: 'no-session', sessionId: null, result: 'answer' });
  });
});

describe('CODEX-MISSION-RUNS-ITS-MODEL — the chosen model reaches the CLI, and another one answering ends the run', () => {
  const run = async (model: string, answered: string, resumeSessionId?: string) => {
    const home = mkdtempSync(join(tmpdir(), 'codex-model-'));
    const day = join(home, 'sessions/2026/12/22');
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, 'rollout-2026-12-22T10-00-00-t1.jsonl'), JSON.stringify({ type: 'turn_context', payload: { model: answered } }) + '\n');
    const f = fakeProcess();
    let killed = 0;
    const kill = f.child.kill.bind(f.child);
    f.child.kill = () => { killed++; return kill(); };
    try {
      const running = runCodexExec({ cwd: '/tmp/worktree', prompt: 'q', model, env: { CODEX_HOME: home }, spawn: f.spawn, ...(resumeSessionId ? { resumeSessionId } : {}) });
      f.stdout.write('{"type":"thread.started","thread_id":"t1"}\n{"type":"item.completed","item":{"type":"agent_message","text":"done"}}\n');
      await new Promise(r => setImmediate(r));
      if (!killed) { f.stdout.write('{"type":"turn.completed"}\n'); f.child.emit('close', 0); }
      return { result: await running, args: f.calls[0]!.args, killed };
    } finally { rmSync(home, { recursive: true, force: true }); }
  };

  it('a new run and its resume both name the model', async () => {
    for (const resume of [undefined, 't1']) {
      const r = await run('gpt-6.1-terra', 'gpt-6.1-terra', resume);
      expect(r.args.slice(0, 3)).toEqual(['exec', '-m', 'gpt-6.1-terra']);
      expect(r.result).toMatchObject({ ok: true, answeredModel: 'gpt-6.1-terra' });
    }
  });

  it('the CLI worked on another model: stopped at its first item, never a success', async () => {
    const r = await run('gpt-6.1-terra', 'gpt-6-astra');
    expect(r.killed).toBe(1);
    expect(r.result).toMatchObject({ ok: false, reason: 'wrong-model', answeredModel: 'gpt-6-astra' });
  });

  it('nobody named a model: the policy names the one of its own accounts, a person\'s own login keeps the CLI\'s', () => {
    for (const account of ['team', 'third']) expect(codexMissionModel(account)).toBe(catalogRoute(`terra-${account}`).modelId);
    for (const account of [null, undefined, 'default']) expect(codexMissionModel(account)).toBeUndefined();
  });
});

describe('CODEX-NEAR-FULL-GETS-SHORT-WORK: a one-shot codex turn at its account\'s line', () => {
  /** One turn on `account`; its session file says these used percents, one per finished step. */
  async function turn(account: string | undefined, used: number[], others: string[] = [], resumeSessionId?: string) {
    const home = mkdtempSync(join(tmpdir(), 'codex-exec-line-')), pack = process.env.LLM_ACCOUNT_POLICY_PACK;
    try {
      // the shipped lines: 95 % for team, 85 % for default
      writeFileSync(join(home, 'pack.yaml'), llmAccountsViewYaml()); process.env.LLM_ACCOUNT_POLICY_PACK = join(home, 'pack.yaml'); resetLlmAccountPackCache();
      const file = join(home, 'sessions', '2026', 'rollout-t1.jsonl'); mkdirSync(join(file, '..'), { recursive: true });
      const f = fakeProcess();
      const homePorts = {
        accounts: () => ['team', 'default', ...others].map(a => ({ account: a, homes: [join(home, a)], credits: a === 'default' })),
        pace: () => ({}), hasLogin: () => true, owner: () => true, home: () => home,
      };
      const running = runCodexExec({ cwd: home, prompt: 'work', env: { CODEX_HOME: home, ...(account ? { ELANOUS_CODEX_ACCOUNT: account } : {}) }, spawn: f.spawn, homePorts, resumeSessionId });
      // a resumed turn: this CLI does not name its session again
      if (!resumeSessionId) f.stdout.write('{"type":"thread.started","thread_id":"t1"}\n');
      let steps = 0; f.child.on('close', () => { steps = -steps; });
      for (const used_percent of used) {
        if (steps < 0) break;
        steps++;
        writeFileSync(file, `${JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent }, secondary: null } } })}\n`, { flag: 'a' });
        f.stdout.write('{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"step"}}\n');
        await new Promise(done => setImmediate(done));
      }
      if (steps > 0) { f.stdout.write('{"type":"turn.completed"}\n'); f.child.emit('close', 0); }
      const end = await running;
      return { reason: end.reason, steps: Math.abs(steps), ...(end.atLine ? { next: end.atLine.next, why: end.atLine.why } : {}) };
    } finally {
      if (pack === undefined) delete process.env.LLM_ACCOUNT_POLICY_PACK; else process.env.LLM_ACCOUNT_POLICY_PACK = pack;
      resetLlmAccountPackCache(); rmSync(home, { recursive: true, force: true });
    }
  }
  it('ends there, so the server never bills credits for the rest', async () => {
    expect(await turn('team', [94, 95, 99], ['third'])).toMatchObject({ reason: 'account-at-line', steps: 2 });
    expect(await turn('default', [84, 85, 99])).toMatchObject({ reason: 'account-at-line', steps: 2 });
  });
  it('ends there in a resumed turn too, although the CLI does not name the session', async () => {
    expect(await turn('team', [94, 95, 99], ['third'], 't1')).toMatchObject({ reason: 'account-at-line', steps: 2, next: 'third' });
  });
  it('says why, and who can go on: never the account that may bill credits', async () => {
    const taken = await turn('team', [96], ['third']);
    expect(taken.next).toBe('third');
    expect(taken.why).toContain('team is at 96% (line 95%)');
    expect((await turn('team', [96])).next).toBeNull();
  });
  it('watches the resumed session before a thread.started event', async () => {
    expect(await turn('team', [95, 99], [], 't1')).toMatchObject({ reason: 'account-at-line', steps: 1 });
  });
  it('goes on below the line, and where nobody named an account', async () => {
    expect(await turn('team', [90, 94])).toEqual({ reason: 'success', steps: 2 });
    expect(await turn(undefined, [99])).toEqual({ reason: 'success', steps: 1 });
  });
});
