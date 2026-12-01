import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn } from 'node:child_process';
import {
  CLAUDE_1D_FRAME_MAP,
  ClaudeHandEventAdapter,
  HAND_1D_EVENT_KINDS,
  replayClaudeStreamFixtureFile,
} from '../src/acp/claude-hand-event-adapter.js';
import {
  buildClaudeHandArgs,
  buildClaudeHandEnv,
  runClaudeHandTurn,
} from '../src/acp/claude-hand-runner.js';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Claude Code hand stream-json adapter (HAND-ADAPTER-CLAUDE)', () => {
  test('replays full 1d stream-json fixture and matches every HAND-CONTRACT §1d event kind in order', () => {
    const fixturePath = join(import.meta.dir, 'fixtures', 'claude-stream-json-1d.jsonl');
    const result = replayClaudeStreamFixtureFile(fixturePath, { account: 'third', nowMs: () => 1_796_100_000_000 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.empty).toBe(false);
    expect(result.framesProcessed).toBe(13);

    const kinds = result.events.map((e) => e.kind);
    expect(kinds).toEqual([
      'session.updated',  // system:init
      'turn.started',     // system:status:requesting
      'message.delta',    // stream_event:content_block_delta:text_delta
      'plan.updated',     // stream_event:content_block_start:tool_use(TodoWrite)
      'tool.updated',     // stream_event:content_block_start:tool_use(Bash)
      'request.opened',   // control_request:can_use_tool
      'request.resolved', // control_response
      'command.output',   // user:tool_result(Bash)
      'tool.updated',     // user:tool_result completion
      'usage.updated',    // rate_limit_event
      'usage.updated',    // result.usage
      'turn.terminal',    // result:success
    ]);

    const allowed = new Set<string>(HAND_1D_EVENT_KINDS);
    expect(kinds.every((k) => allowed.has(k))).toBe(true);
    expect(new Set(kinds)).toEqual(allowed);

    const rateLimitUsage = result.events[9]!.payload as Record<string, unknown>;
    expect(rateLimitUsage).toMatchObject({
      hand: 'claude-code',
      source: 'rate_limit_event',
      account: 'third',
      status: 'allowed',
      overage: false,
      resetAt: new Date(1796150400 * 1000).toISOString(),
    });
    expect(result.events.at(-1)?.payload).toMatchObject({
      hand: 'claude-code',
      sessionId: 'sess-claude-1d',
      turnId: 'turn-1',
      status: 'completed',
      disposition: 'reusable',
      stopReason: 'end_turn',
    });
    expect(new Set<string>(Object.values(CLAUDE_1D_FRAME_MAP))).toEqual(allowed);
  });

  test('replays sanitized real live probe recording (own login home, apiKeySource=none) with rate_limit_event -> usage.updated', () => {
    const fixturePath = join(import.meta.dir, 'fixtures', 'claude-stream-json-live-20261201.jsonl');
    const result = replayClaudeStreamFixtureFile(fixturePath, { account: 'default', nowMs: () => 1_796_100_000_000 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Duplicate text in `assistant` after `stream_event` text_delta must NOT emit a second message.delta.
    expect(result.events.map((e) => e.kind)).toEqual([
      'session.updated',
      'turn.started',
      'message.delta',
      'usage.updated', // rate_limit_event
      'usage.updated', // result token usage
      'turn.terminal',
    ]);
    expect(result.events[0]!.payload).toMatchObject({
      sessionId: 'live-20261201',
      apiKeySource: 'none',
      version: '2.1.332',
    });
    expect(result.events[2]!.payload).toMatchObject({ delta: 'OK' });
    expect(result.events[3]!.payload).toMatchObject({
      source: 'rate_limit_event',
      status: 'allowed',
      overage: false,
      windows: { seven_day: { used: 0.24, resetsAt: 1796227200 * 1000, status: 'allowed' } },
      resetAt: new Date(1796227200 * 1000).toISOString(),
    });
    expect(result.events[4]!.payload).toMatchObject({
      source: 'result',
      tokens: { inputTokens: 2, outputTokens: 4, cacheReadTokens: 11837, cacheCreationTokens: 20395 },
    });
    expect(result.events[5]!.payload).toMatchObject({
      status: 'completed',
      disposition: 'reusable',
    });
  });

  test('maps measured rejected/overage rate_limit_event to usage.updated and propagates resetAt to usage_limit failure', () => {
    const events: { kind: string; payload: unknown }[] = [];
    const adapter = new ClaudeHandEventAdapter((kind, payload) => events.push({ kind, payload }), {
      account: 'default',
      nowMs: () => 1_796_100_000_000,
    });
    adapter.frame({ type: 'system', subtype: 'init', session_id: 's-rl' });
    adapter.frame({ type: 'system', subtype: 'status', status: 'requesting', session_id: 's-rl' });
    adapter.frame({
      type: 'rate_limit_event',
      session_id: 's-rl',
      rate_limit_info: {
        status: 'rejected',
        resetsAt: 1796342400,
        rateLimitType: 'seven_day',
        overageStatus: 'allowed',
        overageResetsAt: 1796083200,
        isUsingOverage: true,
        overageInUse: true,
        unifiedWindows: {
          seven_day: { utilization: 1, resetsAt: 1796342400, status: 'rejected', surpassedThreshold: 1 },
        },
      },
    });
    adapter.frame({
      type: 'result',
      subtype: 'error_rate_limit',
      is_error: true,
      session_id: 's-rl',
      result: 'seven_day limit reached',
    });

    const usageEvent = events.find((e) => e.kind === 'usage.updated');
    expect(usageEvent?.payload).toMatchObject({
      source: 'rate_limit_event',
      status: 'rejected',
      overage: true,
      resetAt: new Date(1796342400 * 1000).toISOString(),
    });
    const terminal = events.find((e) => e.kind === 'turn.terminal');
    expect(terminal?.payload).toEqual({
      hand: 'claude-code',
      sessionId: 's-rl',
      turnId: 'turn-1',
      status: 'failed',
      disposition: 'reusable',
      failure: {
        class: 'usage_limit',
        message: 'seven_day limit reached',
        resetAt: new Date(1796342400 * 1000).toISOString(),
      },
    });
  });

  test('enforces §1d terminal statuses, dispositions, and quarantines unclassifiable or missing-resetAt usage_limit', () => {
    const events: { kind: string; payload: unknown }[] = [];
    const adapter = new ClaudeHandEventAdapter((kind, payload) => events.push({ kind, payload }));

    // usage_limit WITHOUT any resetAt -> quarantined as turn.mapping_error
    adapter.frame({ type: 'system', subtype: 'status', status: 'requesting', session_id: 's1' });
    adapter.frame({ type: 'result', subtype: 'error_rate_limit', is_error: true, session_id: 's1', result: 'limit no reset' });
    expect(events.at(-1)).toMatchObject({
      kind: 'turn.mapping_error',
      payload: { reason: 'missing_reset_at' },
    });

    // unclassifiable error -> quarantined as turn.mapping_error (never reusable)
    adapter.frame({ type: 'system', subtype: 'status', status: 'requesting', session_id: 's1' });
    adapter.frame({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 's1', result: 'mystery' });
    expect(events.at(-1)).toMatchObject({
      kind: 'turn.mapping_error',
      payload: { reason: 'unclassifiable_failure' },
    });

    // auth -> broken; policy (max_turns) -> reusable; timeout -> reusable; protocol -> broken; interrupted/cancelled -> reusable
    const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [{ type: 'result', subtype: 'error_auth', is_error: true, api_error_status: 401, result: 'login required' }, { status: 'failed', disposition: 'broken', failure: { class: 'auth', message: 'login required' } }],
      [{ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'max turns' }, { status: 'failed', disposition: 'reusable', failure: { class: 'policy', message: 'max turns' } }],
      [{ type: 'result', subtype: 'error_timeout', is_error: true, result: 'timed out' }, { status: 'failed', disposition: 'reusable', failure: { class: 'timeout', message: 'timed out' } }],
      [{ type: 'result', subtype: 'error_protocol', is_error: true, result: 'bad frame' }, { status: 'failed', disposition: 'broken', failure: { class: 'protocol', message: 'bad frame' } }],
      [{ type: 'result', subtype: 'interrupted', is_error: false }, { status: 'interrupted', disposition: 'reusable' }],
      [{ type: 'result', subtype: 'cancelled', is_error: false }, { status: 'cancelled', disposition: 'reusable' }],
    ];
    for (const [frame, expected] of cases) {
      adapter.frame({ type: 'system', subtype: 'status', status: 'requesting', session_id: 's1' });
      adapter.frame({ ...frame, session_id: 's1' });
      expect(events.at(-1)?.kind).toBe('turn.terminal');
      expect(events.at(-1)?.payload).toMatchObject(expected);
    }

    // unexpected disconnect while active -> failed + crash + broken
    adapter.frame({ type: 'system', subtype: 'status', status: 'requesting', session_id: 's1' });
    adapter.disconnected('eof');
    expect(events.at(-1)).toEqual({
      kind: 'turn.terminal',
      payload: {
        hand: 'claude-code',
        sessionId: 's1',
        turnId: 'turn-9',
        status: 'failed',
        disposition: 'broken',
        failure: { class: 'crash', message: 'eof' },
      },
    });
  });

  test('runner binds CLAUDE_CONFIG_DIR, scrubs paid API keys, handles control_request allow/deny, and captures crash', async () => {
    const env = buildClaudeHandEnv(
      { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-ant-secret', ANTHROPIC_AUTH_TOKEN: 'tok', CLAUDE_CODE_USE_BEDROCK: '1' },
      '/home/u/.claude-third',
    );
    expect(env.CLAUDE_CONFIG_DIR).toBe('/home/u/.claude-third');
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();

    const requestedTurns = 2;
    expect(buildClaudeHandArgs({ prompt: 'hi', interactiveControl: true, maxTurns: requestedTurns })).toEqual([
      '-p', '--verbose', '--output-format', 'stream-json', '--include-partial-messages',
      '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio', '--max-turns', '2',
    ]);

    const writtenToChild: unknown[] = [];
    const fakeSpawn = (() => {
      const proc = new EventEmitter() as ChildProcess;
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      stdin.on('data', (chunk) => {
        for (const line of String(chunk).split('\n').filter(Boolean)) writtenToChild.push(JSON.parse(line));
      });
      (proc as unknown as { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough }).stdin = stdin;
      (proc as unknown as { stdout: PassThrough }).stdout = stdout;
      (proc as unknown as { stderr: PassThrough }).stderr = stderr;

      queueMicrotask(() => {
        stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-run', apiKeySource: 'none' })}\n`);
        stdout.write(`${JSON.stringify({ type: 'system', subtype: 'status', status: 'requesting', session_id: 's-run' })}\n`);
        stdout.write(`${JSON.stringify({ type: 'control_request', session_id: 's-run', request_id: 'r-ok', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'pwd' } } })}\n`);
        stdout.write(`${JSON.stringify({ type: 'control_request', session_id: 's-run', request_id: 'r-deny', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'gh pr merge 1' } } })}\n`);
        stdout.write(`${JSON.stringify({ type: 'rate_limit_event', session_id: 's-run', rate_limit_info: { status: 'allowed', resetsAt: 1796227200, rateLimitType: 'seven_day', isUsingOverage: false, unifiedWindows: { seven_day: { utilization: 0.25, resetsAt: 1796227200, status: 'allowed' } } } })}\n`);
        stdout.write(`${JSON.stringify({ type: 'stream_event', session_id: 's-run', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'DONE' } } })}\n`);
        stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: 's-run', stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 3 } })}\n`);
        stdout.end();
        setTimeout(() => proc.emit('close', 0, null), 10);
      });
      return proc;
    }) as unknown as typeof spawn;

    const receipt = await runClaudeHandTurn({
      prompt: 'check pwd',
      cwd: '/tmp',
      configDir: '/home/u/.claude-third',
      account: 'third',
      interactiveControl: true,
      spawnImpl: fakeSpawn,
      nowMs: () => 1_796_100_000_000,
    });
    expect(receipt.ok).toBe(true);
    expect(receipt.sessionId).toBe('s-run');
    expect(receipt.agentText).toBe('DONE');
    expect(receipt.fuelSample?.windows.seven_day?.used).toBe(0.25);

    const responses = writtenToChild.filter((m) => (m as { type?: string }).type === 'control_response') as Array<{
      response: { request_id: string; response: { behavior: string } };
    }>;
    expect(responses).toHaveLength(2);
    expect(responses[0]!.response).toMatchObject({ request_id: 'r-ok', response: { behavior: 'allow' } });
    expect(responses[1]!.response).toMatchObject({ request_id: 'r-deny', response: { behavior: 'deny' } });
  });

  test('failure & edge paths: missing fixture, malformed JSONL, and empty fixture', () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-1d-fixture-'));
    tmpDirs.push(dir);

    const missing = replayClaudeStreamFixtureFile(join(dir, 'missing.jsonl'));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain('fixture read failed');

    const badPath = join(dir, 'corrupt.jsonl');
    writeFileSync(badPath, '{"type":"system","subtype":"init"}\n{broken-json\n');
    const corrupt = replayClaudeStreamFixtureFile(badPath);
    expect(corrupt.ok).toBe(false);
    if (!corrupt.ok) expect(corrupt.error).toContain('fixture parse failed at line 2');

    const emptyPath = join(dir, 'empty.jsonl');
    writeFileSync(emptyPath, '\n   \n');
    const empty = replayClaudeStreamFixtureFile(emptyPath);
    expect(empty).toEqual({ ok: true, empty: true, framesProcessed: 0, events: [] });
  });
});
