// HAND-CONTRACT-SPEC unit test suite:
// - 4 terminal statuses × 2 dispositions (8 synthetic start → delta → request → terminal streams) pass
// - usage_limit without resetAt is rejected for both dispositions; valid ISO resetAt passes
// - lifecycle ordering & malformed streams fail closed
// - graphs/hands/hand.schema.json validates capability declarations without provider-name branching
// - real AcpHandEventAdapter emitted events satisfy validateHandTurn
import { describe, expect, test } from 'bun:test';
import { AcpHandEventAdapter } from '../../acp/acp-hand-event-adapter.js';
import {
  HAND_EVENT_TYPES,
  HAND_FAILURE_CLASSES,
  HAND_TERMINAL_DISPOSITIONS,
  HAND_TERMINAL_STATUSES,
  checkHandTurn,
  handDeclarationErrors,
  isIsoTimestamp,
  parseHandDeclaration,
  supportsHandCapability,
  validateHandDeclaration,
  validateHandEvent,
  validateHandTurn,
  type HandEvent,
} from './index.js';

const BASE_PREFIX: readonly HandEvent[] = [
  { type: 'turn.started', turnId: 't-1' },
  { type: 'message.delta', delta: 'working on patch' },
  { type: 'request.opened', requestId: 'req-1', kind: 'execute', title: 'run unit test' },
];

describe('HAND-CONTRACT-SPEC · 4 terminal statuses × 2 dispositions matrix (8 synthetic streams)', () => {
  for (const status of HAND_TERMINAL_STATUSES) {
    for (const disposition of HAND_TERMINAL_DISPOSITIONS) {
      test(`passes start → delta → request → terminal (${status} / ${disposition})`, () => {
        const terminal: HandEvent = status === 'failed'
          ? { type: 'turn.terminal', status, disposition, failure: { class: 'crash', message: 'synthetic crash' } }
          : { type: 'turn.terminal', status, disposition };
        const stream = [...BASE_PREFIX, terminal];
        expect(() => validateHandTurn(stream)).not.toThrow();
        const checked = checkHandTurn(stream);
        expect(checked.ok).toBe(true);
        if (checked.ok) {
          expect(checked.value.status).toBe(status);
          expect(checked.value.disposition).toBe(disposition);
        }
      });
    }
  }
});

describe('HAND-CONTRACT-SPEC · usage_limit resetAt enforcement', () => {
  for (const disposition of HAND_TERMINAL_DISPOSITIONS) {
    test(`rejects usage_limit without resetAt (${disposition}) and accepts valid ISO resetAt`, () => {
      const missingReset: HandEvent = {
        type: 'turn.terminal',
        status: 'failed',
        disposition,
        failure: { class: 'usage_limit', message: 'five hour window reached' },
      };
      expect(() => validateHandTurn([...BASE_PREFIX, missingReset])).toThrow('resetAt');
      const rejected = checkHandTurn([...BASE_PREFIX, missingReset]);
      expect(rejected.ok).toBe(false);

      for (const badReset of ['', 'soon', '2030-02-30T02:00:00Z', '2030-13-01T02:00:00Z', '2030-01-01']) {
        const badTerminal = {
          type: 'turn.terminal',
          status: 'failed',
          disposition,
          failure: { class: 'usage_limit', resetAt: badReset },
        };
        expect(() => validateHandEvent(badTerminal)).toThrow('resetAt');
      }

      const withReset: HandEvent = {
        type: 'turn.terminal',
        status: 'failed',
        disposition,
        failure: { class: 'usage_limit', message: 'five hour window reached', resetAt: '2030-01-01T02:00:00Z' },
      };
      expect(() => validateHandTurn([...BASE_PREFIX, withReset])).not.toThrow();
      expect(checkHandTurn([...BASE_PREFIX, withReset]).ok).toBe(true);
    });
  }

  test('validates all 6 failure classes and rejects invalid failure combinations', () => {
    for (const failureClass of HAND_FAILURE_CLASSES) {
      const failure = failureClass === 'usage_limit'
        ? { class: failureClass, resetAt: '2030-01-01T05:00:00+09:00' }
        : { class: failureClass, message: `synthetic ${failureClass}` };
      expect(() => validateHandTurn([
        ...BASE_PREFIX,
        { type: 'turn.terminal', status: 'failed', disposition: 'broken', failure },
      ])).not.toThrow();
    }
    expect(() => validateHandEvent({
      type: 'turn.terminal',
      status: 'completed',
      disposition: 'reusable',
      failure: { class: 'crash' },
    })).toThrow('terminal.failure');
    expect(() => validateHandEvent({
      type: 'turn.terminal',
      status: 'failed',
      disposition: 'broken',
    })).toThrow('terminal.failure.class');
    expect(isIsoTimestamp('2030-01-01T02:00:00.123Z')).toBe(true);
    expect(isIsoTimestamp('2030-02-29T00:00:00Z')).toBe(false);
  });
});

describe('HAND-CONTRACT-SPEC · closed event set and lifecycle ordering', () => {
  test('accepts session.updated before turn.started and every closed §1d event kind in order', () => {
    const fullStream: HandEvent[] = [
      { type: 'session.updated', sessionId: 's-1', state: 'ready' },
      { type: 'turn.started', turnId: 't-1' },
      { type: 'message.delta', delta: 'hello' },
      { type: 'tool.updated', toolCallId: 'tc-1', status: 'running' },
      { type: 'command.output', stream: 'stdout', text: 'ok' },
      { type: 'request.opened', requestId: 'r-1' },
      { type: 'request.resolved', requestId: 'r-1', decision: 'allow' },
      { type: 'plan.updated', entries: 2 },
      { type: 'usage.updated', tokens: { input: 100, output: 50 } },
      { type: 'turn.terminal', status: 'completed', disposition: 'reusable' },
    ];
    expect(new Set(fullStream.map((e) => e.type))).toEqual(new Set(HAND_EVENT_TYPES));
    expect(() => validateHandTurn(fullStream)).not.toThrow();
  });

  test('rejects empty, out-of-order, duplicate-start, post-terminal, unfinished, and unknown events', () => {
    const invalidStreams: unknown[] = [
      [],
      [{ type: 'message.delta', delta: 'no start' }],
      [{ type: 'turn.started' }],
      [{ type: 'turn.started' }, { type: 'turn.started' }, { type: 'turn.terminal', status: 'completed', disposition: 'reusable' }],
      [{ type: 'turn.started' }, { type: 'turn.terminal', status: 'completed', disposition: 'reusable' }, { type: 'message.delta', delta: 'late' }],
      [{ type: 'turn.started' }, { type: 'invented.event' }, { type: 'turn.terminal', status: 'completed', disposition: 'reusable' }],
    ];
    for (const stream of invalidStreams) {
      expect(() => validateHandTurn(stream)).toThrow();
    }
    expect(() => validateHandEvent({ type: 'invented' })).toThrow('event.type');
    expect(() => validateHandEvent(null)).toThrow('event.type');
  });

  test('validates real AcpHandEventAdapter emitted streams without provider branching', () => {
    const emitted: HandEvent[] = [];
    const adapter = new AcpHandEventAdapter((kind, payload) => {
      emitted.push({ type: kind as HandEvent['type'], ...(payload as Record<string, unknown>) });
    }, { hand: 'sim-acp' });
    adapter.sessionOpened('sess-1', '/tmp/work');
    adapter.turnStarted('turn-1');
    adapter.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } } as never);
    const reqId = adapter.requestOpened({ title: 'read file', kind: 'read' });
    adapter.requestResolved(reqId, { decision: 'allow', reason: 'kind=read' });
    adapter.completed('end_turn', { inputTokens: 12, outputTokens: 8 });
    expect(() => validateHandTurn(emitted)).not.toThrow();
  });
});

describe('HAND-CONTRACT-SPEC · graphs/hands/hand.schema.json declaration validator', () => {
  const validYaml = `
kind: codex
transport: codex-app-server
binary: { name: codex, unmodified: true }
auth: { mode: own-login, relay: never }
capabilities:
  sessions: { resume: true, fork: true }
  turns: { steer: true, interrupt: true, rollback: true }
  approvals: { runtimeRequests: true, decisions: [allow, deny, allow-always] }
  streaming: { textDelta: true, toolEvents: true, commandOutput: true }
  subagents: false
  context: { window: model, compaction: provider }
  usage: { tokens: true, limitSignal: structured, resetAt: true }
limits:
  windows: [five_hour, weekly]
`;

  test('accepts valid declarations and answers capability queries without kind branching', () => {
    const decl = parseHandDeclaration(validYaml);
    expect(decl.transport).toBe('codex-app-server');
    expect(supportsHandCapability(decl, 'turns.steer')).toBe(true);
    expect(supportsHandCapability(decl, 'approvals.runtimeRequests')).toBe(true);
    expect(supportsHandCapability(decl, 'subagents')).toBe(false);
    expect(supportsHandCapability(decl, 'nonexistent.field')).toBe(false);

    const ptyYaml = validYaml
      .replace('kind: codex', 'kind: fallback-pty')
      .replace('transport: codex-app-server', 'transport: pty')
      .replace('runtimeRequests: true', 'runtimeRequests: false')
      .replace('limitSignal: structured', 'limitSignal: none')
      .replace('resetAt: true', 'resetAt: false');
    const ptyDecl = parseHandDeclaration(ptyYaml);
    expect(supportsHandCapability(ptyDecl, 'approvals.runtimeRequests')).toBe(false);
  });

  test('fails closed on relay violation, modified binary, missing capability, duplicates, and unknown fields', () => {
    expect(() => parseHandDeclaration(validYaml.replace('relay: never', 'relay: always'))).toThrow('auth.relay');
    expect(() => parseHandDeclaration(validYaml.replace('unmodified: true', 'unmodified: false'))).toThrow('binary.unmodified');
    expect(() => parseHandDeclaration(validYaml.replace('steer: true, ', ''))).toThrow('turns.steer');
    expect(() => parseHandDeclaration(validYaml.replace('weekly]', 'weekly, weekly]'))).toThrow('windows');
    expect(() => parseHandDeclaration(`${validYaml}\nextraField: true\n`)).toThrow('extraField');
    expect(() => validateHandDeclaration(null)).toThrow();
    expect(handDeclarationErrors({}).length).toBeGreaterThan(0);
  });
});
