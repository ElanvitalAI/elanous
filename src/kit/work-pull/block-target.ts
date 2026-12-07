import type { ElsResult } from '../../els/core.js';
import { paneSeatOf } from '../../seat/hand-pool-live.js';
import type { BlockTargetPane } from '../../steward/space/cell-block.js';

type PaneListing = {
  readonly panes?: readonly {
    readonly seat?: unknown;
    readonly cwd?: unknown;
    readonly state?: string;
    readonly status?: { readonly state?: string };
  }[];
  readonly hosts?: readonly { readonly reach?: string }[];
  readonly rejectedHosts?: readonly unknown[];
  readonly hostsProblem?: string;
};

/** Only a complete federation listing can establish absence across hosts. */
export function blockTargetPane(
  seat: string,
  answer: Pick<ElsResult, 'exitCode' | 'message'>,
  canonicalSeat: (seat: string) => string,
): BlockTargetPane {
  if (answer.exitCode !== 0) return 'unknown';
  try {
    const target = canonicalSeat(seat);
    const listing = JSON.parse(answer.message) as PaneListing;
    if (!Array.isArray(listing.panes)) return 'unknown';
    let uncertain = false;
    for (const pane of listing.panes) {
      const name = paneSeatOf(pane);
      if (!name || canonicalSeat(name) !== target) continue;
      if (pane.state === 'exited' || pane.status?.state === 'EXITED') continue;
      if (pane.state || pane.status?.state) return 'live';
      uncertain = true;
    }
    if (uncertain || listing.hostsProblem || listing.rejectedHosts?.length
      || !listing.hosts?.length || !listing.hosts.every((host) => host.reach === 'up' || host.reach === 'local')) {
      return 'unknown';
    }
    return 'no-pane';
  } catch {
    return 'unknown';
  }
}

export async function liveBlockTargetPane(seat: string): Promise<BlockTargetPane> {
  if (!seat.trim()) return 'unknown';
  try {
    const { federation } = await import('../../els/federation-client.js');
    const { canonicalSeatId } = await import('../../msg/msg-store.js');
    return blockTargetPane(seat, await federation().list(), canonicalSeatId);
  } catch {
    return 'unknown';
  }
}
