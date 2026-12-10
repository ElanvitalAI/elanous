import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { hostRowOf } from '../../../resource-ledger/host-registry.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hostsByTag } from '../../../kit/resource-facts/route.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { infraOf, type InfraSource } from '../../../kit/coord-homeostasis/index.js';
import { loadHomeostasisPolicy } from '../../../kit/coord-homeostasis/live.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const ID = 'GUARDIAN-SPOT-TAILNET-JOIN-PROOF';
const T0 = new Date('2026-12-09T10:00:00.000Z');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

// 출처: incident record (68 dead spot machines whose stale vm: actors remained active after host: retired).
const DEAD_SPOT_INCIDENT_COUNT = 68;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'GUARDIAN-SPOT-TAILNET-JOIN: retired host:spot-* wins over stale active vm:spot-* (68 dead spot rows -> 0) and stops homeostasis reach storm',
    async run(ctx) {
      const ledgerDir = join(ctx.universeRoot, 'resource-ledger');
      mkdirSync(ledgerDir, { recursive: true });
      const ledgerPath = join(ledgerDir, 'events.jsonl');
      writeFileSync(ledgerPath, '');

      const liveCount = ctx.seed;
      const deadHosts = Array.from({ length: DEAD_SPOT_INCIDENT_COUNT }, (_, i) => `spot-dead-s${ctx.seed}-${String(i).padStart(2, '0')}`);
      const liveHosts = Array.from({ length: liveCount }, (_, i) => `spot-live-s${ctx.seed}-${String(i).padStart(2, '0')}`);

      const events: Parameters<typeof recordWorldEvents>[0][number][] = [];
      for (const [i, host] of deadHosts.entries()) {
        const vmEv = {
          event: 'world-actor' as const,
          at: T0.toISOString(),
          by: 'loop:guardian/onboard',
          actor: {
            id: `vm:${host}`, kind: 'vm' as const, mode: 'owner' as const, host, declaredState: 'live' as const,
            meta: { paid: true, paidApproved: true, preemptible: true, health: 'healthy', registryState: 'active', registryHealth: 'ready', tags: ['role:gate'] },
          },
        };
        const hostEv = {
          event: 'world-actor' as const,
          at: T0.toISOString(),
          by: 'loop:guardian/reconcile',
          actor: {
            id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, host, declaredState: 'off' as const, reason: 'reconcile: no aws instance',
            meta: { health: 'unhealthy', registryState: 'retired', registryHealth: 'retired', tags: [] },
          },
        };
        // Mix actor arrival order (vm-then-host and host-then-vm) to verify order invariance (E2).
        if (i % 2 === 0) events.push(vmEv, hostEv);
        else events.push(hostEv, vmEv);
      }

      for (const [i, host] of liveHosts.entries()) {
        const vmEv = {
          event: 'world-actor' as const,
          at: T0.toISOString(),
          by: 'loop:guardian/onboard',
          actor: {
            id: `vm:${host}`, kind: 'vm' as const, mode: 'owner' as const, host, declaredState: 'live' as const,
            meta: { paid: true, paidApproved: true, preemptible: true, health: 'healthy', registryState: 'active', ...(i % 2 === 0 ? { registryHealth: 'ready' } : {}), tags: ['role:gate'] },
          },
        };
        events.push(vmEv);
        if (i % 2 === 0) {
          events.push({
            event: 'world-actor' as const,
            at: T0.toISOString(),
            by: 'loop:guardian/pulse',
            actor: {
              id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, host, declaredState: 'live' as const,
              meta: { paid: true, paidApproved: true, preemptible: true, health: 'healthy', registryState: 'active', registryHealth: 'ready', tags: ['role:gate'] },
            },
          });
        }
      }

      recordWorldEvents(events, ledgerPath);
      const actors = foldWorld(readResourceLedger(ledgerPath), T0).actors;

      // C1 + E1 + E2: hostRowOf and resolveFacts pick host: over vm: and fall back to vm: when alone.
      if (hostRowOf(actors, deadHosts[0]!)?.state !== 'retired') return fail('hostRowOf-not-retired', hostRowOf(actors, deadHosts[0]!));
      if (hostRowOf(actors, liveHosts[0]!)?.state !== 'active') return fail('hostRowOf-live-not-active', hostRowOf(actors, liveHosts[0]!));

      const facts = resolveFacts({ actors, policy: null, now: T0 });
      const activeSpots = facts.hosts.filter(h => h.host.startsWith('spot-'));
      const retiredSpots = (facts.retiredHosts ?? []).filter(h => h.host.startsWith('spot-'));

      // U1 + C2: active spot count equals live AWS instances; all 68 dead spots retired out of active hosts (68 -> 0).
      if (activeSpots.length !== liveCount) return fail('active-spot-count-mismatch', { got: activeSpots.map(h => h.host), wantCount: liveCount });
      if (activeSpots.some(h => deadHosts.includes(h.host))) return fail('dead-spot-leaked-into-hosts', activeSpots.filter(h => deadHosts.includes(h.host)).map(h => h.host));
      if (retiredSpots.length !== DEAD_SPOT_INCIDENT_COUNT) return fail('retired-spot-count-mismatch', { got: retiredSpots.length, want: DEAD_SPOT_INCIDENT_COUNT });

      const schema = loadHostTagSchema();
      const gateHosts = hostsByTag('role:gate', { facts, schema }).filter(h => h.startsWith('spot-'));
      if (gateHosts.some(h => deadHosts.includes(h))) return fail('dead-spot-in-tag-selector', gateHosts);

      // C2 + U1: homeostasis infra reach evaluates only live spots (<= liveHosts), zero dead spots probed.
      const policy = loadHomeostasisPolicy();
      const src: InfraSource = {
        ok: true,
        at: T0.toISOString(),
        rows: activeSpots.map(h => ({ kind: 'host', id: h.host, status: 'ok', facts: { ratio: 0.25 } })),
      };
      const reachReadings = infraOf(src, policy, T0, {}).filter(r => r.cls === 'reach' && r.subject.startsWith('spot-'));
      if (reachReadings.length !== liveCount) return fail('reach-count-mismatch', { got: reachReadings.length, want: liveCount });
      if (reachReadings.some(r => deadHosts.includes(r.subject) || r.state === 'fail')) return fail('reach-storm-persists', reachReadings);

      ctx.recorder.event('spot-tailnet-join', { activeSpots: activeSpots.length, retiredSpots: retiredSpots.length, reachReadings: reachReadings.length });
      return { ok: true };
    },
  },
];
