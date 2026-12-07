import { gitLandCount, parseWindow } from '../fed-state/kpi.js';

const landingWindowMs = parseWindow('1h');
export const LAND_SOURCE = `git first-parent ${landingWindowMs / 60_000}m`;

/** Distinct PR numbers from origin/main first-parent subjects ending in (#N). */
export function landedLastHour(now: Date, run?: Parameters<typeof gitLandCount>[2]): number | null {
  return gitLandCount(new Date(now.getTime() - landingWindowMs), now, run);
}

/** Same landing definition, from local midnight through the observation time. */
export function landedToday(now: Date, run?: Parameters<typeof gitLandCount>[2]): number | null {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  return gitLandCount(midnight, now, run);
}

export interface KpiHand {
  readonly seat: string;
  readonly state: 'idle' | 'working' | 'no-pane';
}

/** The strict board/pane observation supplies the candidates. The hand table supplies pane coverage. */
export function countIdleHands(hands: readonly KpiHand[] | null, candidates: readonly string[] | null) {
  const states = hands && new Map(hands.map(hand => [hand.seat.toUpperCase(), hand.state]));
  return {
    idleWithWork: candidates && states
      ? [...new Set(candidates.map(seat => seat.toUpperCase()))].filter(seat => states.get(seat) === 'idle')
      : null,
    noPane: states ? [...states.values()].filter(state => state === 'no-pane').length : null,
  };
}

export async function readKpiHandTable(now: Date): Promise<readonly KpiHand[] | null> {
  try {
    const { federationPanesForPool } = await import('../els/federation-client.js');
    const panes = await federationPanesForPool();
    if (!panes) return null;
    const { liveHandPool } = await import('../seat/hand-pool-live.js');
    return await liveHandPool({ now: now.getTime(), panes, landedPrs: new Set() });
  } catch {
    return null;
  }
}
