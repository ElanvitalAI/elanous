// PULL-ROAD-GETS-WORK (12-29: 110 checks waited and a server of the pull road, ready since minutes, was given none).
// Such a server has no ssh and is in no server list: that would start repairs over ssh. So the desk reads it from the guardian's own list, and
// gives it a check only when no ordinary server took it. One check at a time, like its worker.
import { loadCapacityPolicy } from '../resource-facts/capacity.js';
import { loadLandChecksPolicy } from '../../land-graph/land-checks-remote.js';
import type { SpotPolicy, SpotWorker } from '../../res-graphs/spot-workers.js';

export interface PullSeat { readonly host: string; /** its memory holds the type check of a full check */ readonly types: boolean }

export function pullSeatsOf(workers: readonly SpotWorker[], policy: Pick<SpotPolicy, 'offers' | 'replaceOffers' | 'drillOffer'>, now: number): PullSeat[] {
  const slots = loadLandChecksPolicy().slots, maxAgeMs = loadCapacityPolicy().maxFactAgeMin * 60_000;
  return workers.filter(w => w.transport === 'gateway' && w.market === 'spot' && w.state === 'ready' && !!w.instanceId && w.stage !== 'high-risk' && !!w.roles?.includes('gate')
    && !w.endedAt && !w.notice && !w.quarantineRetiring && !w.parkJobs && now - (w.lastHeartbeat ?? 0) <= maxAgeMs)
    .flatMap(w => {
      const total = [...policy.offers, ...policy.replaceOffers, policy.drillOffer].find(o => o.id === w.offerId)?.memGb;
      if (!slots || !total) return []; // a server of unknown memory gets nothing
      // What the memory box of a check gives there (scripts/land/check-box.sh). 12-29: a full check on 32 GB got 15 and ended «not measured».
      const box = Math.min(slots.boxGb ?? total, Math.max(total - slots.memReserveGb, Math.floor(total / 2)));
      return box >= (slots.memGb.gates ?? slots.memGb.tsc) ? [{ host: w.host, types: box >= slots.memGb.tsc }] : [];
    });
}

/** The live ones. An unreadable list gives none: the other servers are served as before. */
export function livePullSeats(now: number, seatState?: string): PullSeat[] {
  try {
    const { loadFleet, loadSpotPolicy } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
    const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
    const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
    return pullSeatsOf(loadFleet(resRoot(seatState ?? process.env.ELANOUS_SEAT_STATE ?? seatStateRoot())).workers, loadSpotPolicy(), now);
  } catch (error) { console.warn('Pull-road servers unread', error); return []; }
}
