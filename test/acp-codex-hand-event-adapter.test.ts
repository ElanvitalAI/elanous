import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  attachCodexHandEventAdapter,
  CODEX_1D_NOTIFICATION_MAP,
  CodexHandEventAdapter,
  HAND_1D_EVENT_KINDS,
  replayCodexFixtureFile,
  type CodexAppServerEventSource,
} from '../src/acp/codex-hand-event-adapter.js';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('Codex hand stream fixture', () => {
  test('maps ordered 1d-style turn, tools, plan, request and usage', () => {
    const events: { kind: string; payload: unknown }[] = [];
    const adapter = new CodexHandEventAdapter((kind, payload) => events.push({ kind, payload }));
    const threadId = 'thread-1';
    const turn = { id: 'turn-1', status: 'inProgress' };
    adapter.notification('thread/started', { thread: { id: threadId } });
    adapter.notification('turn/started', { threadId, turn });
    adapter.notification('item/agentMessage/delta', { threadId, turnId: turn.id, itemId: 'm1', delta: 'hello' });
    adapter.notification('item/started', { threadId, turnId: turn.id, item: { type: 'agentMessage', id: 'm1' } });
    adapter.notification('item/started', { threadId, turnId: turn.id, item: { type: 'commandExecution', id: 'c1', command: 'pwd' } });
    adapter.notification('item/commandExecution/outputDelta', { threadId, turnId: turn.id, itemId: 'c1', delta: '/tmp' });
    adapter.requestOpened(42, 'item/commandExecution/requestApproval', { threadId, turnId: turn.id, itemId: 'c1' });
    adapter.requestResolved(42, 'item/commandExecution/requestApproval', { decision: 'accept' });
    adapter.notification('item/completed', { threadId, turnId: turn.id, item: { type: 'commandExecution', id: 'c1' } });
    adapter.notification('turn/plan/updated', { threadId, turnId: turn.id, plan: [] });
    adapter.notification('thread/tokenUsage/updated', { threadId, turnId: turn.id, tokenUsage: { total: { inputTokens: 3, outputTokens: 2 } } });
    adapter.notification('turn/completed', { threadId, turn: { id: turn.id, status: 'completed' } });
    expect(events.map(e => e.kind)).toEqual(['session.updated', 'turn.started', 'message.delta', 'tool.updated', 'command.output', 'request.opened', 'request.resolved', 'tool.updated', 'plan.updated', 'usage.updated', 'turn.terminal']);
    expect(events.at(-1)?.payload).toEqual({ threadId, turnId: turn.id, status: 'completed', disposition: 'reusable' });
    expect(events[5]?.payload).toMatchObject({ id: 42 });
    expect(events[6]?.payload).toMatchObject({ id: 42, response: { decision: 'accept' } });
  });

  test('isolates turns, ignores duplicates and malformed/unknown input', () => {
    const events: { kind: string; payload: unknown }[] = [];
    const adapter = new CodexHandEventAdapter((kind, payload) => events.push({ kind, payload }));
    adapter.notification('turn/started', { threadId: 'a', turn: { id: '1' } });
    adapter.notification('turn/started', { threadId: 'b', turn: { id: '2' } });
    adapter.notification('turn/completed', { threadId: 'a', turn: { id: 'wrong', status: 'completed' } });
    adapter.notification('turn/completed', { threadId: 'a', turn: { id: '1', status: 'interrupted' } });
    adapter.notification('turn/completed', { threadId: 'a', turn: { id: '1', status: 'interrupted' } });
    adapter.notification('turn/completed', null);
    adapter.notification('unknown', {});
    adapter.disconnected();
    adapter.disconnected();
    expect(events.filter(e => e.kind === 'turn.terminal').map(e => e.payload)).toEqual([
      { threadId: 'a', turnId: '1', status: 'interrupted', disposition: 'reusable' },
      { threadId: 'b', turnId: '2', status: 'failed', disposition: 'broken', failure: { class: 'crash' } },
    ]);
  });

  test('quarantines unclassifiable failures without a terminal receipt or reusable disposition', () => {
    const events: { kind: string; payload: unknown }[] = [];
    const adapter = new CodexHandEventAdapter((kind, payload) => events.push({ kind, payload }));
    const params = { threadId: 't', turn: { id: '1', status: 'failed', error: { message: 'limit', detail: { original: true } } } };
    adapter.notification('turn/started', { threadId: 't', turn: { id: '1' } });
    adapter.notification('turn/completed', params);
    adapter.notification('turn/completed', params);
    adapter.disconnected();
    expect(events.filter(e => e.kind === 'turn.terminal')).toEqual([]);
    expect(events.filter(e => e.kind === 'turn.mapping_error')).toEqual([{
      kind: 'turn.mapping_error',
      payload: { threadId: 't', turnId: '1', reason: 'unclassifiable_failure', method: 'turn/completed', params },
    }]);
  });

  test('replays full 1d JSONL fixture file and matches every HAND-CONTRACT §1d event row', () => {
    const fixturePath = join(import.meta.dir, 'fixtures', 'codex-app-server-1d.jsonl');
    const result = replayCodexFixtureFile(fixturePath);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.empty).toBe(false);
    expect(result.framesProcessed).toBe(22);

    const kinds = result.events.map((e) => e.kind);
    expect(kinds).toEqual([
      'session.updated', // thread/started
      'session.updated', // thread/status/changed
      'turn.started',    // turn/started
      'message.delta',   // item/agentMessage/delta
      'tool.updated',    // item/started commandExecution (agentMessage filtered out)
      'command.output',  // item/commandExecution/outputDelta
      'request.opened',  // item/commandExecution/requestApproval
      'request.resolved',
      'tool.updated',    // item/completed commandExecution
      'tool.updated',    // item/fileChange/outputDelta
      'request.opened',  // item/fileChange/requestApproval
      'request.resolved',
      'request.opened',  // item/permissions/requestApproval
      'request.resolved',
      'request.opened',  // item/tool/requestUserInput
      'request.resolved',
      'plan.updated',    // turn/plan/updated
      'plan.updated',    // item/plan/delta
      'usage.updated',   // thread/tokenUsage/updated
      'usage.updated',   // account/rateLimits/updated
      'turn.terminal',   // turn/completed
    ]);

    // Every emitted kind is inside the closed HAND-CONTRACT §1d event vocabulary and covers all 10 kinds.
    const allowed = new Set<string>(HAND_1D_EVENT_KINDS);
    expect(kinds.every((k) => allowed.has(k))).toBe(true);
    expect(new Set(kinds)).toEqual(allowed);
  });

  test('maps structured §1d terminal statuses & failure classes, and quarantines usage_limit missing resetAt', () => {
    const events: { kind: string; payload: unknown }[] = [];
    const adapter = new CodexHandEventAdapter((kind, payload) => events.push({ kind, payload }));

    // cancelled -> reusable
    adapter.notification('turn/started', { threadId: 't1', turn: { id: 'c1' } });
    adapter.notification('turn/completed', { threadId: 't1', turn: { id: 'c1', status: 'cancelled' } });

    // structured usage_limit WITH resetAt -> turn.terminal (reusable)
    adapter.notification('turn/started', { threadId: 't2', turn: { id: 'u1' } });
    adapter.notification('turn/completed', {
      threadId: 't2',
      turn: {
        id: 'u1',
        status: 'failed',
        error: { codexErrorInfo: 'usageLimitExceeded', message: '5h window exhausted', resetAt: '2026-12-01T08:00:00.000Z' },
      },
    });

    // structured usage_limit WITHOUT resetAt -> quarantined as turn.mapping_error (missing_reset_at)
    const missingResetParams = {
      threadId: 't3',
      turn: { id: 'u2', status: 'failed', error: { codexErrorInfo: 'usageLimitExceeded', message: 'limit without reset' } },
    };
    adapter.notification('turn/started', { threadId: 't3', turn: { id: 'u2' } });
    adapter.notification('turn/completed', missingResetParams);

    // structured auth failure -> broken; timeout & policy -> reusable; protocol -> broken
    for (const [id, cls, expectedDisp] of [
      ['f-auth', 'auth', 'broken'],
      ['f-timeout', 'timeout', 'reusable'],
      ['f-policy', 'policy', 'reusable'],
      ['f-proto', 'protocol', 'broken'],
    ] as const) {
      adapter.notification('turn/started', { threadId: id, turn: { id } });
      adapter.notification('turn/completed', { threadId: id, turn: { id, status: 'failed', error: { class: cls, message: `${cls} err` } } });
      const last = events.at(-1);
      expect(last).toEqual({
        kind: 'turn.terminal',
        payload: { threadId: id, turnId: id, status: 'failed', disposition: expectedDisp, failure: { class: cls, message: `${cls} err` } },
      });
    }

    expect(events.filter((e) => e.kind === 'turn.terminal' && (e.payload as { turnId?: string }).turnId === 'c1')).toEqual([
      { kind: 'turn.terminal', payload: { threadId: 't1', turnId: 'c1', status: 'cancelled', disposition: 'reusable' } },
    ]);
    expect(events.filter((e) => e.kind === 'turn.terminal' && (e.payload as { turnId?: string }).turnId === 'u1')).toEqual([
      {
        kind: 'turn.terminal',
        payload: {
          threadId: 't2',
          turnId: 'u1',
          status: 'failed',
          disposition: 'reusable',
          failure: { class: 'usage_limit', message: '5h window exhausted', resetAt: '2026-12-01T08:00:00.000Z' },
        },
      },
    ]);
    expect(events.filter((e) => e.kind === 'turn.mapping_error')).toEqual([
      {
        kind: 'turn.mapping_error',
        payload: { threadId: 't3', turnId: 'u2', reason: 'missing_reset_at', method: 'turn/completed', params: missingResetParams },
      },
    ]);
  });

  test('attaches cleanly to existing CodexAppServerClient listener interface with zero new JSON-RPC client', () => {
    const notifHandlers = new Map<string, Set<(params: unknown) => void>>();
    const exitHandlers = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();
    const fakeExistingClient: CodexAppServerEventSource = {
      onNotification(method, cb) {
        let set = notifHandlers.get(method);
        if (!set) { set = new Set(); notifHandlers.set(method, set); }
        set.add(cb);
        return () => { set?.delete(cb); };
      },
      onExit(cb) {
        exitHandlers.add(cb);
        return () => { exitHandlers.delete(cb); };
      },
    };
    const emitted: { kind: string; payload: unknown }[] = [];
    const { dispose } = attachCodexHandEventAdapter(fakeExistingClient, (kind, payload) => emitted.push({ kind, payload }));

    for (const method of Object.keys(CODEX_1D_NOTIFICATION_MAP)) {
      expect(notifHandlers.get(method)?.size).toBe(1);
    }
    for (const cb of notifHandlers.get('turn/started') ?? []) cb({ threadId: 'th-1', turn: { id: 'tr-1' } });
    for (const cb of exitHandlers) cb(1, 'SIGTERM');
    expect(emitted).toEqual([
      { kind: 'turn.started', payload: { method: 'turn/started', params: { threadId: 'th-1', turn: { id: 'tr-1' } } } },
      { kind: 'turn.terminal', payload: { threadId: 'th-1', turnId: 'tr-1', status: 'failed', disposition: 'broken', failure: { class: 'crash' } } },
    ]);

    dispose();
    expect(exitHandlers.size).toBe(0);

    // Structural verification: adapter introduces 0 new JSON-RPC clients or transport primitives.
    const adapterSource = readFileSync(join(import.meta.dir, '..', 'src', 'acp', 'codex-hand-event-adapter.ts'), 'utf8');
    expect(adapterSource).not.toMatch(/jsonrpc|child_process|Bun\.spawn|node:net|WebSocket|createInterface/i);
  });

  test('failure & edge paths: fixture read failure, malformed JSONL, and empty fixture', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-1d-fixture-'));
    tmpDirs.push(dir);

    // Required failure path: fixture read failure injection -> explicit ok:false failure observed.
    const missing = replayCodexFixtureFile(join(dir, 'does-not-exist.jsonl'));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain('fixture read failed');

    // Malformed JSONL fixture -> explicit ok:false parse failure observed.
    const badPath = join(dir, 'corrupt.jsonl');
    writeFileSync(badPath, '{"type":"notification","method":"turn/started","params":{}}\n{not-valid-json\n');
    const corrupt = replayCodexFixtureFile(badPath);
    expect(corrupt.ok).toBe(false);
    if (!corrupt.ok) expect(corrupt.error).toContain('fixture parse failed at line 2');

    // Edge failure path: empty fixture -> explicit empty result observed.
    const emptyPath = join(dir, 'empty.jsonl');
    writeFileSync(emptyPath, '\n   \n');
    const empty = replayCodexFixtureFile(emptyPath);
    expect(empty).toEqual({ ok: true, empty: true, framesProcessed: 0, events: [] });
  });
});
