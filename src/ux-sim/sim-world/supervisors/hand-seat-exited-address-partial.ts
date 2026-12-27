// Partial proof: an exited address cannot hide the surviving holder on another host.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { handStallCandidates, reconcileHandHolders } from '../../../kit/hand-stall/live.js';
import { bindRemoteSeatRow } from '../../../loops/msg-wake.js';
import { readSeatRegistry } from '../../../loops/seat-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-SEAT-EXITED-ADDRESS-PARTIAL',
  title: 'An exited hand address does not hide another host’s live holder',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'seat-state');
      mkdirSync(root, { recursive: true });
      const seat = 'HAND-01';
      const { registryFile } = bindRemoteSeatRow(seat, 'old-host', 'els:w/t/old', { seatStateRoot: root });
      const census = { profiles: [{ id: seat, body: 'hand', address: 'old-host:w/t/old' }], sourceErrors: [], unobserved: [] };
      const old = { seat, address: 'old-host:w/t/old', host: 'old-host', reach: 'up', state: 'exited' };
      const live = { seat, address: 'new-host:w/t/live', host: 'new-host', reach: 'up', state: 'running', driveHolder: true };
      const pick = (rows: readonly Record<string, unknown>[] | null) => handStallCandidates(census as unknown as Parameters<typeof handStallCandidates>[0], rows);
      const noHolder = pick([old, { ...live, driveHolder: false }]);
      assert.equal(noHolder.candidates?.[0]?.address, 'new-host:w/t/live');
      assert.equal(noHolder.candidates?.[0]?.duplicateTabs, 0);
      const result = pick([old, live]);
      reconcileHandHolders(result.candidates!, root);
      const registry = readSeatRegistry(registryFile);
      assert.equal(registry.status, 'ready');
      if (registry.status !== 'ready') throw new Error('registry not readable');
      assert.equal(registry.registry.seats[0]?.host, 'new-host');
      assert.equal(registry.registry.seats[0]?.target, 'els:w/t/live');
      assert.equal(pick([old]).candidates?.length, 0);
      assert.equal(pick(null).candidates, null);
      assert.equal(reconcileHandHolders(result.candidates!, root)?.written, false);
      ctx.recorder.event('hand-seat.exited-address-reconciled', { scene: ctx.scenarioId });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error instanceof Error ? error.stack : error) }; }
  },
}];
