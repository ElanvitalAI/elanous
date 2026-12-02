import { describe, expect, test } from 'bun:test';
import { WORKER_KINDS as CONTRACT_KINDS, WORKER_STATES as CONTRACT_STATES, isWorkerState as contractIsState } from '../../worker/contract';
import type { WorkerKind as ContractKind, WorkerState as ContractState } from '../../worker/contract';
import { BINDING_KINDS, WORKER_KINDS, WORKER_STATES, isWorkerKind, isWorkerState } from './types';
import type { WorkerKind, WorkerState } from './types';
import { WORKER_STATES as ELS_STATES } from '../../els/worker-registry';
import type { WorkerState as ElsState } from '../../els/worker-registry';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
type _SameStates = Assert<Equal<WorkerState, ContractState>>;
type _ElsStates = Assert<Equal<ElsState, ContractState>>;
type _NexusKinds = Assert<Equal<WorkerKind, Exclude<ContractKind, 'auto'>>>;

describe('Nexus worker wire compatibility', () => {
  test('states share the canonical values and guard', () => {
    expect(WORKER_STATES).toBe(CONTRACT_STATES);
    expect(ELS_STATES).toBe(CONTRACT_STATES);
    expect(isWorkerState).toBe(contractIsState);
    expect([...WORKER_STATES]).toEqual(['working', 'idle', 'needs-approval', 'done', 'failed', 'stalled']);
    for (const state of WORKER_STATES) expect(isWorkerState(state)).toBe(true);
    expect(isWorkerState('blocked')).toBe(false);
    expect(isWorkerState('')).toBe(false);
  });
  test('all contract kinds except auto remain accepted', () => {
    expect([...WORKER_KINDS]).toEqual(['shell', 'script', 'inline-agent', 'pane-agent', 'cli', 'browser', 'elan']);
    for (const kind of CONTRACT_KINDS) expect(isWorkerKind(kind)).toBe(kind !== 'auto');
    expect(isWorkerKind('invalid')).toBe(false);
  });
  test('legacy binding wire spelling is unchanged', () => {
    expect([...BINDING_KINDS]).toEqual(['msg-store', 'els-control', 'acp', 'mcp', 'cli', 'http', 'pty']);
    expect(BINDING_KINDS.includes('els-control')).toBe(true);
    expect((BINDING_KINDS as readonly string[]).includes('els-control-door')).toBe(false);
  });
});
