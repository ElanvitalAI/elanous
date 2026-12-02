// CLI-HOOK-STATE: Claude hooks (Stop · Notification · PreToolUse) + Codex notify → els structured state events.
import { describe, expect, test } from 'bun:test';
import type { AgentEventFrame } from '../agent-events/protocol.js';
import { decodeEventLine, encodeEventFrame } from './agent-events.js';
import {
  buildClaudeHookSettings,
  buildCodexNotifyConfig,
  emitCliHookState,
  parseClaudeHookPayload,
  parseCodexNotifyPayload,
  resolvePaneAgentStatus,
} from './cli-hook-state.js';

describe('CLI-HOOK-STATE: Claude hooks & Codex notify → els structured state', () => {
  test('maps Claude Stop, Notification (permission_prompt & idle_prompt), and PreToolUse into canonical SeatState', () => {
    const stop = parseClaudeHookPayload(JSON.stringify({ hook_event_name: 'Stop', stop_reason: 'end_turn' }));
    expect(stop).toEqual({
      source: 'claude',
      hookName: 'Stop',
      agentState: 'done',
      seatState: 'IDLE',
      detail: 'end_turn',
    });

    const perm = parseClaudeHookPayload({
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
      message: 'Claude needs your permission to use Bash',
    });
    expect(perm).toMatchObject({
      source: 'claude',
      agentState: 'waiting-input',
      seatState: 'WAITING_APPROVAL',
      reason: 'APPROVAL_PENDING',
    });

    const idle = parseClaudeHookPayload({
      hook_event_name: 'Notification',
      notification_type: 'idle_prompt',
      message: 'Claude is waiting for your input',
    });
    expect(idle).toMatchObject({
      source: 'claude',
      agentState: 'waiting-input',
      seatState: 'WAITING_REPLY',
      reason: 'HUMAN_DECISION',
    });

    const working = parseClaudeHookPayload({
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
    });
    expect(working).toEqual({
      source: 'claude',
      hookName: 'PreToolUse',
      agentState: 'working',
      seatState: 'WORKING',
      detail: 'Edit',
    });
  });

  test('maps Codex notify (agent-turn-complete, approval-requested, turn-started, turn-failed) into canonical SeatState', () => {
    const done = parseCodexNotifyPayload(JSON.stringify({
      type: 'agent-turn-complete',
      'last-assistant-message': 'Tests passed cleanly.',
    }));
    expect(done).toEqual({
      source: 'codex',
      hookName: 'agent-turn-complete',
      agentState: 'done',
      seatState: 'IDLE',
      detail: 'Tests passed cleanly.',
    });

    const approval = parseCodexNotifyPayload({
      type: 'exec-approval-request',
      command: 'git commit -m "feat"',
    });
    expect(approval).toMatchObject({
      source: 'codex',
      agentState: 'waiting-input',
      seatState: 'WAITING_APPROVAL',
      reason: 'APPROVAL_PENDING',
    });

    const started = parseCodexNotifyPayload({ type: 'turn-started', 'turn-id': 't-99' });
    expect(started).toMatchObject({ source: 'codex', agentState: 'working', seatState: 'WORKING' });

    const failed = parseCodexNotifyPayload({ type: 'turn-failed', error: 'rate limit' });
    expect(failed).toMatchObject({
      source: 'codex',
      agentState: 'blocked',
      seatState: 'BLOCKED',
      reason: 'PROVIDER_ERROR',
    });
  });

  test('emits valid els AgentEventFrames over ELANOUS_EVENT_SOCKET and redacts secrets so decodeEventLine accepts them', async () => {
    const frames: AgentEventFrame[] = [];
    const secret = 'sk-or-v1-abcdef0123456789abcdef0123456789';
    const res = await emitCliHookState({
      source: 'claude',
      payload: {
        hook_event_name: 'Notification',
        notification_type: 'permission_prompt',
        message: `Run command with token=${secret}`,
      },
      env: {
        ELANOUS_EVENT_SOCKET: '/tmp/els-test.sock',
        ELANOUS_EVENT_WS: 'TC',
        ELANOUS_EVENT_PANE: 'p-claude-1',
      },
      emitterOpts: {
        now: () => 1_700_000_000_000,
        send: async (_socket, frame) => { frames.push(frame); return { exitCode: 0, message: 'ok' }; },
      },
    });

    expect(res.emitted).toBe(true);
    expect(frames).toHaveLength(1);
    const encoded = encodeEventFrame(frames[0]!);
    expect(encoded).not.toContain(secret);
    const decoded = decodeEventLine(encoded);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.frame.pane).toBe('p-claude-1');
      expect(decoded.frame.event).toMatchObject({
        kind: 'state',
        state: 'waiting-input',
        code: 'WAITING_APPROVAL',
        reason: 'APPROVAL_PENDING',
      });
    }

    // Outside an els pane (no socket env): fail-soft without throwing.
    const outside = await emitCliHookState({
      source: 'codex',
      payload: { type: 'agent-turn-complete' },
      env: {},
    });
    expect(outside.emitted).toBe(false);
    expect(outside.parsed?.seatState).toBe('IDLE');
  });

  test('structured hook state overrides screen-scraped guesses and falls back when stale or absent', () => {
    const now = 1_700_000_060_000;
    const ttl = 30_000; // 출처: CLI-HOOK-STATE — test staleness window for structured hook vs screen fallback
    // Hook says WAITING_APPROVAL while screen heuristic guessed 'busy' → hook wins ('asking').
    expect(resolvePaneAgentStatus({
      hookState: { seatState: 'WAITING_APPROVAL', agentState: 'waiting-input', atMs: now - 5_000 },
      screenFallback: 'busy',
      nowMs: now,
      maxHookAgeMs: ttl,
    })).toEqual({ status: 'asking', source: 'hook' });

    // Stale hook falls back to screen heuristic.
    expect(resolvePaneAgentStatus({
      hookState: { seatState: 'WAITING_APPROVAL', agentState: 'waiting-input', atMs: now - ttl * 2 },
      screenFallback: 'idle',
      nowMs: now,
      maxHookAgeMs: ttl,
    })).toEqual({ status: 'idle', source: 'screen' });

    // Absent hook falls back to screen heuristic; exited pane always wins.
    expect(resolvePaneAgentStatus({ screenFallback: 'busy' })).toEqual({ status: 'busy', source: 'screen' });
    expect(resolvePaneAgentStatus({
      hookState: { seatState: 'WORKING', agentState: 'working', atMs: now },
      screenFallback: 'busy',
      exited: true,
    })).toEqual({ status: 'exited', source: 'exited' });
  });

  test('generates Claude settings.json hooks and Codex config.toml notify argv', () => {
    const claudeCfg = buildClaudeHookSettings('/usr/local/bin/eln');
    expect(claudeCfg.hooks.Stop[0]!.hooks[0]!.command).toBe('/usr/local/bin/eln els hook-state --source claude');
    expect(claudeCfg.hooks.Notification[0]!.hooks[0]!.command).toBe('/usr/local/bin/eln els hook-state --source claude');
    expect(buildCodexNotifyConfig('/usr/local/bin/eln')).toEqual({
      notify: ['/usr/local/bin/eln', 'els', 'hook-state', '--source', 'codex'],
    });
  });
});
