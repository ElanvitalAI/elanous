import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spotWorld } from '../ux-sim/sim-world/fleet/guardian-spot-workers.js';
import { liveDeps, loadFleet, loadSpotPolicy, nodeFacts, nodeLaunch } from '../res-graphs/spot-workers.js';
import { parseReservations } from '../kit/resource-facts/availability.js';
import { resolveFacts } from '../kit/resource-facts/facts.js';
import { newWorkHold } from '../kit/resource-facts/route.js';

test('spot replacement honors an active reservation before registration and starts after expiry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reserved-spot-'));
  try {
    const offer = loadSpotPolicy().drillOffer;
    const world = spotWorld(root, { prices: { [offer.id]: offer.maxHourlyUsd / 2 } });
    const d = world.deps();
    const host = 'spot-synthetic-held';
    const live = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } });
    expect(live.newWorkHold).toBe(newWorkHold);
    const reservations = parseReservations(`reservations:
  - host: spot-synthetic-held
    reason: capture
    starts_at: '2026-12-14T00:00:00Z'
    expires_at: '2026-12-16T00:00:00Z'
`);
    const factsAt = (date: string) => resolveFacts({
      actors: [], policy: null, tagSchema: null, now: new Date(date), reservations,
    });
    let facts = factsAt('2026-12-15T01:00:00Z');
    expect(facts.hosts.some(row => row.host === host)).toBe(false);
    d.newHost = () => host;
    d.reservedHosts = () => [];
    d.newWorkHold = target => newWorkHold(target, facts);
    await nodeFacts(d);
    const refused = await nodeLaunch(d, offer);
    expect(refused.outcome).toBe('none');
    expect(world.calls.filter(c => c.startsWith('launch:'))).toEqual([]);
    expect(loadFleet(d.root).workers).toEqual([]);
    facts = factsAt('2026-12-16T00:00:00Z');
    const result = await nodeLaunch(d, offer);
    expect(result.outcome).toBe('ok');
    expect(world.calls.filter(c => c.startsWith('launch:')).length).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
