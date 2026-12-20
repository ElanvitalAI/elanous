import { mkdirSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { acquireSeatDrive, drivePane } from '../../../seat/seat-drive-lease.js';
import { bootSeatDrive, passiveTimer, refuseDuplicateHand } from '../../../tui/seat-drive-wire.js';
import { bindRemoteSeatRow } from '../../../loops/msg-wake.js';
import { readSeatRegistry } from '../../../loops/seat-registry.js';
import { handStallCandidates, reconcileHandHolders } from '../../../kit/hand-stall/live.js';
import { spawnHand, type SpawnDeps } from '../../../kit/hand-spawn/live.js';
import { loadHandsModels, loadHandSpawnPolicy } from '../../../kit/hand-spawn/policy.js';
import { accountKpis } from '../../../kit/stall-elan/contract.js';
import { duplicateTabReading } from '../../../kit/hand-stall/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HAND-TAB-SINGLETON-PROOF', title: 'One hand holder across hosts, passive drain and doctor breach',
  async run({ universeRoot, seed }) {
    const root = join(universeRoot, 'seat-state');
    mkdirSync(root, { recursive: true });
    const seat = 'HAND-' + seed, host = 'node-' + seed;
    const deps = { root, processAlive: () => true };
    const tabs = ['a', 'b'].map(pane => ({ seat, host, pane, address: host + ':w/t/' + pane, reach: 'up' }));
    const { registryFile } = bindRemoteSeatRow(seat, host, 'els:w/t/b', { seatStateRoot: root });
    const census = { profiles: [{ id: seat, body: 'hand', address: tabs[1]!.address }], sourceErrors: [], unobserved: [] };
    try {
      for (const tab of tabs) {
        acquireSeatDrive(seat, { host: hostname(), nonce: tab.pane, pid: seed + (tab.pane === 'a' ? 10 : 11), start: null, workspace: 'w' }, deps, { force: true });
        const rows = tabs.map(t => ({ ...t, driveHolder: t.pane === drivePane(seat, deps) }));
        const boot = bootSeatDrive(() => {}, { ...deps, cwd: join(universeRoot, 'seats', seat), env: { ELANOUS_TRACK: seat, ELANOUS_ELS_PANE: 'c' } as unknown as NodeJS.ProcessEnv });
        assert(boot.passive);
        assert.match(await refuseDuplicateHand(boot, deps) ?? '', new RegExp(' ' + tab.pane + '$'));
        const other = bootSeatDrive(() => {}, { root: join(root, 'remote'), cwd: universeRoot, env: { ELANOUS_TRACK: seat } as unknown as NodeJS.ProcessEnv });
        assert((await refuseDuplicateHand(other, { root: join(root, 'remote') }, async () => rows))?.includes(tab.address));
        const policy = loadHandSpawnPolicy();
        const result = await spawnHand({ name: seat, host: host + '-other', model: Object.keys(policy.models)[0]! }, policy, loadHandsModels(),
          { now: Date.now, registry: { rows: () => [] }, federation: { read: () => null }, panes: async () => rows } as unknown as SpawnDeps,
          () => '', () => '');
        assert.equal(result.outcome, 'refused');
        assert(result.line.includes(tab.address));
        const picked = handStallCandidates(census as unknown as Parameters<typeof handStallCandidates>[0], rows).candidates!;
        reconcileHandHolders(picked, root);
        const read = readSeatRegistry(registryFile);
        assert(read.status === 'ready');
        assert.equal(read.registry.seats[0]?.target, 'els:w/t/' + tab.pane);
        assert.equal(picked[0]?.duplicateTabs, 1);
        assert.equal(accountKpis([duplicateTabReading(picked[0]!.duplicateTabs)], [], {})[0]?.kpi, 'duplicate_hand_tabs');
      }
      let exits = 0, clock = 0;
      const jobs = new Map<number, () => void>();
      const advance = (ms: number) => { clock += ms; for (const [due, fn] of jobs) if (due <= clock) { jobs.delete(due); fn(); } };
      const timer = passiveTimer(() => exits++, ((fn: () => void, ms: number) => {
        jobs.set(clock + ms, fn); return clock + ms;
      }) as unknown as typeof setTimeout, ((id: number) => jobs.delete(id)) as unknown as typeof clearTimeout);
      advance(299999); timer.turn(true); advance(300001);
      assert.equal(exits, 0);
      timer.turn(false); advance(299999); assert.equal(exits, 0);
      advance(1); assert.equal(exits, 1);
      return { ok: true };
    } catch (e) { return { ok: false, diff: String(e instanceof Error ? e.stack : e) }; }
  },
}];
