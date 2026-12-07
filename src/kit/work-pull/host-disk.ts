import { handRoot, liveHandWorkspaceDeps, shortHost } from '../hand-workspace/index.js';
import { diskHoldOf, loadHandWtAgePolicy } from '../reap/hand-wt-age.js';
import { readResourceLedgerShared } from '../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../resource-ledger/world-registry.js';
import type { WorldActor } from '../../resource-ledger/world-types.js';
import type { WorkNextDiskSnapshot } from '../../steward/space/work-next.js';

/** Use the guardian's workspace measurement and honor its recovery hysteresis. */
export function workNextDiskSnapshot(
  host: string,
  actors: readonly Pick<WorldActor, 'kind' | 'host' | 'meta'>[],
  minimumFreeMb: number,
  localFreeMb?: number | null,
): WorkNextDiskSnapshot {
  const short = (name: string) => name.trim().split('.')[0]?.toLowerCase();
  const meta = actors.find(actor => (actor.kind === 'host' || actor.kind === 'vm')
    && actor.host && short(actor.host) === short(host))?.meta;
  const diskGc = meta?.diskGc as { freeMbNow?: unknown } | undefined;
  const free = localFreeMb ?? diskGc?.freeMbNow;
  return {
    host,
    freeMb: typeof free === 'number' && Number.isFinite(free) && free >= 0 ? free : null,
    minimumFreeMb,
    held: diskHoldOf(meta) !== null,
  };
}

export function liveWorkNextDisk(now: number): WorkNextDiskSnapshot {
  // The remote hand wrapper identifies the origin. HQ's free disk is irrelevant to a forwarded pull.
  const remote = process.env.ELANOUS_REMOTE_HOST?.trim();
  const host = remote || shortHost();
  const floor = loadHandWtAgePolicy().hold.freeMbBelow;
  const localFree = remote ? undefined : liveHandWorkspaceDeps.freeMb(handRoot());
  const { actors } = foldWorld(readResourceLedgerShared(), new Date(now));
  return workNextDiskSnapshot(host, actors, floor, localFree);
}
