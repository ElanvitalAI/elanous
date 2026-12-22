// HAND-ADAPTER-ACP (내부 문서 `HAND-CONTRACT` §13) — the ACP hand runner against a
// fake ACP server (sim device · test/fixtures/fake-acp-shape-server.ts) in both protocol
// shapes the pinned SDK knows (v1 · draft v2), with unknown fields everywhere, and with
// each required field dropped (= one `protocol` failure, never a crash or a timeout).
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { AcpHandWire } from '../src/acp/acp-hand-wire';
import { ACP_HAND_PROTOCOL_VERSIONS, runAcpHandTurn } from '../src/acp/acp-hand-runner';
import type { AcpBackendSpec } from '../src/acp/backend-registry';

const SHAPE_SERVER: AcpBackendSpec = {
  id: 'fake-acp-shape', label: 'fake ACP shape server (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-shape-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};

// 근거: 내부 문서 `HAND-CONTRACT` §1d — the sim server answers at once; this bounds a hung sim turn (ms).
const SIM_TURN_MS = 5_000;

type Event = { kind: string; payload: Record<string, unknown> };

async function turn(env: Record<string, string>, versions?: readonly number[]) {
  const events: Event[] = [];
  const result = await runAcpHandTurn({
    spec: SHAPE_SERVER, cwd: process.cwd(), prompt: 'Summarise the README first line', env,
    emit: (kind, payload) => events.push({ kind, payload: payload as Record<string, unknown> }),
    timeoutMs: SIM_TURN_MS, handshakeTimeoutMs: SIM_TURN_MS, ...(versions ? { protocolVersions: versions } : {}),
  });
  return { result, events, kinds: events.map((e) => e.kind) };
}

const TURN_KINDS = ['session.updated', 'turn.started', 'turn.provider_started', 'tool.updated', 'tool.updated', 'plan.updated',
  'message.delta', 'message.delta', 'usage.updated', 'usage.updated', 'turn.terminal'];
const TEXT = 'The README opens with the brand mark.';
const TOKENS = { inputTokens: 1200, outputTokens: 34, totalTokens: 1234 };
// 근거: 내부 문서 `HAND-CONTRACT` §1d usage — the usage_update test/fixtures/fake-acp-shape-server.ts sends (context used / window).
const FAKE_CONTEXT = { used: 4096, size: 200000 };

/** The contract-visible part of a passing turn — identical for both shapes. */
function contractView(events: Event[]) {
  return events.map(({ kind, payload }) => {
    if (kind === 'tool.updated') return { kind, toolCallId: payload.toolCallId, status: payload.status };
    if (kind === 'plan.updated') return { kind, entries: payload.entries };
    if (kind === 'message.delta') return { kind, delta: payload.delta };
    if (kind === 'usage.updated') return { kind, context: payload.context ?? null, tokens: payload.tokens ?? null };
    if (kind === 'turn.terminal') return { kind, status: payload.status, disposition: payload.disposition, stopReason: payload.stopReason };
    return { kind };
  });
}

const EXPECTED_VIEW = [
  { kind: 'session.updated' }, { kind: 'turn.started' }, { kind: 'turn.provider_started' },
  { kind: 'tool.updated', toolCallId: 'call_1', status: 'in_progress' },
  { kind: 'tool.updated', toolCallId: 'call_1', status: 'completed' },
  { kind: 'plan.updated', entries: 2 },
  { kind: 'message.delta', delta: 'The README opens ' },
  { kind: 'message.delta', delta: 'with the brand mark.' },
  { kind: 'usage.updated', context: FAKE_CONTEXT, tokens: null },
  { kind: 'usage.updated', context: null, tokens: TOKENS },
  { kind: 'turn.terminal', status: 'completed', disposition: 'reusable', stopReason: 'end_turn' },
];

describe('fake ACP server — both shapes pass', () => {
  test('the runner offers v2 first, v1 second', () => {
    expect(ACP_HAND_PROTOCOL_VERSIONS).toEqual([2, 1]);
  });

  for (const shape of ['v2', 'v1'] as const) {
    test(`${shape} turn → the 1d event sequence`, async () => {
      const { result, events, kinds } = await turn({ ACP_FAKE_SHAPE: shape });
      expect(result.failure).toBeUndefined();
      expect(result.ok).toBe(true);
      expect(result.protocolVersion).toBe(shape === 'v2' ? 2 : 1);
      expect(result.text).toBe(TEXT);
      expect(result.stopReason).toBe('end_turn');
      expect(result.usage).toEqual(TOKENS);
      expect(result.context).toEqual(FAKE_CONTEXT);
      expect(kinds).toEqual(TURN_KINDS);
      expect(contractView(events)).toEqual(EXPECTED_VIEW);
      expect(events[0]!.payload).toMatchObject({ sessionId: 'fake-shape-session-1', protocolVersion: shape === 'v2' ? 2 : 1 });
    });

    test(`${shape} with unknown fields on every frame → ignored, same events`, async () => {
      const { result, events } = await turn({ ACP_FAKE_SHAPE: shape, ACP_FAKE_EXTRA: '1' });
      expect(result.failure).toBeUndefined();
      expect(result.text).toBe(TEXT);
      expect(contractView(events)).toEqual(EXPECTED_VIEW);
      expect(JSON.stringify(events)).not.toContain('x_future');
    });
  }

  test('a v1 peer that rejects the v2 offer → reconnect offering v1 · same events', async () => {
    const { result, events } = await turn({ ACP_FAKE_SHAPE: 'v1', ACP_FAKE_REFUSE_V2: '1' });
    expect(result.failure).toBeUndefined();
    expect(result.protocolVersion).toBe(1);
    expect(contractView(events)).toEqual(EXPECTED_VIEW);
  });

  test('a v2-only peer when only v1 is offered → protocol failure', async () => {
    const { result, kinds } = await turn({ ACP_FAKE_SHAPE: 'v2' }, [1]);
    expect(result.failure!.class).toBe('protocol');
    expect(kinds).toEqual(['turn.terminal']);
  });
});

describe('a missing required field = one protocol failure (not crash · not timeout)', () => {
  const cases: Array<{ shape: 'v1' | 'v2'; drop: string; message: string; started: boolean }> = [
    { shape: 'v1', drop: 'init.protocolVersion', message: 'initialize result without protocolVersion', started: false },
    { shape: 'v2', drop: 'init.protocolVersion', message: 'initialize result without protocolVersion', started: false },
    { shape: 'v1', drop: 'new.sessionId', message: 'session/new result without sessionId', started: false },
    { shape: 'v2', drop: 'new.sessionId', message: 'session/new result without sessionId', started: false },
    { shape: 'v1', drop: 'update.sessionId', message: 'session/update without sessionId', started: true },
    { shape: 'v2', drop: 'update.sessionId', message: 'session/update without sessionId', started: true },
    { shape: 'v1', drop: 'update.update', message: 'session/update without update', started: true },
    { shape: 'v1', drop: 'update.sessionUpdate', message: 'session/update without sessionUpdate', started: true },
    { shape: 'v2', drop: 'update.sessionUpdate', message: 'session/update without sessionUpdate', started: true },
    { shape: 'v1', drop: 'chunk.content', message: 'session/update agent_message_chunk without content', started: true },
    { shape: 'v2', drop: 'chunk.messageId', message: 'session/update agent_message_chunk without messageId', started: true },
    { shape: 'v1', drop: 'tool.toolCallId', message: 'session/update tool_call without toolCallId', started: true },
    { shape: 'v2', drop: 'tool.toolCallId', message: 'session/update tool_call_update without toolCallId', started: true },
    { shape: 'v1', drop: 'usage.used', message: 'session/update usage_update without used', started: true },
    { shape: 'v2', drop: 'state.state', message: 'session/update state_update without state', started: true },
    { shape: 'v1', drop: 'prompt.stopReason', message: 'session/prompt result without stopReason', started: true },
    { shape: 'v2', drop: 'prompt.messageId', message: 'session/prompt result without messageId', started: true },
    { shape: 'v1', drop: 'rpc.jsonrpc', message: 'frame without jsonrpc', started: true },
    { shape: 'v2', drop: 'rpc.id', message: 'response without id', started: true },
    { shape: 'v1', drop: 'rpc.id', message: 'response without id', started: true },
    { shape: 'v1', drop: 'rpc.result', message: 'without exactly one of result/error', started: true },
  ];
  for (const c of cases) {
    test(`${c.shape} · drop ${c.drop}`, async () => {
      const { result, events, kinds } = await turn({ ACP_FAKE_SHAPE: c.shape, ACP_FAKE_DROP: c.drop });
      await Bun.sleep(50); // the peer's exit must not throw later, into whichever test runs next
      expect(result.ok).toBe(false);
      expect(result.failure!.class).toBe('protocol');
      expect(result.failure!.message).toContain(c.message);
      expect(kinds.filter((k) => k === 'turn.terminal')).toEqual(['turn.terminal']);
      expect(events.at(-1)!.payload).toMatchObject({ status: 'failed', disposition: 'broken', failure: { class: 'protocol' } });
      expect(kinds.includes('turn.started')).toBe(c.started);
    });
  }
});

describe('AcpHandWire (pure)', () => {
  const init = (wire: AcpHandWire, version: number) => {
    wire.outgoing({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: 2 } });
    expect(wire.incoming({ jsonrpc: '2.0', id: 0, result: { protocolVersion: version } })).toEqual({});
  };

  test('v2 idle state_update carries the turn end; omitted stopReason reads as end_turn', () => {
    const wire = new AcpHandWire();
    init(wire, 2);
    expect(wire.version).toBe(2);
    expect(wire.live).toBe(true);
    const idle = { sessionUpdate: 'state_update', state: 'idle', usage: { totalTokens: 3, inputTokens: 2, outputTokens: 1 } };
    expect(wire.incoming({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: idle } }))
      .toEqual({ update: idle, idle: { stopReason: 'end_turn', usage: { totalTokens: 3, inputTokens: 2, outputTokens: 1 } } });
  });

  test('unknown update kinds and unknown methods pass untouched', () => {
    const wire = new AcpHandWire();
    init(wire, 1);
    const future = { sessionUpdate: 'x_future', anything: 1 };
    expect(wire.incoming({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: future } })).toEqual({ update: future });
    expect(wire.incoming({ jsonrpc: '2.0', method: '_vendor/thing', params: {} })).toEqual({});
    expect(wire.incoming({ jsonrpc: '2.0', id: 99, result: {} })).toEqual({});
  });

  test('a non-JSON line and an id-less error answer are violations', () => {
    const wire = new AcpHandWire();
    expect(wire.incoming(undefined)).toEqual({ violation: 'frame is not a JSON object' });
    expect(wire.incoming({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }))
      .toEqual({ violation: 'error response without id: Parse error' });
  });
});
