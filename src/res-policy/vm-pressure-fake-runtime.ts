import { emptyState, tick, type Host, type State } from './vm-pressure-simulation.js';
import { evidenceInput, type CostEvidence, type ObservedInput } from './vm-pressure-durable-simulation.js';

/** Deliberately in-memory fake: this module cannot start or stop a real VM. */
export class FakeVmActuator {
  readonly calls: Array<{ action: 'start' | 'stop'; host: Host; at: number }> = [];
  apply(action: 'start' | 'stop', host: Host, at: number): void {
    this.calls.push({ action, host, at });
  }
}
export class FakeClock {
  constructor(public nowMs = 0) {}
  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) throw new Error('invalid advance');
    this.nowMs += ms;
  }
}
/** Sequential fake harness. No durable coordination or production integration is implied. */
export class FakePressureRuntime {
  state: State = emptyState();
  readonly handoffs: string[] = [];
  constructor(readonly clock: FakeClock, readonly actuator: FakeVmActuator) {}
  poll(input: Omit<ObservedInput, 'nowMs'>, evidence: CostEvidence): State {
    const previous = this.state;
    const next = tick(previous, evidenceInput({ ...input, nowMs: this.clock.nowMs }, evidence));
    for (const row of next.ledger.slice(previous.ledger.length)) this.actuator.apply(row.action, row.host, row.at);
    if (next.handoff && next.handoff !== previous.handoff) this.handoffs.push(next.handoff);
    this.state = next;
    return next;
  }
}
