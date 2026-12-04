import { describe, expect, test } from 'bun:test';
import {
  classifyInProcessHandlerError,
  evaluateSiPilotGate,
  InProcessHandlerEngineError,
  invokeInProcessHandler,
  isEngineFault,
  requireInProcessHandler,
  type InProcessHandlerContext,
} from './in-process-registry.js';

const BASE_CTX: InProcessHandlerContext = {
  graphId: 'si-pipeline',
  runId: 'si-run-1',
  nodeId: 'gate',
  input: {},
  outputs: {},
};

describe('SI-HANDLER-ERROR-CLASSIFY (G2 handler error taxonomy & pilot gate)', () => {
  test('requireInProcessHandler throws InProcessHandlerEngineError with unregistered-handler code', () => {
    let caught: unknown;
    try {
      requireInProcessHandler('handler:si-gate', 'gate', {});
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InProcessHandlerEngineError);
    expect((caught as Error).message).toBe('unknown in-process handler for gate: si-gate');

    const classified = classifyInProcessHandlerError({ error: caught });
    expect(classified).toEqual({
      fault: 'engine',
      code: 'unregistered-handler',
      reason: 'unknown in-process handler for gate: si-gate',
      nodeId: 'gate',
      handler: 'si-gate',
    });
    expect(isEngineFault(classified)).toBe(true);
  });

  test('classifies engine faults: throw, unregistered, max_visits, and ledger write failure', () => {
    const threw = classifyInProcessHandlerError({
      error: new TypeError('cannot read properties of undefined'),
      nodeId: 'implement',
      handler: 'si-implement',
    });
    expect(threw?.fault).toBe('engine');
    expect(threw?.code).toBe('handler-throw');

    const threwOutcome = classifyInProcessHandlerError({
      result: { ok: false, outcome: '__threw__', error: 'boom' },
      nodeId: 'implement',
      handler: 'si-implement',
    });
    expect(threwOutcome?.fault).toBe('engine');
    expect(threwOutcome?.code).toBe('handler-throw');

    const unregistered = classifyInProcessHandlerError({
      error: new Error('unknown in-process handler for review: si-review'),
    });
    expect(unregistered?.fault).toBe('engine');
    expect(unregistered?.code).toBe('unregistered-handler');

    const maxVisitsByStatus = classifyInProcessHandlerError({
      graphStatus: 'budget-exceeded',
      nodeId: 'rework',
    });
    expect(maxVisitsByStatus?.fault).toBe('engine');
    expect(maxVisitsByStatus?.code).toBe('max-visits-exceeded');

    const maxVisitsByError = classifyInProcessHandlerError({
      error: new Error('subscriber node visit limit reached'),
    });
    expect(maxVisitsByError?.fault).toBe('engine');
    expect(maxVisitsByError?.code).toBe('max-visits-exceeded');

    const lockError = classifyInProcessHandlerError({
      error: new Error('graph run write lock is held: /tmp/graph-runs/si/run-1.json'),
    });
    expect(lockError?.fault).toBe('engine');
    expect(lockError?.code).toBe('ledger-write-failed');

    const enospc = Object.assign(new Error('ENOSPC: no space left on device, open /tmp/graph-runs/si/run-1.json.1.tmp'), {
      code: 'ENOSPC',
    });
    const diskError = classifyInProcessHandlerError({ error: enospc });
    expect(diskError?.fault).toBe('engine');
    expect(diskError?.code).toBe('ledger-write-failed');
  });

  test('classifies structured non-ok handler outcomes as task faults and ok results as undefined', async () => {
    const taskOutcome = await invokeInProcessHandler(
      async () => ({ ok: false, outcome: 'gate-failed', error: '2 unit tests failed' }),
      BASE_CTX,
      'si-gate',
    );
    expect(taskOutcome.result.outcome).toBe('gate-failed');
    expect(taskOutcome.classification).toEqual({
      fault: 'task',
      code: 'handler-failed',
      reason: '2 unit tests failed',
      nodeId: 'gate',
      handler: 'si-gate',
    });
    expect(isEngineFault(taskOutcome.classification)).toBe(false);

    const okOutcome = await invokeInProcessHandler(
      async () => ({ ok: true, outcome: 'review' }),
      BASE_CTX,
      'si-gate',
    );
    expect(okOutcome.classification).toBeUndefined();

    const thrownOutcome = await invokeInProcessHandler(
      async () => { throw new Error('unexpected null deref'); },
      BASE_CTX,
      'si-gate',
    );
    expect(thrownOutcome.result.outcome).toBe('__threw__');
    expect(thrownOutcome.classification?.fault).toBe('engine');
    expect(thrownOutcome.classification?.code).toBe('handler-throw');
  });

  test('evaluateSiPilotGate requires >=10 pilot runs with 0 engine faults while tolerating task faults', () => {
    const pilotRuns = Array.from({ length: 10 }, (_, idx) => ({
      runId: `pilot-${idx + 1}`,
      ok: idx !== 3,
      ...(idx === 3
        ? {
            classification: {
              fault: 'task' as const,
              code: 'handler-failed' as const,
              reason: 'test suite failed',
            },
          }
        : {}),
    }));

    const passing = evaluateSiPilotGate(pilotRuns);
    expect(passing.ready).toBe(true);
    expect(passing.engineFaults).toBe(0);
    expect(passing.taskFaults).toBe(1);

    const tooFew = evaluateSiPilotGate(pilotRuns.slice(0, 9));
    expect(tooFew.ready).toBe(false);
    expect(tooFew.reason).toContain('needs 10 runs');

    const withEngineFault = evaluateSiPilotGate([
      ...pilotRuns.slice(0, 9),
      {
        runId: 'pilot-10',
        ok: false,
        classification: {
          fault: 'engine',
          code: 'ledger-write-failed',
          reason: 'graph run write lock is held',
        },
      },
    ]);
    expect(withEngineFault.ready).toBe(false);
    expect(withEngineFault.engineFaults).toBe(1);
    expect(withEngineFault.engineFaultRunIds).toEqual(['pilot-10']);
  });
});

describe('registry merge fallback behavior', () => {
  test('production handlers default only without an explicit registry', () => {
    expect(requireInProcessHandler('handler:ta-execute', 'node', undefined)).toBeFunction();
    expect(() => requireInProcessHandler('handler:ta-execute', 'node', {})).toThrow(InProcessHandlerEngineError);
  });
  test('builtin fallback and explicit override retain precedence', () => {
    const override = () => ({ ok: true, outcome: 'ok' });
    expect(requireInProcessHandler('handler:kit-host-pick', 'node', {})).toBeFunction();
    expect(requireInProcessHandler('handler:kit-host-pick', 'node', { 'kit-host-pick': override })).toBe(override);
    expect(() => requireInProcessHandler('handler:Bad', 'node', {})).toThrow(InProcessHandlerEngineError);
  });
});
