// BATON-RETURN-NOT-TIED-TO-UPDATE-ALL synthetic E4 (대표 12-01 10:2x): update-all hands OP → TC and is killed before its giveBack;
// the deadline passes (incident opens and stays open while TC holds the lease); the new OP comes back in place (same pid,
// newer startedAt, desired build) → the server's own watch returns the lease and resolves the incident. Real BatonLease ·
// real kit/incident ledger (policy.yaml) in a temp root · the real liaison map for the owner.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, resolve, type IncidentIo } from '../kit/incident/index.js';
import { BatonLease, opBackOnDesired, type BatonEvent, type OpRowProbe } from './baton.js';
import { BatonWatch } from './baton-watch.js';
import { updateAllIncidentOwner } from './update-all-incident.js';

const DESIRED = 'f5822b4a9519'.padEnd(40, '0');
const OLD = 'c'.repeat(40);

test('opBackOnDesired: only a live OP TUI on the desired installed build that registered after the hand', () => {
  const hand = 1_000;
  const op = (o: Partial<OpRowProbe>): OpRowProbe => ({ kind: 'tui', alive: true, seat: 'OP', startedAt: 2_000, build: { sha: DESIRED, source: 'installed' }, ...o });
  expect(opBackOnDesired([op({})], DESIRED, hand)).toBe(true);
  expect(opBackOnDesired([op({ startedAt: 900 })], DESIRED, hand)).toBe(false);          // the old OP row (before the hand)
  expect(opBackOnDesired([op({ build: { sha: OLD, source: 'installed' } })], DESIRED, hand)).toBe(false);
  expect(opBackOnDesired([op({ alive: false })], DESIRED, hand)).toBe(false);
  expect(opBackOnDesired([op({ seat: 'TC' })], DESIRED, hand)).toBe(false);
  expect(opBackOnDesired([op({ build: { sha: DESIRED, source: 'dev' } })], DESIRED, hand)).toBe(false);
  expect(opBackOnDesired([op({})], undefined, hand)).toBe(false);
  // A new OP that never registered its seat is named by its seats/OP folder; another folder is not OP.
  expect(opBackOnDesired([op({ seat: null, workdir: '/w/seats/OP' })], DESIRED, hand)).toBe(true);
  expect(opBackOnDesired([op({ seat: null, workdir: '/w/seats/TC' })], DESIRED, hand)).toBe(false);
});

test('E4: update-all killed after the hand → missed deadline opens one RELEASE-ROCKET incident that stays open → new OP in place → server returns the lease and resolves it', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-watch-'));
  try {
    const { policy } = loadIncidentPolicy();
    expect(policy).not.toBeNull();
    const io: IncidentIo = { stateRoot: root, policy: policy!, notify: () => {} };
    let now = Date.parse('2026-12-01T08:58:00Z');
    const audit: BatonEvent[] = [];
    const lease = new BatonLease(e => audit.push(e), () => now);
    let rows: OpRowProbe[] = [{ kind: 'tui', alive: true, seat: 'OP', startedAt: now - 3_600_000, build: { sha: OLD, source: 'installed' } }];
    const log: string[] = [];
    const watch = new BatonWatch(lease, {
      rows: () => rows,
      desired: () => DESIRED,
      incidents: () => ({ raise: (i, at) => raise(io, i, at), resolve: (k, m, at) => resolve(io, k, m, at) }),
      ownerOf: key => updateAllIncidentOwner(key),
      returnLease: source => lease.autoReturn(source),
      log: line => log.push(line),
    }, () => now);
    const step = () => watch.step(lease.tick());

    lease.autoHand('update-all migration to f5822b4a9519', 'TC');
    // update-all is killed here (rail rc 124): no giveBack ever comes. The old OP is still the only OP row.
    for (let i = 0; i < 16; i++) { now += 60_000; step(); }
    expect(lease.active()?.acting).toBe('TC');
    let open = readIncidents(io).filter(i => i.key === 'els-baton-return-missed:OP');
    expect(open.map(i => [i.owner, i.state])).toEqual([['RELEASE-ROCKET', 'detected']]);
    // An hour later TC still holds it and the incident is still open (not a one-time alert).
    for (let i = 0; i < 60; i++) { now += 60_000; step(); }
    expect(lease.active()?.acting).toBe('TC');
    open = readIncidents(io).filter(i => i.key === 'els-baton-return-missed:OP');
    expect(open.map(i => i.state)).toEqual(['detected']);
    // The new OP came back in place on the desired build (same pid, newer startedAt) — nobody calls giveBack.
    rows = [{ kind: 'tui', alive: true, seat: 'OP', startedAt: now - 5_000, build: { sha: DESIRED, source: 'installed' } }];
    now += 15_000; step();
    expect(lease.active()).toBeNull();
    expect(audit.map(e => e.action).filter(a => a !== 'auto-extend')).toEqual(['auto-hand', 'auto-return']);
    expect(readIncidents(io).filter(i => i.key === 'els-baton-return-missed:OP').map(i => i.state)).toEqual(['resolved']);
    expect(log).toContain('auto-return by server probe (OP on desired build)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the liaison map owns the missed-return incident: RELEASE-ROCKET, OP subscribes', () => {
  expect(updateAllIncidentOwner('els-baton-return-missed:OP')).toBe('RELEASE-ROCKET');
});
