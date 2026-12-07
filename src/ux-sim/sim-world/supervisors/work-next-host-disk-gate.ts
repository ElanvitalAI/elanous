import { loadHandWtAgePolicy } from '../../../kit/reap/hand-wt-age.js';
import { workNextAcrossBoards } from '../../../kit/work-pull/board-walk.js';
import { workNextDiskSnapshot } from '../../../kit/work-pull/host-disk.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { WorldActorEvent } from '../../../resource-ledger/world-ledger-events.js';
import type { BoardCell, WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORK-NEXT-HOST-DISK-GATE',
  title: 'Disk pressure blocks new work after parking',
  async run(ctx) {
    const at = new Date('2026-12-06T15:00:00Z').toISOString();
    const hand = 'SIM-HAND-A';
    const otherHand = 'SIM-HAND-B';
    const cells = new Map<string, BoardCell>([
      ['PARKED', { id: 'PARKED', title: 'Parked work', status: 'yellow', owner: hand, updatedAt: at }],
      ['READY', { id: 'READY', title: 'Ready work', status: 'yellow', updatedAt: at }],
    ]);
    const floor = loadHandWtAgePolicy().hold.freeMbBelow;
    const events: WorldActorEvent[] = [];
    const rows: Record<string, unknown>[] = [];
    let parked = false;
    let writes = 0;
    const pull = (seat: string, host: string, freeMb: number, held = false) => {
      const event: WorldActorEvent = {
        event: 'world-actor', at, by: 'sim',
        actor: { id: `host:${host}`, kind: 'host', mode: 'owner', host,
          meta: { diskGc: { freeMbNow: freeMb }, diskHold: held ? { since: at, freeMb: floor - 1 } : null } },
      };
      events.push(event);
      ctx.recorder.event('disk-sample', event);
      const disk = workNextDiskSnapshot(host, foldWorld(events, new Date(at)).actors, floor);
      const depsFor = (version: string): WorkNextDeps => ({
        now: () => Date.parse(at), version, scopeOf: () => 'SIM-COORD',
        isJudge: () => false, lastActiveMs: () => undefined,
        cells: () => version === '0.4.7' ? [...cells.values()] : [{ id: 'LATER', title: 'Later work', status: 'yellow', updatedAt: at }],
        blockOf: (cell) => parked && cell.id === 'PARKED' ? 'blocked' : undefined,
        hostDisk: () => disk,
        record: row => { rows.push(row); },
        swap: (id, input) => {
          writes++;
          cells.set(id, { ...cells.get(id)!, owner: input.to });
          return { outcome: 'swapped' };
        },
      });
      return workNextAcrossBoards(seat, { versions: ['0.4.7', '0.4.8'], depsFor });
    };
    const constrainedHost = `sim-disk-${ctx.seed}-a`;
    const healthyHost = `sim-disk-${ctx.seed}-b`;
    if (pull(hand, constrainedHost, floor - 1).code !== 4) {
      return { ok: false, diff: 'Existing work should still return continue.' };
    }
    parked = true;
    ctx.recorder.event('cell-parked', { cell: 'PARKED', seat: hand });
    for (const [freeMb, held] of [[floor - 1, false], [floor, true]] as const) {
      const result = pull(hand, constrainedHost, freeMb, held);
      if (result.code !== 3 || result.blocked !== 'host-disk' || result.tried.length !== 1 || writes !== 0 || rows.at(-1)?.outcome !== 'host-disk-blocked') {
        return { ok: false, diff: `Expected a disk refusal with no assignment writes, got exit ${result.code} and ${writes} writes.` };
      }
    }
    const result = pull(otherHand, healthyHost, floor);
    if (result.code !== 0 || result.cell.id !== 'READY' || cells.get('READY')?.owner !== otherHand) {
      return { ok: false, diff: 'The healthy host should claim the ready cell at the policy floor.' };
    }
    ctx.recorder.event('work-next-results', { rows });
    return { ok: true };
  },
}];
