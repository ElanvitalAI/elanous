// GUARDIAN-SPOT-TAILNET-JOIN — retired host: spot rows leave hosts and stop FED-AUDITOR reach storms
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). run() drives the real registry fold and
// resource-facts resolver against a fake world ledger in ctx.universeRoot.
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
import type { WorldLedgerEvent } from '../../../resource-ledger/world-ledger-events.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-09T10:00:00.000Z');
// Independent of the product: the incident left 68 dead spot machines in the host list.
const DEAD_SPOT_COUNT = 68;

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

type ActorEvent = Extract<WorldLedgerEvent, { event: 'world-actor' }>;

function actor(kind: 'host' | 'vm', host: string, retired: boolean, by: string): ActorEvent {
  return {
    event: 'world-actor',
    at: T0.toISOString(),
    by,
    actor: {
      id: `${kind}:${host}`,
      kind,
      mode: 'owner',
      registered: true,
      host,
      declaredState: retired ? 'off' : 'live',
      ...(retired ? { reason: 'reconcile: no aws instance' } : {}),
      meta: retired
        ? { health: 'unhealthy', registryState: 'retired', registryHealth: 'retired', tags: [] as string[] }
        : { paid: true, paidApproved: true, preemptible: true, health: 'healthy', registryState: 'active', registryHealth: 'ready', tags: ['role:gate', 'cloud:aws'] },
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUARDIAN-SPOT-TAILNET-JOIN',
    title: 'retired host: spot rows leave hosts and stop FED-AUDITOR reach storms',
    async run(ctx) {
      const ledgerDir = join(ctx.universeRoot, 'resource-ledger');
      mkdirSync(ledgerDir, { recursive: true });
      const ledgerPath = join(ledgerDir, 'events.jsonl');
      writeFileSync(ledgerPath, '');

      // Live AWS spot count is the seed (1..5). Dead count is the incident literal, not a product read-back.
      const liveCount = ctx.seed;
      const deadHosts = Array.from({ length: DEAD_SPOT_COUNT }, (_, i) => `spot-dead-${String(i).padStart(2, '0')}`);
      const liveHosts = Array.from({ length: liveCount }, (_, i) => `spot-live-${String(i).padStart(2, '0')}`);
      const vmOnly = 'spot-fresh';

      const events: ActorEvent[] = [];
      deadHosts.forEach((host, i) => {
        const vm = actor('vm', host, false, 'loop:guardian/onboard');
        const hostRow = actor('host', host, true, 'loop:guardian/reconcile');
        // E2: both arrival orders must retire the machine.
        if (i % 2 === 0) events.push(vm, hostRow);
        else events.push(hostRow, vm);
      });
      liveHosts.forEach((host, i) => {
        events.push(actor('vm', host, false, 'loop:guardian/onboard'));
        if (i % 2 === 0) events.push(actor('host', host, false, 'loop:guardian/pulse'));
      });
      // E1: a fresh spot with only a vm: actor stays the row (onboarding/ready, still listed).
      events.push(actor('vm', vmOnly, false, 'loop:guardian/onboard'));

      recordWorldEvents(events, ledgerPath);
      const actors = foldWorld(readResourceLedger(ledgerPath), T0).actors;

      const deadRow = hostRowOf(actors, deadHosts[0]!);
      if (deadRow?.state !== 'retired') return fail('host: retire ignored', { state: deadRow?.state ?? null });
      const oddDead = hostRowOf(actors, deadHosts[1]!);
      if (oddDead?.state !== 'retired') return fail('host-then-vm retire ignored', { state: oddDead?.state ?? null });
      const liveRow = hostRowOf(actors, liveHosts[0]!);
      if (liveRow?.state !== 'active' || liveRow.health !== 'ready') return fail('live host: not active·ready', { state: liveRow?.state ?? null, health: liveRow?.health ?? null });
      const fresh = hostRowOf(actors, vmOnly);
      if (fresh?.kind !== 'vm' || fresh.state !== 'active' || fresh.health !== 'ready') return fail('vm-only spot dropped', { kind: fresh?.kind ?? null, state: fresh?.state ?? null, health: fresh?.health ?? null });

      const facts = resolveFacts({ actors, policy: null, ledger: null, now: T0 });
      const activeSpots = facts.hosts.filter(h => h.host.startsWith('spot-')).map(h => h.host).sort();
      const retiredSpots = (facts.retiredHosts ?? []).filter(h => h.host.startsWith('spot-')).map(h => h.host);
      const wantActive = [...liveHosts, vmOnly].sort();
      if (activeSpots.join(',') !== wantActive.join(',')) return fail('spot-* host count != live aws instances', { got: activeSpots.length, want: wantActive.length, leaked: activeSpots.filter(h => h.startsWith('spot-dead-')) });
      if (retiredSpots.length !== DEAD_SPOT_COUNT) return fail('dead spots still in hosts', { retired: retiredSpots.length, want: DEAD_SPOT_COUNT });
      if (facts.hosts.some(h => h.host.startsWith('spot-dead-'))) return fail('68 stale hosts remain', facts.hosts.filter(h => h.host.startsWith('spot-dead-')).length);

      const schema = loadHostTagSchema();
      const listed = hostsByTag('role:gate', { facts, schema }).filter(h => h.startsWith('spot-'));
      if (listed.some(h => h.startsWith('spot-dead-'))) return fail('eln world host ls still shows dead spots', listed.filter(h => h.startsWith('spot-dead-')));
      if (!listed.includes(vmOnly)) return fail('fresh vm-only spot missing from host ls', listed);

      // FED-AUDITOR reach reads only the active host list. A dead spot must not be probed.
      const policy = loadHomeostasisPolicy();
      const src: InfraSource = {
        ok: true,
        at: T0.toISOString(),
        rows: activeSpots.map(id => ({ kind: 'host', id, status: 'ok', facts: { ratio: 0.25 } })),
      };
      const reach = infraOf(src, policy, T0, {}).filter(r => r.cls === 'reach' && r.subject.startsWith('spot-'));
      if (reach.length !== wantActive.length) return fail('FED-AUDITOR reach storm', { reach: reach.length, live: wantActive.length });
      if (reach.some(r => r.subject.startsWith('spot-dead-') || r.state === 'fail')) return fail('retired spot still reached', reach.filter(r => r.subject.startsWith('spot-dead-') || r.state === 'fail').map(r => r.subject));

      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 0, costUsd: 0, timeMs: 0 });
      ctx.recorder.event('spot-tailnet-join', { activeSpots: activeSpots.length, retiredSpots: retiredSpots.length, reach: reach.length });
      return { ok: true };
    },
  },
];
