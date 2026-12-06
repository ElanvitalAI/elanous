// HAND-MISSION-GRAPH-NODE (HAND-MESSAGING §7 ④ · HAND-CONTRACT §6) —
// End-to-end verification: synthetic event/condition trigger → graph-runner v2 hand-mission node
// (`hand.turn@1`) → `checkHandTurn` receipt judgment → bounded 1 retry → secret-redacted HITL
// handoff card receipt (`hand.handoff@1` + DecisionLedger).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { lowerGraphV2 } from '../../graph-v2/lower.js';
import type { HandEvent, HandTerminalEvent } from '../../kit/hand/contract.js';
import type { HandDeclaration } from '../../kit/hand/declaration.js';
import { dispatchDeclaredGraphExternalEvent, type GraphExternalTriggerDispatchResult } from '../graph-events.js';
import {
  createHandMissionCapabilityRegistry,
  type HandMissionDriver,
  type HandMissionHandoffCard,
  type HandMissionInstance,
  type HandMissionTurnRequest,
} from './hand-mission.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeDeclaration(kind: string, opts: { steer?: boolean; approvals?: boolean } = {}): HandDeclaration {
  return {
    kind,
    transport: 'acp',
    binary: { name: `${kind}-bin`, unmodified: true },
    auth: { mode: 'own-login', relay: 'never' },
    capabilities: {
      sessions: { resume: true, fork: false },
      turns: { steer: opts.steer ?? true, interrupt: true, rollback: false },
      approvals: { runtimeRequests: opts.approvals ?? false, decisions: ['allow', 'deny'] },
      streaming: { textDelta: true, toolEvents: true, commandOutput: true },
      subagents: false,
      context: { window: 'model', compaction: 'provider' },
      usage: { tokens: true, limitSignal: 'structured', resetAt: true },
    },
    limits: { windows: ['five_hour'] },
  };
}

function writeHandMissionV2Graph(root: string, options: { when?: string; requiredCapabilities?: readonly string[] } = {}): string {
  const graphsDir = join(root, 'graphs');
  mkdirSync(graphsDir, { recursive: true });
  writeFileSync(join(graphsDir, 'recipes.yaml'), '{}\n');
  const graphPath = join(graphsDir, 'hand-mission-flow.yaml');
  const whenLine = options.when ? `    when: "${options.when}"\n` : '';
  const capsYaml = options.requiredCapabilities?.length
    ? `      requiredCapabilities: [${options.requiredCapabilities.map(c => `"${c}"`).join(', ')}]\n`
    : '';
  // 출처: HAND-MISSION-GRAPH-NODE — 초기 1회 + 실패 재시도 1회 = 2회 방문 뒤 사람 인계 카드 발행.
  const handVisits = 2;
  const yaml = `apiVersion: elanous.dev/graph/v2
graph:
  id: hand-mission-e2e
  version: 1.0.0
  layer: flow
  purpose: Synthetic event triggers managed hand mission with receipt judgment, 1 retry, and HITL handoff card
loop:
  trigger:
    events: [cell.assigned]
${whenLine}entry: run_hand
terminal: [done, needs-human, failed]
nodes:
  - id: run_hand
    type: hand-mission
    max_visits: ${handVisits}
    with:
      task: "Implement assigned cell with receipt verification"
${capsYaml}  - id: wait_limit
    type: gate
  - id: emit_handoff
    type: hand-handoff
    with:
      sourceNode: run_hand
edges:
  - from: run_hand
    on: outcome
    map:
      done: done
      retry: run_hand
      usage_limit: wait_limit
      needs-human: emit_handoff
      failed: emit_handoff
  - from: wait_limit
    to: done
  - from: emit_handoff
    on: outcome
    map:
      done: needs-human
      failed: failed
`;
  writeFileSync(graphPath, yaml);
  return graphPath;
}

function makeEvent(overrides: Partial<{
  eventId: string;
  type: string;
  dedupeKey: string;
  at: string;
  payload: Record<string, unknown>;
}> = {}) {
  return {
    eventId: overrides.eventId ?? 'evt-hand-1',
    type: overrides.type ?? 'cell.assigned',
    dedupeKey: overrides.dedupeKey ?? 'cell-assigned-1',
    at: overrides.at ?? '2026-12-01T08:00:00Z',
    sequence: 1,
    payload: overrides.payload ?? { cellId: 'SYNTH-CELL-1', severity: 'p0', actionable: true },
  };
}

function assertStarted(
  res: GraphExternalTriggerDispatchResult,
): Extract<GraphExternalTriggerDispatchResult, { readonly disposition: 'started' | 'resumed' | 'duplicate' | 'busy' }> {
  if (res.disposition === 'ignored') throw new Error(`expected started dispatch, got ignored (${res.reason})`);
  return res;
}

function startedAndTerminalEvents(terminal: HandTerminalEvent): HandEvent[] {
  return [
    {
      type: 'turn.started',
      ts: '2026-12-01T08:00:01Z',
      sessionId: 'sess-synth-1',
      turnId: terminal.turnId,
    },
    terminal,
  ];
}

describe('HAND-MISSION-GRAPH-NODE (v2 graph hand-mission capability)', () => {
  test('graph-v2 lowers type: hand-mission and hand-handoff to domain capability contracts with zero new primitive kinds', () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-mission-lower-'));
    roots.push(root);
    const graphPath = writeHandMissionV2Graph(root);
    const lowered = lowerGraphV2(readFileSync(graphPath, 'utf8'), { label: graphPath });
    expect(lowered.errors).toEqual([]);
    const runNode = lowered.template?.nodes.find(n => n.nodeId === 'run_hand');
    const handoffNode = lowered.template?.nodes.find(n => n.nodeId === 'emit_handoff');
    expect(runNode).toMatchObject({ kind: 'capability', recipe: 'none', requires: 'hand.turn@1', maxVisits: 2 });
    expect(handoffNode).toMatchObject({ kind: 'capability', recipe: 'none', requires: 'hand.handoff@1', maxVisits: 1 });
  });

  test('doneCriterion: synthetic event → hand mission launch → receipt judgment → retry 1 → HITL handoff card receipt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-mission-retry-handoff-'));
    roots.push(root);
    const graphPath = writeHandMissionV2Graph(root, { requiredCapabilities: ['turns.steer'] });
    const handoffDir = join(root, 'handoffs');
    const ledger = new DecisionLedger({
      stateDir: root,
      resolveVersion: () => ({ released: '0.4.5', dev: '0.4.6', codename: null }),
    });
    const seenRequests: HandMissionTurnRequest[] = [];
    const seenCards: HandMissionHandoffCard[] = [];

    const instances: HandMissionInstance[] = [
      { instanceId: 'hand-no-steer', declaration: makeDeclaration('synth-a', { steer: false }), state: 'idle' },
      { instanceId: 'hand-capable', declaration: makeDeclaration('synth-b', { steer: true }), state: 'idle' },
    ];

    const driver: HandMissionDriver = {
      executeTurn(req) {
        seenRequests.push(req);
        const turnId = `turn-${req.attempt}`;
        const missionId = `mission-${req.attempt}`;
        return {
          missionId,
          turnId,
          artifactRefs: [`artifacts/attempt-${req.attempt}.log`],
          deliveryReceipt: {
            deliveredAt: '2026-12-01T08:00:01Z',
            acceptedSeq: req.attempt,
            consumedAt: '2026-12-01T08:00:02Z',
          },
          events: startedAndTerminalEvents({
            type: 'turn.terminal',
            ts: `2026-12-01T08:00:0${req.attempt + 2}Z`,
            sessionId: 'sess-synth-1',
            turnId,
            status: 'failed',
            disposition: 'broken',
            failure: {
              class: 'crash',
              // Synthetic secret-shaped token verifies redaction before hitting handoff card / ledger.
              message: `worker exited unexpectedly with Bearer synthetic-secret-token-value-999 on attempt ${req.attempt}`,
            },
          }),
        };
      },
    };

    const registry = createHandMissionCapabilityRegistry({
      driver,
      instances,
      handoffDir,
      ledger,
      onHandoffCard: (card) => { seenCards.push(card); },
      now: () => new Date('2026-12-01T08:01:00Z'),
    });

    const dispatched = assertStarted(await dispatchDeclaredGraphExternalEvent(graphPath, makeEvent(), {
      registryRoot: root,
      stateRoot: root,
      runRoot: root,
      graphRunOptions: { quiet: true, deps: { root, capabilityProviders: registry } },
    }));

    expect(dispatched.disposition).toBe('started');
    expect(dispatched.state?.path).toEqual(['run_hand', 'run_hand', 'emit_handoff', 'needs-human']);
    expect(seenRequests).toHaveLength(2);
    expect(seenRequests[0]).toMatchObject({
      attempt: 1,
      maxRetries: 1,
      instanceId: 'hand-capable',
      triggerEvent: { eventId: 'evt-hand-1', type: 'cell.assigned', dedupeKey: 'cell-assigned-1' },
    });
    expect(seenRequests[1]).toMatchObject({
      attempt: 2,
      maxRetries: 1,
      instanceId: 'hand-capable',
      priorFailure: { attempt: 1, failureClass: 'crash', missionId: 'mission-1', turnId: 'turn-1' },
    });

    // Verify handoff card receipt written to disk, emitted to callback, and raised in DecisionLedger with zero secrets.
    expect(seenCards).toHaveLength(1);
    const card = seenCards[0]!;
    expect(card).toMatchObject({
      graphId: 'hand-mission-e2e',
      nodeId: 'run_hand',
      attempts: 2,
      maxRetries: 1,
      failureClass: 'crash',
      lastStatus: 'failed',
      lastDisposition: 'broken',
      missionId: 'mission-2',
      turnId: 'turn-2',
      instanceId: 'hand-capable',
      triggerEvent: { eventId: 'evt-hand-1', type: 'cell.assigned' },
    });
    expect(card.attemptReceipts).toHaveLength(2);
    expect(card.evidenceRefs).toContain('artifacts/attempt-1.log');
    expect(card.evidenceRefs).toContain('artifacts/attempt-2.log');
    expect(card.receiptSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(card)).not.toContain('synthetic-secret-token-value-999');

    const receiptPath = join(handoffDir, `${card.cardId}.json`);
    expect(existsSync(receiptPath)).toBe(true);
    const persisted = JSON.parse(readFileSync(receiptPath, 'utf8')) as HandMissionHandoffCard;
    expect(persisted.receiptSha256).toBe(card.receiptSha256);

    const decisions = ledger.list({ status: 'open' });
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.refs).toContain(`hand-handoff:${card.cardId}`);
    expect(decisions[0]!.refs).toContain(`receipt:${card.receiptSha256}`);
    expect(JSON.stringify(decisions[0])).not.toContain('synthetic-secret-token-value-999');

    // Redelivering the exact same synthetic event is durably deduplicated without relaunching the hand mission.
    const replay = await dispatchDeclaredGraphExternalEvent(graphPath, makeEvent(), {
      registryRoot: root,
      stateRoot: root,
      runRoot: root,
      graphRunOptions: { quiet: true, deps: { root, capabilityProviders: registry } },
    });
    expect(replay).toMatchObject({ disposition: 'duplicate', runId: dispatched.runId });
    expect(seenRequests).toHaveLength(2);
  });

  test('condition trigger (loop.trigger.when) filters non-matching events and fires matching events through to done', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-mission-cond-'));
    roots.push(root);
    const graphPath = writeHandMissionV2Graph(root, { when: 'severity == p0' });
    let calls = 0;

    const registry = createHandMissionCapabilityRegistry({
      driver: {
        executeTurn(req) {
          calls++;
          return {
            missionId: 'mission-ok',
            turnId: 'turn-1',
            artifactRefs: ['artifacts/result.md'],
            deliveryReceipt: {
              deliveredAt: '2026-12-01T08:10:01Z',
              acceptedSeq: 1,
              consumedAt: '2026-12-01T08:10:02Z',
              actedAt: '2026-12-01T08:10:03Z',
            },
            events: startedAndTerminalEvents({
              type: 'turn.terminal',
              ts: '2026-12-01T08:10:04Z',
              sessionId: 'sess-synth-2',
              turnId: 'turn-1',
              status: 'completed',
              disposition: 'reusable',
            }),
          };
        },
      },
    });

    const skipped = await dispatchDeclaredGraphExternalEvent(
      graphPath,
      makeEvent({ eventId: 'evt-p2', dedupeKey: 'p2-1', payload: { severity: 'p2' } }),
      { registryRoot: root, stateRoot: root, runRoot: root, graphRunOptions: { quiet: true, deps: { root, capabilityProviders: registry } } },
    );
    expect(skipped).toEqual({ disposition: 'ignored', reason: 'condition-not-met', graphId: 'hand-mission-e2e', eventId: 'evt-p2' });
    expect(calls).toBe(0);

    const started = assertStarted(await dispatchDeclaredGraphExternalEvent(
      graphPath,
      makeEvent({ eventId: 'evt-p0', dedupeKey: 'p0-1', payload: { severity: 'p0' } }),
      { registryRoot: root, stateRoot: root, runRoot: root, graphRunOptions: { quiet: true, deps: { root, capabilityProviders: registry } } },
    ));
    expect(started.disposition).toBe('started');
    expect(started.state?.status).toBe('done');
    expect(started.state?.path).toEqual(['run_hand', 'done']);
    expect(calls).toBe(1);
    const nodeOutput = JSON.parse(started.state!.nodes[0]!.output as string);
    expect(nodeOutput).toMatchObject({
      outcome: 'done',
      result: {
        status: 'done',
        attempt: 1,
        receipt: { missionId: 'mission-ok', verified: true, status: 'completed', disposition: 'reusable' },
      },
    });
  });

  test('retry recovers on attempt 2 when attempt 1 fails with retryable timeout', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-mission-recover-'));
    roots.push(root);
    const graphPath = writeHandMissionV2Graph(root);

    const registry = createHandMissionCapabilityRegistry({
      driver: {
        executeTurn(req) {
          const turnId = `turn-${req.attempt}`;
          if (req.attempt === 1) {
            return {
              missionId: 'mission-timeout',
              turnId,
              events: startedAndTerminalEvents({
                type: 'turn.terminal',
                ts: '2026-12-01T08:20:02Z',
                sessionId: 'sess-synth-3',
                turnId,
                status: 'failed',
                disposition: 'broken',
                failure: { class: 'timeout', message: 'turn timed out' },
              }),
            };
          }
          expect(req.priorFailure).toMatchObject({ attempt: 1, failureClass: 'timeout', missionId: 'mission-timeout' });
          return {
            missionId: 'mission-recovered',
            turnId,
            events: startedAndTerminalEvents({
              type: 'turn.terminal',
              ts: '2026-12-01T08:20:05Z',
              sessionId: 'sess-synth-3',
              turnId,
              status: 'completed',
              disposition: 'reusable',
            }),
          };
        },
      },
    });

    const dispatched = assertStarted(await dispatchDeclaredGraphExternalEvent(graphPath, makeEvent({ dedupeKey: 'recover-1' }), {
      registryRoot: root,
      stateRoot: root,
      runRoot: root,
      graphRunOptions: { quiet: true, deps: { root, capabilityProviders: registry } },
    }));
    expect(dispatched.disposition).toBe('started');
    expect(dispatched.state?.status).toBe('done');
    expect(dispatched.state?.path).toEqual(['run_hand', 'run_hand', 'done']);
    const secondOutput = JSON.parse(dispatched.state!.nodes[1]!.output as string);
    expect(secondOutput.result.attemptReceipts).toHaveLength(2);
    expect(secondOutput.result.receipt).toMatchObject({ attempt: 2, verified: true, status: 'completed' });
  });

  test('usage_limit with valid resetAt routes to wait_limit; forged receipt without turn.terminal is rejected', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-mission-limit-'));
    roots.push(root);
    const graphPath = writeHandMissionV2Graph(root);

    const limitRegistry = createHandMissionCapabilityRegistry({
      driver: {
        executeTurn() {
          return {
            missionId: 'mission-limit',
            turnId: 'turn-1',
            events: startedAndTerminalEvents({
              type: 'turn.terminal',
              ts: '2026-12-01T08:30:02Z',
              sessionId: 'sess-synth-4',
              turnId: 'turn-1',
              status: 'failed',
              disposition: 'reusable',
              failure: { class: 'usage_limit', resetAt: '2026-12-01T13:00:00Z' },
            }),
          };
        },
      },
    });

    const limited = assertStarted(await dispatchDeclaredGraphExternalEvent(graphPath, makeEvent({ dedupeKey: 'limit-1' }), {
      registryRoot: root,
      stateRoot: root,
      runRoot: root,
      graphRunOptions: { quiet: true, deps: { root, capabilityProviders: limitRegistry } },
    }));
    expect(limited.state?.path).toEqual(['run_hand', 'wait_limit', 'done']);
    const limitOutput = JSON.parse(limited.state!.nodes[0]!.output as string);
    expect(limitOutput.result).toMatchObject({ status: 'usage_limit', resetAt: '2026-12-01T13:00:00Z' });

    // Forged stream missing turn.terminal fails receipt check (protocol error), retries once, then hands off to human.
    const cards: HandMissionHandoffCard[] = [];
    const forgedRegistry = createHandMissionCapabilityRegistry({
      driver: {
        executeTurn(req) {
          return {
            missionId: `mission-forged-${req.attempt}`,
            turnId: `turn-${req.attempt}`,
            events: [
              { type: 'turn.started', ts: '2026-12-01T08:31:00Z', sessionId: 'sess-forged', turnId: `turn-${req.attempt}` },
            ],
          };
        },
      },
      onHandoffCard: (card) => { cards.push(card); },
    });

    const forged = assertStarted(await dispatchDeclaredGraphExternalEvent(graphPath, makeEvent({ dedupeKey: 'forged-1' }), {
      registryRoot: root,
      stateRoot: root,
      runRoot: root,
      graphRunOptions: { quiet: true, deps: { root, capabilityProviders: forgedRegistry } },
    }));
    expect(forged.state?.path).toEqual(['run_hand', 'run_hand', 'emit_handoff', 'needs-human']);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ failureClass: 'protocol', attempts: 2, lastStatus: 'invalid' });
    expect(cards[0]!.attemptReceipts.every(r => r.verified === false)).toBe(true);
  });

  test('fails closed to HITL without blind retries on no_capable_hand or non-retryable auth failure', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-mission-failclosed-'));
    roots.push(root);
    const graphPath = writeHandMissionV2Graph(root, { requiredCapabilities: ['approvals.runtimeRequests'] });

    const noHandCards: HandMissionHandoffCard[] = [];
    let driverCalls = 0;
    const noHandRegistry = createHandMissionCapabilityRegistry({
      driver: {
        executeTurn() {
          driverCalls++;
          throw new Error('must not be called when no capable hand exists');
        },
      },
      instances: [
        { instanceId: 'hand-basic', declaration: makeDeclaration('synth-basic', { approvals: false }), state: 'idle' },
      ],
      onHandoffCard: (card) => { noHandCards.push(card); },
    });

    const noHandRun = assertStarted(await dispatchDeclaredGraphExternalEvent(graphPath, makeEvent({ dedupeKey: 'no-hand-1' }), {
      registryRoot: root,
      stateRoot: root,
      runRoot: root,
      graphRunOptions: { quiet: true, deps: { root, capabilityProviders: noHandRegistry } },
    }));
    expect(driverCalls).toBe(0);
    expect(noHandRun.state?.path).toEqual(['run_hand', 'emit_handoff', 'needs-human']);
    expect(noHandCards[0]).toMatchObject({ failureClass: 'no_capable_hand', attempts: 1 });

    // Auth failure escalates immediately on attempt 1 (zero blind retries).
    const authCards: HandMissionHandoffCard[] = [];
    let authCalls = 0;
    const authRegistry = createHandMissionCapabilityRegistry({
      driver: {
        executeTurn() {
          authCalls++;
          return {
            missionId: 'mission-auth',
            turnId: 'turn-1',
            events: startedAndTerminalEvents({
              type: 'turn.terminal',
              ts: '2026-12-01T08:40:02Z',
              sessionId: 'sess-auth',
              turnId: 'turn-1',
              status: 'failed',
              disposition: 'reusable',
              failure: { class: 'auth', message: 'session login expired' },
            }),
          };
        },
      },
      instances: [
        { instanceId: 'hand-approval', declaration: makeDeclaration('synth-app', { approvals: true }), state: 'idle' },
      ],
      onHandoffCard: (card) => { authCards.push(card); },
    });

    const authRun = assertStarted(await dispatchDeclaredGraphExternalEvent(graphPath, makeEvent({ dedupeKey: 'auth-1' }), {
      registryRoot: root,
      stateRoot: root,
      runRoot: root,
      graphRunOptions: { quiet: true, deps: { root, capabilityProviders: authRegistry } },
    }));
    expect(authCalls).toBe(1);
    expect(authRun.state?.path).toEqual(['run_hand', 'emit_handoff', 'needs-human']);
    expect(authCards[0]).toMatchObject({ failureClass: 'auth', attempts: 1 });
  });
});

test('gatekeeper-held hand is replaced by the next capable hand', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-gatekeeper-')); roots.push(root);
  const graphPath = writeHandMissionV2Graph(root);
  const selected: string[] = [];
  const registry = createHandMissionCapabilityRegistry({
    driver: { executeTurn(req) {
      selected.push(req.instanceId);
      return { missionId: `mission-${selected.length}`, turnId: `turn-${selected.length}`, events: selected.length === 1
        ? [{ type: 'turn.terminal', status: 'failed', disposition: 'broken', failure: { class: 'gatekeeper', message: 'launch held' } }]
        : startedAndTerminalEvents({ type: 'turn.terminal', status: 'completed', disposition: 'reusable' }) };
    } },
    instances: [
      { instanceId: 'held', declaration: makeDeclaration('held'), state: 'idle' },
      { instanceId: 'next', declaration: makeDeclaration('next'), state: 'idle' },
    ],
  });
  const run = assertStarted(await dispatchDeclaredGraphExternalEvent(graphPath, makeEvent({ dedupeKey: 'gatekeeper' }), {
    registryRoot: root, stateRoot: root, runRoot: root,
    graphRunOptions: { quiet: true, deps: { root, capabilityProviders: registry } },
  }));
  expect(selected).toEqual(['held', 'next']);
  expect(run.state?.path).toEqual(['run_hand', 'run_hand', 'done']);
});
