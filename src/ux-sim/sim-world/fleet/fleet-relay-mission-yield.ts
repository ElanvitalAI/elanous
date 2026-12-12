import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import {
  ledgerPath, loadFleetConductorPolicy, nodeAutopsy, nodeWrite, readLedger,
  type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractFromDocument } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const id = 'FLEET-RELAY-MISSION-YIELD';
const order = ['first', 'disabled', 'second', 'third', 'fourth'];
const relayPolicy: RelayPolicy = {
  ...RELAY_OFF, enabled: true, order,
  backends: Object.fromEntries(order.map(backend => [backend, {
    id: backend, enabled: backend !== 'disabled', route: backend, payer: backend, maxSessions: 1,
  }])),
};

async function runMission(root: string, mode: 'ship' | 'exhaust' | 'pin') {
  const cwd = join(root, 'work');
  mkdirSync(cwd, { recursive: true });
  const env = { PATH: '/usr/bin:/bin', HOME: root, ELANOUS_LLM_MODEL: 'hq:first', ELANOUS_MISSION_RELAY_HOST: 'sim-spot' };
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], { cwd, env, stderr: 'pipe' });
    if (!result.success) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  git('init', '-q');
  git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base', '--allow-empty');

  const store = createMissionOutStore(root);
  const output = join(root, 'result');
  const record = store.create({
    agent: 'acp-hq-relay', cwd, prompt: 'Write a greeting.',
    outputPath: join(root, 'internal'), targetOutputPath: output,
  });
  const seen: string[] = [];
  const shipments: Array<{ content: string; exactHead: boolean }> = [];
  const fetchRelay = (async (input, init) => {
    if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
    const request = JSON.parse(String(init?.body));
    if (String(input).endsWith('/ship-mission')) {
      shipments.push({
        content: git('show', `${request.branch}:greeting.txt`),
        exactHead: request.expectedHead === git('rev-parse', request.branch),
      });
      return Response.json({ head: request.expectedHead, url: 'https://hq.invalid/pull/17' });
    }
    const backend: string = request.backend;
    seen.push(backend);
    let event: object = { type: 'text', delta: 'Plan only.' };
    if (mode === 'ship' && backend === 'second') {
      event = seen.length === 2
        ? { type: 'tool_call', id: 'edit', name: 'RunShell', args: { command: 'echo Hello > greeting.txt' } }
        : { type: 'text', delta: 'Wrote the greeting.' };
    }
    if (mode === 'pin' && backend === 'first') {
      event = { type: 'tool_call', id: `tool-${seen.length}`, name: 'RunShell', args: { command: 'echo pinned > pinned.txt' } };
    }
    return new Response([
      { admitted: { ref: `${backend}:sim` } }, { event }, { done: true },
    ].map(row => JSON.stringify(row)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;
  await runMissionOutWorker(root, record.missionId, undefined, {
    relay: {
      env, relayPolicy, slotsDir: join(root, 'slots'),
      relay: { url: () => 'http://hq.invalid', token: () => 'sim', fetch: fetchRelay },
    },
  });
  const result = store.read(record.missionId);
  return {
    seen, shipments, status: result?.status, error: result?.error,
    receipt: result?.status === 'completed' ? readFileSync(output, 'utf8') : '',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Relay mission failover, turn limit and fleet retries',
  async run(ctx) {
    ctx.recorder.step('Run the mission worker against scripted relay backends');
    const shipped = await runMission(join(ctx.universeRoot, 'ship'), 'ship');
    const exhausted = await runMission(join(ctx.universeRoot, 'exhaust'), 'exhaust');
    const pinned = await runMission(join(ctx.universeRoot, 'pin'), 'pin');

    ctx.recorder.step('Classify mission failures and rewrite a refused goal');
    const dir = join(ctx.universeRoot, 'conductor');
    mkdirSync(dir, { recursive: true });
    const stale = 'Refused goal without a contract';
    const goal: GoalRow = {
      id, version: '0.4.12', priority: 'P0', kind: 'implement', world: 'fleet',
      title: 'Verify relay mission recovery', done: 'The relay mission ships.', route: 'goal', why: '',
      at: '2026-12-12T00:00:00Z', status: 'autopsy', attempts: 1, triedHosts: [],
      goal: stale, brain: 'llm', contract: simCellContract(id),
      summary: 'mission startup failed before receipt: PrinciplesRefusedError: principles-lint core-edge-proof @launch',
    };
    const ledger: Ledger = { goals: { [id]: goal }, batches: {}, pregates: {} };
    writeFileSync(ledgerPath({ dir }), JSON.stringify(ledger));
    const policy = loadFleetConductorPolicy();
    const ports = { brain: async () => null } satisfies Pick<ConductorPorts, 'brain'>;
    const deps: ConductorDeps = { dir, policy, ports: ports as unknown as ConductorPorts, now: new Date(goal.at), runId: 'sim' };
    nodeAutopsy(deps);
    const routed = readLedger(deps).goals[id];
    await nodeWrite(deps);
    const written = readLedger(deps).goals[id];
    const contract = contractFromDocument(written?.goal ?? '');

    const retries = [
      ['Error: agent exited with code 1: no tool ran on this host', 'relay-no-tool'],
      ['Error: agent exited with code 1: max turns', 'relay-max-turns'],
      ['Error: agent exited with code 1: HQ relay returned no final answer', 'relay-no-answer'],
      ['mission startup failed before receipt: fatal: invalid reference: FETCH_HEAD', 'checkout-race'],
    ].map(([summary, expected]) => ({ expected, ...classifyEnvelope(summary!, policy) }));

    const checks = {
      failoverShips: shipped.seen.join(',') === 'first,second,second' && shipped.status === 'completed'
        && shipped.shipments.length === 1 && shipped.shipments[0]?.content === 'Hello' && shipped.shipments[0]?.exactHead
        && shipped.receipt.includes('https://hq.invalid/pull/17'),
      attemptsBounded: exhausted.seen.join(',') === 'first,second,third' && exhausted.status === 'failed'
        && exhausted.shipments.length === 0 && exhausted.error?.includes('no tool ran on this host'),
      pinnedAtTurnLimit: pinned.seen.length === 200 && pinned.seen.every(backend => backend === 'first')
        && pinned.status === 'failed' && pinned.shipments.length === 0 && pinned.error?.includes('max turns')
        && readFileSync(join(ctx.universeRoot, 'pin', 'work', 'pinned.txt'), 'utf8') === 'pinned\n',
      refusedGoalRewritten: routed?.status === 'routed' && routed.attempts === 2
        && routed.cls === 'launch-contract-refused' && routed.goal === undefined && routed.brain === undefined
        && written?.status === 'written' && !written.goal?.includes(stale)
        && 'value' in contract && contract.value.core[0]?.claim === 'FLEET-RELAY-MISSION-YIELD meets its done-when' && !contract.incomplete,
      retryClasses: retries.every(row => row.cls === row.expected && row.action === 'retry' && row.organ === null),
    };
    ctx.recorder.event('fleet.relay-mission-yield', { checks, retries, failover: shipped.seen, exhausted: exhausted.seen, pinnedTurns: pinned.seen.length });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, diff: `Relay mission yield checks failed: ${failed.join(', ')}` } : { ok: true };
  },
}];
