import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { join } from 'node:path';
import { saveLeases } from '../../../res-graphs/burst.js';
import { runNode } from '../../../res-graphs/res-nodes.js';
import { lastPower, reactToHostChanges } from '../../../resource-ledger/host-change.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { simCli } from '../../in-process-cli.js';

async function run(ctx: SimWorldScenarioContext, mode: 'success' | 'failure' | 'event') {
  const root = join(ctx.universeRoot, 'res');
  const state = ctx.universeRoot;
  const ledgerPath = resourceLedgerPath(state);
  const host = DEFAULT_HOSTS.find(row => row.paid && row.roles.includes('burst'))!.host;
  mkdirSync(join(root, 'runs'), { recursive: true });
  saveLeases(root, [{ id: 'lease-test', host, ttlMin: 60, budgetUsd: null, reason: 'simulation', requester: 'simulation', state: 'active', requestedAt: '2026-12-09T00:00:00Z' }]);
  writeFileSync(join(root, 'runs', 'test.json'), JSON.stringify({ host, leaseId: 'lease-test', purpose: 'lease' }));
  const graph = readGraphFile('graphs/triggers/res-burst-lease.yaml') as { graph_id: string };
  const event = mode === 'event' ? { host, reason: 'ready-failed' } : null;
  const context = { graphId: graph.graph_id, runId: 'test', nodeInput: { root }, input: { reason: event?.reason, vars: { stateRoot: state, seatState: ctx.universeRoot } } };
  const deps = { stepdownHold: () => null, actuate: () => ({ status: mode === 'failure' ? 1 : 0, stdout: '', stderr: '' }) };
  const command = event?.reason === 'ready-failed' ? 'run-fail' : 'run-stop';
  const registered = event ? writeHost({ op: 'add', host, kind: 'vm', by: 'loop:guardian', reason: 'simulation' }, { ledgerPath }) : null;
  if (event) ctx.recorder.event('res.lease.stop', event);
  const outcome = runNode(command, context, deps);
  if (mode === 'success') runNode(command, context, deps);
  if (mode === 'event') {
    const result = await simCli(['--config-dir', state, 'world', 'host', 'changes', '--host', host, '--json'],
      { mode: 'spawn', stateRoot: state, configRoot: state, allowPaths: [['world', 'host', 'changes']] });
    let rows: Array<{ change: { host: string; change: string; reason: string } }> = [];
    try { rows = JSON.parse(result.stdout); } catch { /* surfaced in the observation */ }
    const reactions = reactToHostChanges({ ledgerPath, meterPath: join(state, 'meter.jsonl') });
    const shown = await simCli(['--config-dir', state, 'world', 'host', 'show', host, '--json'],
      { mode: 'spawn', stateRoot: state, configRoot: state, allowPaths: [['world', 'host', 'show']] });
    let health: string | null = null;
    try { health = JSON.parse(shown.stdout).row.health; } catch { /* surfaced in the observation */ }
    const observed = { registered: registered?.result, outcome: outcome.outcome, exitCode: result.exitCode, rows, reactions, showExitCode: shown.exitCode, health, stderr: result.stderr + shown.stderr };
    ctx.recorder.event('lease-stop-machine-event', observed);
    return registered?.result === 'applied' && outcome.outcome === 'ok' && result.exitCode === 0 && rows.length === 1 && rows[0]?.change.host === host && rows[0]?.change.change === 'stopped' && rows[0]?.change.reason === 'lease lease-test failed' && reactions.some(r => r.host === host && r.result === 'acted') && shown.exitCode === 0 && health === 'down'
      ? { ok: true as const } : { ok: false as const, diff: JSON.stringify(observed) };
  }
  const changes = () => readResourceLedger(ledgerPath).filter(e => e.event === 'world-host-change' && e.host === host && e.change === 'stopped');
  const observed = { outcome: outcome.outcome, rows: changes().length, power: lastPower(readResourceLedger(ledgerPath), host)?.change ?? null };
  ctx.recorder.event('lease-stop-machine-row', observed);
  const ok = mode === 'failure' ? observed.outcome === 'fail' && observed.rows === 0
    : observed.outcome === 'ok' && observed.rows === 1 && observed.power === 'stopped';
  return ok ? { ok: true as const } : { ok: false as const, diff: JSON.stringify(observed) };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LEASE-STOP-MACHINE-ROW', title: 'Successful stop records one machine change', async run(ctx) { return run(ctx, 'success'); } },
  { id: 'LEASE-STOP-FAIL-NO-ROW', title: 'Failed stop records no machine change', async run(ctx) { return run(ctx, 'failure'); } },
  { id: 'LEASE-STOP-MACHINE-EVENT', title: 'Ready-failed stop appears in world host changes', async run(ctx) { return run(ctx, 'event'); } },
];
