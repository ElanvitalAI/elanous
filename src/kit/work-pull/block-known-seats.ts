/**
 * STEWARD-ORG-TABLE-MISSING-OWNERS — the «조직표» `eln work block --on <seat>` checks before it reroutes to the coordinator.
 *
 * S: 12-12 the steward mailed OP «TC 은 조직표에 없음 → OP» · «DSP …» · «GUARDIAN …» · «HAND-28 …» — every owner exception landed on OP.
 * C: the table was built from (a) the seat registry read at `defaultSeatStateRoot()` — with ELANOUS_STATE_DIR=~/.elanous (the prod
 *    universe) that is ~/.elanous/seat-state, where no registry lives, so it read «absent» — and (b) the workspace file, which no
 *    longer lists TC/MK/UX (retired as tabs 12-09) and never listed loop organs (DSP · GUARDIAN · COS …).
 * A: one table = registry at the canonical seat-state root (`resolveSeatStateRoot` — the same root msg-wake/org-registry read)
 *    ⊕ workspace seats ⊕ liaison-map actors that answer (graphs/policies/liaison-map.yaml — the R&R source). A liaison actor
 *    that does not answer (CROWN person · CLAUDE-OP coach) is never a block target, even when another source lists it: the
 *    liaison map is the R&R source, so its «answerable: false» wins and such a block still reroutes up.
 *    Every address goes through the same canonicaliser the lookup uses (old alias → current name).
 */
import type { LiaisonMap } from '../liaison/index.js';

export interface KnownBlockSeatSources {
  /** Seat registry addresses (status ready) — empty when absent/invalid. */
  readonly registry: readonly string[];
  /** Workspace (federation.yaml) seats, space coordinators and dynamic hand ids. */
  readonly workspace: readonly string[];
  /** The liaison map (null = unreadable · fail-open to the other two sources). */
  readonly liaison: LiaisonMap | null;
  /** Address canonicaliser (alias → current name) — the one `isKnownSeat` looks up with. Default: trim + upper-case. */
  readonly canon?: (seat: string) => string;
}

const upper = (s: string): string => s.trim().toUpperCase();

/** Union of the three sources, canonical. Liaison actors count when they answer (seat · loop); a non-answering actor is removed. */
export function knownBlockSeats(sources: KnownBlockSeatSources): Set<string> {
  const canon = (s: string): string => {
    const u = upper(s);
    try { return sources.canon ? upper(sources.canon(u)) : u; } catch { return u; }
  };
  const known = new Set<string>();
  const silent = new Set<string>();
  for (const s of [...sources.registry, ...sources.workspace]) if (s.trim()) known.add(canon(s));
  for (const actor of sources.liaison?.actors.values() ?? []) {
    if (actor.kind === 'person' || actor.answerable === false) silent.add(canon(actor.address));
    else known.add(canon(actor.address));
  }
  for (const s of silent) known.delete(s);
  return known;
}

export interface LiveKnownBlockSeatDeps {
  /** Seat-state root holding seat-registry.json (default: `resolveSeatStateRoot()` — the canonical root). */
  readonly seatStateRoot?: string;
  /** Liaison map path (default: the repo map). */
  readonly liaisonPath?: string;
  readonly canon?: (seat: string) => string;
}

/** Live read: registry at the canonical seat-state root ⊕ workspace file for `cwd` ⊕ the repo liaison map. */
export async function liveKnownBlockSeats(cwd: string, home: string, deps: LiveKnownBlockSeatDeps = {}): Promise<Set<string>> {
  const { readSeatRegistryV2, seatRegistryPath } = await import('../../loops/seat-registry.js');
  const { resolveSeatStateRoot } = await import('../../loops/msg-wake.js');
  const { readWorkspaceFile, dynamicHandSeatIds } = await import('../../els/workspace-config.js');
  const { loadLiaisonMap } = await import('../liaison/index.js');
  const registry = readSeatRegistryV2(seatRegistryPath(resolveSeatStateRoot(deps.seatStateRoot ? { seatStateRoot: deps.seatStateRoot } : {})));
  const workspace = readWorkspaceFile(cwd, home).config;
  const ws: string[] = [];
  if (workspace) {
    if ('hq' in workspace && workspace.hq?.coordinator) ws.push(workspace.hq.coordinator);
    for (const space of Object.values(workspace.spaces)) {
      if (space.coordinator) ws.push(space.coordinator);
      ws.push(...space.seats);
    }
    ws.push(...Object.keys(workspace.seats), ...dynamicHandSeatIds(workspace));
  }
  return knownBlockSeats({
    registry: registry.status === 'ready' ? registry.registry.seats.map((row) => row.address) : [],
    workspace: ws,
    liaison: deps.liaisonPath ? loadLiaisonMap(deps.liaisonPath) : loadLiaisonMap(),
    ...(deps.canon ? { canon: deps.canon } : {}),
  });
}
