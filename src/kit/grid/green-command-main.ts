// The node script of `green-command` (graphs/triggers/green-command.yaml): one round at HQ, with HQ's own board, ledger, stamps and servers.
import { existsSync, readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { startedHere } from '../../version/node-script.js';
import { liveDeps, readLedger } from '../fleet-conductor/graph-nodes.js';
import { liveRound } from './green-command-live.js';
import { closedByConductor, liveHands } from './green-hands-live.js';
import { liveTriage } from './green-triage-live.js';

if (startedHere(import.meta)) void (async () => {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT, ctx = p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as Parameters<typeof liveDeps>[0] : {}, fresh = () => liveDeps(ctx), d = fresh();
    const { seatStateRoot } = await import('../../seat/seat-identity.js'), { undoStoreRoot } = await import('../undo-records/store.js'), { resRoot } = await import('../../res-graphs/burst.js'), { loadFleet, spotDaySpendUsd } = await import('../../res-graphs/spot-workers.js');
    const { listChecklist } = await import('../../release-loop/checklist.js'), { boardVersion } = await import('../../release-loop/board-version.js');
    const seat = process.env.ELANOUS_SEAT_STATE ?? seatStateRoot(), at = (path: string): string => path.replace('{seatState}', seat), servers = resRoot(seat);
    console.log(JSON.stringify(await liveRound({
      root: join(d.dir, '../..'), version: boardVersion(), repo: at(d.policy.ship.cwd), stampRoot: undoStoreRoot(), now: Date.now, fresh, load: () => loadavg()[1]!,
      prepare: (dir, main) => liveTriage({ dir, main, root: join(d.dir, '../..'), repo: at(d.policy.ship.cwd), stampRoot: undoStoreRoot() }),
      hands: o => liveHands({ root: join(d.dir, '../..'), repo: at(d.policy.ship.cwd), stampRoot: undoStoreRoot(), main: o.main, view: o.view, board: o.board, needs: o.needs, cards: o.cards, elsewhere: o.elsewhere, minutes: o.minutes, now: Date.now,
        fleet: { dir: o.fleet.dir, goals: () => readLedger(o.fleet).goals }, landed: pr => o.view.round.lastLanded([pr]) !== undefined, closed: closedByConductor(o.fleet) }),
      board: () => listChecklist(boardVersion()).items, locked: at(d.policy.grid.lend.locked), busy: at(d.policy.grid.lend.busy), mainTests: at('{seatState}/OP/plans/green-main-followups.json'),
      // A missing file is not «no server»: loadFleet would say so.
      fleet: () => { if (!existsSync(join(servers, 'spot-workers/fleet.json'))) throw new Error('nobody wrote them down'); return loadFleet(servers); }, daySpend: (fleet, now) => spotDaySpendUsd(fleet as Parameters<typeof spotDaySpendUsd>[0], now),
    })));
  } catch (error) { console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) })); process.exitCode = 1; }
})();
