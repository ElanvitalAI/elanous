import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { bindRemoteSeatRow } from '../../../loops/msg-wake.js';
import { readSeatRegistry } from '../../../loops/seat-registry.js';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { handStallCandidates, reconcileHandHolders } from '../../../kit/hand-stall/live.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type PaneRow = Record<string, unknown>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-SEAT-ONE-LIVE-TAB',
  title: 'Live hand tabs reconcile with the address book and close only the older non-turn-taking duplicate',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'hand-seat');
    mkdirSync(root, { recursive: true });
    const seat = 'HAND-SCENE', host = 'scene-host';
    const older = `${host}:work/tab/older`;
    const current = `${host}:work/tab/current`;
    const stale = `${host}:work/tab/exited`;
    const census = (address: string) => ({ profiles: [{ id: seat, body: 'hand', address }], sourceErrors: [], unobserved: [] });
    const row = (address: string, extra: PaneRow = {}): PaneRow => ({
      address, host, reach: 'remote', cwd: '/seats/' + seat, state: 'idle', ...extra,
    });

    try {
      const staleRows = [
        row(older),
        row(current),
        row(stale, { state: 'exited' }),
      ];
      const stalePick = handStallCandidates(
        census(stale) as unknown as Parameters<typeof handStallCandidates>[0],
        staleRows,
      ).candidates;
      assert.equal(stalePick?.length, 1, 'stale candidate count');
      assert.equal(stalePick[0]?.address, older, 'stale address must select an active tab');
      assert.equal(stalePick[0]?.duplicateTabs, 1, 'duplicate tab count');
      assert.notEqual(stalePick[0]?.address, stale, 'exited address must not survive');
      ctx.recorder.event('hand.tabs-reconciled', {
        duplicateTabs: stalePick[0]?.duplicateTabs ?? -1,
        chosenAddress: stalePick[0]?.address ?? 'unknown',
        staleAddress: stale,
      });

      const registry = bindRemoteSeatRow(seat, host, `els:work/tab/${older.split('/').pop()}`, {
        seatStateRoot: root,
      });
      const holderRows = [
        row(older, { driveHolder: true }),
        row(current),
        row(stale, { state: 'exited' }),
      ];
      const holderPick = handStallCandidates(
        census(older) as unknown as Parameters<typeof handStallCandidates>[0],
        holderRows,
      ).candidates;
      assert.equal(holderPick?.length, 1, 'holder candidate count');
      reconcileHandHolders(holderPick!, root);
      const afterReconcile = readSeatRegistry(registry.registryFile);
      assert.equal(afterReconcile.status, 'ready', 'address book must be readable');
      assert.equal(afterReconcile.registry.seats.filter(s => s.address === seat).length, 1, 'address book must have one seat');
      assert.equal(afterReconcile.registry.seats.find(s => s.address === seat)?.target, 'els:work/tab/older', 'address book target');

      let liveRows = [
        row(older, { command: ['eln'], viewerCount: 0 }),
        row(current, { command: ['eln'], viewerCount: 0 }),
      ];
      const closeRequests: Array<{ target: string; keep: string; seat: string; idleMs: number }> = [];
      const policy = loadIncidentPolicy().policy!;
      const sanity = async () => sanityTick({
        root,
        ledger: resourceLedgerPath(root),
        now: new Date('2026-12-30T00:00:00Z'),
        apply: true,
        scheduled: true,
        io: { stateRoot: root, policy },
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        panes: () => liveRows as Array<{ host: string; address: string; state: string; cwd?: string; reach?: string; kind?: string; command?: string[]; viewerCount?: number; personKeyAt?: number }>,
        repair: {
          seats: registry.registryFile,
          census: async () => { throw Error('not used by this synthetic pane event'); },
          close: async (_host, guard) => {
            closeRequests.push(guard);
            liveRows = liveRows.filter(pane => pane.address !== `${host}:work/tab/${guard.target}`);
            return true;
          },
        },
      });
      const first = await sanity();
      const firstDuplicate = first.findings.filter(f => f.kind === 'seat-ambiguous');
      assert.equal(first.errors.length, 0, 'sanity must complete');
      assert.equal(firstDuplicate.length, 1, 'two live tabs must be ambiguous');
      assert.equal(closeRequests.length, 1, 'one official close request');
      assert.equal(closeRequests[0]?.target, 'current', 'close target');
      assert.equal(closeRequests[0]?.keep, 'older', 'kept tab');
      assert.equal(closeRequests[0]?.seat, seat, 'close seat');
      assert.equal(closeRequests[0]?.idleMs, 900000, 'idle guard literal');
      assert.deepEqual(liveRows.map(p => p.address), [older], 'newer tab must remain');
      const second = await sanity();
      assert.equal(second.errors.length, 0);
      assert.equal(second.findings.filter(f => f.kind === 'seat-ambiguous').length, 0);
      assert.equal(closeRequests.length, 1);
      const finalRegistry = readSeatRegistry(registry.registryFile);
      assert.equal(finalRegistry.status, 'ready');
      assert.equal(finalRegistry.registry.seats.filter(s => s.address === seat).length, 1);
      assert.equal(finalRegistry.registry.seats.find(s => s.address === seat)?.target, 'els:work/tab/older');
      ctx.recorder.event('hand.duplicate-closed', {
        closed: closeRequests.map(request => request.target),
        kept: liveRows.map(pane => pane.address),
        addressBookTarget: finalRegistry.status === 'ready'
          ? finalRegistry.registry.seats.find(s => s.address === seat)?.target ?? 'missing'
          : 'missing',
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    }
  },
}];
