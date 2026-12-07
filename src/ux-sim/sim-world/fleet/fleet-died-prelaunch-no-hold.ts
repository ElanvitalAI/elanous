// FLEET-DIED-PRELAUNCH-NO-HOLD — harvest releases a host whose batch never started.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  liveDeps, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger,
  type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const host = 'hand-a';
const batch = 'fc-placed';
const now = new Date('2026-12-07T00:00:00Z');

/** The host side of the batch: `prelaunch` = only goals.json (the 12-07 launches) · `dead-pid` = a batch.pid whose process is gone. */
export type RemoteBatch = 'prelaunch' | 'dead-pid';

export function runDiedBatch(dir: string, remote: RemoteBatch) {
  // a fake remote home — the REAL live readBatch port runs; only placement.ssh_argv is swapped for a local hop into that home
  const home = join(dir, 'remote-home');
  const work = join(home, 'fleet-work', batch);
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, 'goals.json'), '[]');
  if (remote === 'dead-pid') writeFileSync(join(work, 'batch.pid'), '999999\n');
  const goal = (id: string, attempts: number): GoalRow => ({
    id, version: '0.4.8', kind: 'implement', world: 'ops', priority: 'P0',
    title: id, done: '', route: 'goal', why: '', status: 'placed', attempts,
    at: now.toISOString(), triedHosts: [], goal: id, batch, host,
  });
  const seed: Ledger = {
    goals: { A: goal('A', 0), B: goal('B', 2) },
    batches: { [batch]: { id: batch, host, goals: ['A', 'B'], at: now.toISOString(), state: 'placed', account: null } },
    pregates: {},
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(seed));
  const hop = join(dir, 'fake-ssh');
  writeFileSync(hop, `#!/bin/bash\nHOME='${home}' exec bash -c "$2"\n`);
  chmodSync(hop, 0o755);
  const policy = loadFleetConductorPolicy();
  const livePort = liveDeps({ input: { vars: { seatState: dir, stateRoot: dir } } } as never,
    { policy: { ...policy, placement: { ...policy.placement, sshArgv: [hop] } } }).ports;
  const launched: string[] = [];
  const ports = {
    hosts: () => [host],
    readBatch: (target: string, id: string) => livePort.readBatch(target, id),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (target: string) => {
      launched.push(target);
      return { ok: true, detail: 'launched' };
    },
  } satisfies Partial<ConductorPorts>;
  const deps: ConductorDeps = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports: ports as unknown as ConductorPorts };
  nodeHarvest(deps);
  const ledger = readLedger(deps);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n')
    .map(line => JSON.parse(line) as { kind: string; batch?: string; host?: string });
  nodePlace({ ...deps, now: new Date('2026-12-07T00:01:00Z') });
  return {
    state: ledger.batches[batch]?.state,
    goals: Object.values(ledger.goals).map(({ status, attempts }) => ({ status, attempts })),
    hold: ledger.hostHolds?.[host],
    prelaunchEvents: events.filter(event => event.kind === 'batch-died-prelaunch')
      .map(({ kind, batch, host }) => ({ kind, batch, host })),
    launched,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-DIED-PRELAUNCH-NO-HOLD',
  title: 'pre-launch death re-queues without holding the host',
  async run(ctx) {
    ctx.recorder.step('harvest-then-place');
    const prelaunch = runDiedBatch(join(ctx.universeRoot, 'prelaunch'), 'prelaunch');
    const deadPid = runDiedBatch(join(ctx.universeRoot, 'dead-pid'), 'dead-pid');
    ctx.recorder.event('fleet.harvest', { prelaunch, deadPid });

    // the dead-PID hold lasts infra_failure.host_cooldown_min (60) from the sim clock 00:00Z
    const heldThrough = '2026-12-07T01:00:00.000Z';
    const goals = [{ status: 'verified', attempts: 0 }, { status: 'verified', attempts: 2 }];
    const checks: [boolean, string][] = [
      [prelaunch.state === 'refused' && deadPid.state === 'refused', 'harvest did not release the placed batches'],
      [JSON.stringify(prelaunch.goals) === JSON.stringify(goals), 'pre-launch death did not preserve both goals and their attempts'],
      [JSON.stringify(deadPid.goals) === JSON.stringify(goals), 'dead PID did not preserve both goals and their attempts'],
      [prelaunch.hold === undefined && prelaunch.launched.join() === 'hand-a', 'pre-launch death blocked placement on the next tick'],
      [deadPid.hold?.until === heldThrough && deadPid.launched.length === 0, 'dead PID did not hold its host'],
      [JSON.stringify(prelaunch.prelaunchEvents) === JSON.stringify([
        { kind: 'batch-died-prelaunch', batch: 'fc-placed', host: 'hand-a' },
      ]) && deadPid.prelaunchEvents.length === 0, 'the pre-launch event did not identify exactly the batch and host that never ran'],
    ];
    const failure = checks.find(([ok]) => !ok);
    return failure ? { ok: false, diff: failure[1], reason: failure[1] } : { ok: true };
  },
}];
