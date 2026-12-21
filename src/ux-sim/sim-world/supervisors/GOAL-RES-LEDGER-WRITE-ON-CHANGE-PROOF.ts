// RES-LEDGER-WRITE-ON-CHANGE — the guardian pulse used to append a world-actor row for every observed probe and a
// world-host-observation row for every lease/self-probe, including a pulse that changed nothing (12-18 · 219MB · 230k rows).
// This scene drives the real writers (hostFactsEvents · recordHostObservations · leaseProbeObservations · selfProbe) on a
// test ledger. Numbers come from graphs/policies/actor-contract.yaml (heartbeat_refresh_min) and host-liveness.yaml.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { parse } from 'yaml';
import { FACTS_REFRESH_MS, writeHostFacts, type HostProbe } from '../../../guardian-agent/hosts.js';
import { leaseProbeObservations, loadHostObservationPolicy, recordHostObservations, selfProbe } from '../../../kit/host-liveness/observations.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';


const T0 = Date.parse('2026-12-18T10:00:00.000Z');
const MIN = 60_000;
const HOUR = 60;

function pulseEveryMin(): number {
  const doc = parse(readFileSync(new URL('../../../../graphs/loop-agents/guardian/agent.yaml', import.meta.url), 'utf8')) as { policies?: { pulse_every_min?: unknown } };
  const n = doc.policies?.pulse_every_min;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error('guardian policies.pulse_every_min must be an integer ≥ 1');
  return n;
}

const full = (host: string): HostProbe => ({ host, reachable: true, load1: 4, ncpu: 16, memAvailGb: 8, diskFreeMb: 2048 });

function count(path: string, event: string): number {
  return readResourceLedger(path).filter(e => (e as { event: string }).event === event).length;
}

/** Sixty minutes of an unchanged observed probe: one opening row, then one keepalive row per refresh interval. */
function actorRows(path: string, refreshMs: number, probe: HostProbe): { rows: number; keepalives: number } {
  const probes = [probe, probe];
  let rows = writeHostFacts(probes, new Date(T0), path);
  const pulses = HOUR;
  for (let i = 1; i <= pulses; i++) rows += writeHostFacts(probes, new Date(T0 + i * MIN), path);
  return { rows, keepalives: Math.floor((60 * MIN) / refreshMs) };
}

/** The same lease fact every minute, and a self-probe that repeats it, for an hour. */
function observationRows(path: string, pulseMin: number, host: string): { probe: number; ssh: number; tailnet: number } {
  const policy = loadHostObservationPolicy();
  const ssh = ((_cmd: string, args: string[]) => (args.at(-1) === 'exit 0' ? { status: 0, stderr: '' } : { status: 1, stderr: 'no' })) as never;
  for (let i = 0; i <= HOUR; i++) {
    const at = new Date(T0 + i * MIN);
    recordHostObservations(leaseProbeObservations([{ host, reachable: true }], at.toISOString()), path);
    if (i % pulseMin === 0) recordHostObservations(selfProbe(host, policy, at, { tailnet: () => 'online', ssh }), path);
  }
  const rows = readResourceLedger(path) as Array<{ event: string; signal?: string }>;
  const n = (signal: string) => rows.filter(e => e.event === 'world-host-observation' && e.signal === signal).length;
  return { probe: n('probe'), ssh: n('ssh'), tailnet: n('tailnet') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RES-LEDGER-WRITE-ON-CHANGE-PROOF',
  title: 'C1 E1 U1 — unchanged observed probes and repeated lease/self-probes write only on change or keepalive',
  async run(ctx) {
    const refreshMs = FACTS_REFRESH_MS;
    const pulseMin = pulseEveryMin();
    const root = mkdtempSync(join('/tmp', 'res-ledger-woc-scene-'));
    try {
      const path = join(root, 'events.jsonl');
      writeFileSync(path, '');
      const host = `fixture-${ctx.seed}`;
      const probe = { ...full(host), paid: false, factsOnly: ctx.seed % 2 === 0 };
      const actors = actorRows(path, refreshMs, probe);
      // E1: the same pulse offered twice (lease facts already written, then the observed-probe rewrite) appends nothing.
      const again = writeHostFacts([probe], new Date(T0 + HOUR * MIN), path);
      const observed = {
        refreshMin: refreshMs / MIN,
        actorRows: actors.rows,
        actorBound: 1 + actors.keepalives,
        observations: observationRows(path, pulseMin, host),
        projectedDailyBytes: readFileSync(path).length * 24,
        dailyBudget: opsNumber('actor-contract.yaml#guardian_daily_bytes', ctx.universeRoot),
        samePulseSuppressed: again === 0,
        worldActor: count(path, 'world-actor'),
      };
      // An offline lease and the self-probe report the same tailnet fact, but SSH is independent.
      const at = new Date(T0 + HOUR * MIN + 1);
      const offline = leaseProbeObservations([{ host, reachable: false, why: 'tailnet offline' }], at.toISOString());
      const self = selfProbe(host, loadHostObservationPolicy(), at, {
        tailnet: () => 'offline', ssh: (() => ({ status: 255, stderr: 'offline' })) as never,
      });
      const before = count(path, 'world-host-observation');
      const recorded = recordHostObservations(offline, path) && recordHostObservations(self, path);
      const added = count(path, 'world-host-observation') - before;
      const changed = writeHostFacts([{ ...probe, load1: 7 }], at, path);
      // lease probe every minute → one row per keepalive. self-probe on the guardian pulse cadence → one row per probe
      // when that cadence is already past the keepalive, and the second call in the same pulse appends nothing.
      const probeBound = 1 + Math.floor((HOUR * MIN) / refreshMs);
      const selfProbeBound = Math.floor(HOUR / pulseMin) + 1;
      const within = observed.actorRows === observed.actorBound
        && observed.observations.probe === probeBound
        && observed.observations.ssh === selfProbeBound
        && observed.observations.tailnet === selfProbeBound
        && observed.projectedDailyBytes <= observed.dailyBudget
        && recorded && added === 2 && changed === 1
        && observed.samePulseSuppressed
        && observed.worldActor === observed.actorBound;
      ctx.recorder.event('res-ledger.write-on-change', { ...observed, added, changed });
      return within ? { ok: true } : { ok: false, reason: 'ledger rows exceeded the keepalive bound', diff: JSON.stringify({ ...observed, added, changed }) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
