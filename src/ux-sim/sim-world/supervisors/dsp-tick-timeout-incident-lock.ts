import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, tick } from '../../../kit/incident/index.js';
import { signalHeldIncident } from '../../../kit/incident/signal-fixture.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'DSP-TICK-TIMEOUT-INCIDENT-LOCK';
const now = new Date('2026-12-14T06:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ID, title: 'Watchdog termination and recovery during a blocked incident commit', async run(ctx) {
    const result = await signalHeldIncident(ctx.universeRoot);
    const policy = loadIncidentPolicy().policy!;
    const recovered = raise({ stateRoot: ctx.universeRoot, policy: { ...policy, lockStaleEmptyMs: null } },
      { key: 'recovered-after-term', by: 'DSP', detail: 'fixture' }, now).outcome;
    const clean = !existsSync(join(ctx.universeRoot, 'incidents', 'incident.lock'));
    const evidence = { ...result, recovered, clean };
    ctx.recorder.event('incident-sigterm', evidence);
    return { ok: result.held && result.exit === 137 && !result.lockAbsent && recovered === 'opened' && clean,
      diff: JSON.stringify(evidence) };
  } },
  { id: `${ID}-EDGES`, title: 'Dead PID recovery and a producer during incident planning', async run(ctx) {
    const root = ctx.universeRoot;
    const policy = loadIncidentPolicy().policy!;
    const io = { stateRoot: root, policy };
    const waitMs = policy.lockPollMs!;
    let waited = false;
    const killed = await signalHeldIncident(root, 'SIGKILL', () => {
      const start = performance.now();
      const contender = raise({ ...io, policy: { ...policy, lockWaitMs: waitMs } },
        { key: 'contender', by: 'DSP', detail: 'fixture' }, now);
      const elapsed = performance.now() - start;
      waited = contender.error === 'ledger busy' && elapsed >= waitMs && elapsed < policy.lockWaitMs;
    });
    const recovered = raise(io, { key: 'recovered', owner: 'DSP', by: 'DSP', detail: 'fixture' }, now).outcome;
    let producer = '';
    const later = new Date(now.getTime() + Math.max(...Object.values(policy.clockMin)) * 60_000);
    const result = tick(io, later, { only: i => {
      if (!producer) {
        const child = Bun.spawnSync([process.execPath, '-e', `
          import { loadIncidentPolicy, raise } from ${JSON.stringify(new URL('../../../kit/incident/index.ts', import.meta.url).pathname)};
          const row = raise({ stateRoot: process.argv[1], policy: loadIncidentPolicy().policy },
            { key: 'producer', by: 'OTHER', detail: 'fixture' }, new Date(process.argv[2]));
          console.log(row.outcome);
        `, root, later.toISOString()], { env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root } });
        producer = child.stdout.toString().trim();
      }
      return i.key === 'recovered';
    } });
    const clean = !existsSync(join(root, 'incidents', 'incident.lock'));
    const evidence = { killed, waited, recovered, producer, climbed: result.climbed.length, clean };
    ctx.recorder.event('incident-recovery', evidence);
    return { ok: killed.held && killed.exit === 137 && !killed.lockAbsent && waited && recovered === 'opened' &&
      producer === 'opened' && result.climbed.length === 1 && clean, diff: JSON.stringify(evidence) };
  } },
  { id: `${ID}-EVENT`, title: 'Failed delivery survives the ladder commit and retries once', async run(ctx) {
    const policy = loadIncidentPolicy().policy!;
    const io = { stateRoot: ctx.universeRoot, policy };
    raise(io, { key: 'delivery', owner: 'DSP', coordinator: 'TC', by: 'DSP', detail: 'fixture' }, now);
    const later = new Date(now.getTime() + Math.max(...Object.values(policy.clockMin)) * 60_000);
    const first = tick({ ...io, notify: () => { throw new Error('mail offline'); } }, later);
    const sent: string[] = [];
    const secondIo = { ...io, notify: (n: { dedupeKey: string }) => { sent.push(n.dedupeKey); } };
    const retry = tick(secondIo, later);
    tick(secondIo, later);
    const clean = !existsSync(join(ctx.universeRoot, 'incidents', 'incident.lock'));
    const evidence = { climbed: first.climbed, retryClimbed: retry.climbed, sent, clean };
    ctx.recorder.event('incident-delivery', evidence);
    return { ok: first.climbed.join() === 'delivery→TC' && !retry.climbed.length &&
      sent.join() === 'incident:delivery:2026-12-14T06:00:00.000Z:1' && clean, diff: JSON.stringify(evidence) };
  } },
];
