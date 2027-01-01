import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { changeOperatorHostHold, heldHostReason, heldHosts, nodePlace, nodeRead, readLedger, saveLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-HOLD-FLEET-GRAPH-REFUSAL',
  title: 'Fleet graph nodes refuse a held canary and report the hold once',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const fail = (reason: string, detail: unknown) => simWorldFailure(reason, JSON.stringify(detail));
    const w = world(ctx, 'canary-graph-hold', { goals: 1 });
    const d = w.d, host = d.ports.hosts(d.policy.placement.purpose)[0]!;
    const until = new Date(+d.now + 30 * 60_000).toISOString();
    changeOperatorHostHold(d, host, 'OP', { until, why: 'canary build' });
    const fixture = readLedger(d);
    fixture.goals['CELL-0']!.status = 'verified';
    fixture.goals['CELL-0']!.goal = `Make it real.\n\n${contractDocumentBlock(simCellContract('CANARY-HOLD-FLEET-GRAPH-REFUSAL'))}`;
    saveLedger(d, fixture);

    await nodeRead(d);
    const readLine = JSON.stringify(readLedger(d));
    const first = nodePlace(d);
    const second = nodePlace({ ...d, runId: 'canary-graph-hold-second' });
    const events = readFileSync(join(d.dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind?: string; host?: string });
    const reports = events.filter(event => event.kind === 'operator-host-hold-unreleased' && event.host === host);
    if (!readLine.includes('canary build') || !JSON.stringify(first).includes('canary build') || !JSON.stringify(second).includes('canary build'))
      return fail('graph node did not name the active canary hold', { readLine, first, second });
    if (reports.length !== 1) return fail('unreleased canary hold was not reported exactly once', reports);
    if (heldHostReason(readLedger(d), host) !== 'canary build' || !heldHosts(d, readLedger(d)).has(host))
      return fail('active canary hold was not shared by placement checks', readLedger(d));

    changeOperatorHostHold(d, host, 'OP');
    if (heldHosts(d, readLedger(d)).has(host) || heldHostReason(readLedger(d), host) !== undefined)
      return fail('verdict release did not restore eligibility', readLedger(d));

    const expiry = world(ctx, 'canary-graph-hold-expiry', { goals: 1 });
    const expiryHost = expiry.d.ports.hosts(expiry.d.policy.placement.purpose)[0]!;
    const expiryAt = new Date(+expiry.d.now + 30 * 60_000).toISOString();
    changeOperatorHostHold(expiry.d, expiryHost, 'OP', { until: expiryAt, why: 'canary build' });
    if (heldHosts({ now: new Date(expiryAt) }, readLedger(expiry.d)).has(expiryHost))
      return fail('expiry did not restore canary eligibility', { expiryHost, expiryAt });
    ctx.recorder.event('canary-hold-fleet-graph-refusal', { reports: reports.length, released: true, expired: true });
    return { ok: true };
  },
}];
