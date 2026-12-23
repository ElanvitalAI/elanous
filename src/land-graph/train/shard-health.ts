import { appendRxOnce, loadElanLedgerPolicy, rxPath, rxRow } from '../../kit/elan-ledger/index.js';
import { hostObservation, loadHostObservationPolicy } from '../../kit/host-liveness/observations.js';
import { withOpsValues } from '../../kit/ops-values/live.js';
import type { WorldHostObservationEvent, WorldLedgerEvent } from '../../resource-ledger/world-ledger-events.js';
import { readResourceLedgerShared, recordWorldEventsWith, resourceLedgerPath, type ResourceLedgerEvent } from '../../resource-ledger/resource-ledger.js';

type Limits = { after: number; windowMin: number; slotFullMin?: number };

/** The bench as it stands now: the shipped policy under the ops ledger. */
export function benchLimits(stateRoot: string, defaults: Limits): Required<Limits> {
  const doc = { check: { host_unmeasured_bench: { after: defaults.after, window_min: defaults.windowMin, slot_full_min: defaults.slotFullMin ?? defaults.windowMin } } };
  const cfg = (withOpsValues('land-train-check.yaml', doc, { stateRoot }) as typeof doc).check.host_unmeasured_bench;
  return { after: cfg.after, windowMin: cfg.window_min, slotFullMin: Math.min(cfg.slot_full_min, cfg.window_min) };
}

/** A capacity hold belongs to train placement only. Guardian remains the sole writer of registry health. */
export function shardHealth(events: readonly (ResourceLedgerEvent | WorldHostObservationEvent)[], now: number, limits: Limits) {
  const hosts = new Map<string, { failures: number; until: number }>();
  const windowMs = limits.windowMin * 60_000;
  for (const e of events) {
    if (e.event !== 'world-host-observation') continue;
    const at = Date.parse(e.at);
    if (!(at <= now && at > now - windowMs)) continue;
    const state = hosts.get(e.host) ?? { failures: 0, until: 0 };
    if (e.signal === 'train-shard' && !e.ok) {
      if (e.source === 'train:quarantine') state.until = at + windowMs;
      else if (e.source === 'train:failure') state.failures++;
      hosts.set(e.host, state);
    } else if (state.until && at > state.until - windowMs && e.ok && e.by === 'GUARDIAN'
        && (e.signal === 'probe' || e.signal === 'ssh')) hosts.delete(e.host);
  }
  return hosts;
}

export function trainShardHealth(stateRoot: string, defaults: Limits, clock = Date.now) {
  const path = resourceLedgerPath(stateRoot);
  const limits = benchLimits(stateRoot, defaults);
  return {
    slotFullMin: limits.slotFullMin,
    blocked() {
      const states = shardHealth(readResourceLedgerShared(path), clock(), limits);
      return new Set([...states].filter(([, s]) => s.until).map(([host]) => host));
    },
    fail(host: string, shard: string, detail: string) {
      const now = new Date(clock());
      const at = now.toISOString();
      const symptom = `${host} · ${shard} · ${detail}`.slice(0, 300);
      // Decide and append under the same world lock, including concurrent prefix checks.
      let quarantine = false;
      const added = recordWorldEventsWith(path, events => {
        const state = shardHealth(events, +now, limits).get(host);
        if (state?.until) return [];
        quarantine = (state?.failures ?? 0) + 1 >= limits.after;
        // As in recordHostObservations, validated observations travel on the world
        // append door but are deliberately outside foldWorld's event union.
        return [hostObservation({ host, signal: 'train-shard', ok: false, at, by: 'TRAIN-MANAGER',
          source: quarantine ? 'train:quarantine' : 'train:failure', detail: symptom })] as unknown as WorldLedgerEvent[];
      });
      if (!quarantine || !added.length) return;
      const p = loadElanLedgerPolicy();
      appendRxOnce(rxPath(stateRoot, 'guardian', {}, p), [rxRow({
        id: `train-shard:${host}:${at}`, elan: 'TRAIN-MANAGER', actor: 'GUARDIAN', kpi: 'host_health',
        door: 'world.host.health-tick', symptom, due: new Date(+now + p.rx.handoffDueMin * 60_000).toISOString(),
        verify: `probe:host-health:${host}=${loadHostObservationPolicy().readyHealth}`,
      }, now, p)]);
    },
  };
}
