// SURFACE-ONE-READ-MODEL (0.4.7 P1 · OP/claude):
// One canonical Nexus actor-state read model rendered identically across all surfaces
// (els sidebar · fed-board · PWA/Android · Telegram /status).
// - Explicit presence vocabulary: working | idle | waiting-human | blocked | stopped.
// - Zero per-surface state guessing or heuristic "!" / "«!»" status badges.
export const ACTOR_PRESENCE_STATES = [
  'working',
  'idle',
  'waiting-human',
  'blocked',
  'stopped',
] as const;

export type ActorPresenceState = typeof ACTOR_PRESENCE_STATES[number];

export interface ActorKpiReading {
  readonly label: string;
  readonly value: number;
  readonly unit?: string;
}

export interface NexusActorState {
  readonly actorId: string;
  readonly presence: ActorPresenceState;
  readonly currentCell: string | null;
  readonly kpi: ActorKpiReading | null;
  readonly waitingHumanCount: number;
  readonly blockedReason: string | null;
  readonly updatedAt: string;
  readonly revision: number;
}

export interface NexusActorReadModelSnapshot {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly generatedAt: string;
  readonly actors: readonly NexusActorState[];
}

export interface SetActorStateInput {
  readonly presence: ActorPresenceState;
  readonly currentCell?: string | null;
  readonly kpi?: ActorKpiReading | null;
  readonly waitingHumanCount?: number;
  readonly blockedReason?: string | null;
}

export interface SurfaceActorProjection {
  readonly surface: 'els-sidebar' | 'fed-board' | 'pwa' | 'telegram-status';
  readonly actorId: string;
  readonly presence: ActorPresenceState;
  readonly currentCell: string | null;
  readonly waitingHumanCount: number;
  readonly kpi: ActorKpiReading | null;
  readonly revision: number;
  readonly renderedLine: string;
}

const PRESENCE_SET = new Set<string>(ACTOR_PRESENCE_STATES);

export function isActorPresenceState(value: unknown): value is ActorPresenceState {
  return typeof value === 'string' && PRESENCE_SET.has(value);
}

/** Explicit canonical presence badge (never heuristic "!" or "?"). */
export function canonicalPresenceLabel(presence: ActorPresenceState): string {
  return presence;
}

/** Guard: rendered surface text must never contain heuristic "!" or "«!»" status inference tokens. */
export function hasHeuristicStatusMarker(rendered: string): boolean {
  return /(?:«!»|\[\s*!\s*\]|status\s*:\s*!|\s!\s|^!\s|\s!$)/u.test(rendered);
}

/** Create the single Nexus-owned actor-state read model store. */
export function createNexusActorReadModel(deps: { readonly now?: () => Date } = {}) {
  const now = deps.now ?? (() => new Date());
  const actors = new Map<string, NexusActorState>();
  const listeners = new Set<(snapshot: NexusActorReadModelSnapshot) => void>();
  let revision = 0;

  const snapshot = (): NexusActorReadModelSnapshot => ({
    schemaVersion: 1,
    revision,
    generatedAt: now().toISOString(),
    actors: [...actors.values()].sort((a, b) => a.actorId.localeCompare(b.actorId)),
  });

  const setState = (actorId: string, input: SetActorStateInput): NexusActorState => {
    const cleanId = actorId.trim();
    if (!cleanId) throw new Error('actorId is required');
    if (!isActorPresenceState(input.presence)) {
      throw new Error(`invalid explicit actor presence '${String(input.presence)}'`);
    }
    const waitingHumanCount = input.waitingHumanCount ?? 0;
    if (!Number.isSafeInteger(waitingHumanCount) || waitingHumanCount < 0) {
      throw new Error('waitingHumanCount must be a non-negative integer');
    }
    revision += 1;
    const prev = actors.get(cleanId);
    const next: NexusActorState = {
      actorId: cleanId,
      presence: input.presence,
      currentCell: input.currentCell !== undefined ? input.currentCell : (prev?.currentCell ?? null),
      kpi: input.kpi !== undefined ? input.kpi : (prev?.kpi ?? null),
      waitingHumanCount,
      blockedReason: input.blockedReason !== undefined ? input.blockedReason : (input.presence === 'blocked' ? (prev?.blockedReason ?? null) : null),
      updatedAt: now().toISOString(),
      revision,
    };
    actors.set(cleanId, next);
    const snap = snapshot();
    for (const listener of listeners) listener(snap);
    return next;
  };

  const actor = (actorId: string): NexusActorState | null => actors.get(actorId.trim()) ?? null;

  const subscribe = (listener: (snap: NexusActorReadModelSnapshot) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return { setState, actor, snapshot, subscribe };
}

function formatKpiSuffix(kpi: ActorKpiReading | null): string {
  if (!kpi) return '';
  return ` · ${kpi.label}=${kpi.value}${kpi.unit ?? ''}`;
}

function formatWaitSuffix(waitingHumanCount: number): string {
  return waitingHumanCount > 0 ? ` · wait-human=${waitingHumanCount}` : '';
}

function formatCellSuffix(cell: string | null): string {
  return cell ? ` · ${cell}` : '';
}

/** 1. els sidebar projection (reads Nexus read model directly; zero local guessing). */
export function projectElsSidebar(snapshot: NexusActorReadModelSnapshot): readonly SurfaceActorProjection[] {
  return snapshot.actors.map((a) => ({
    surface: 'els-sidebar',
    actorId: a.actorId,
    presence: a.presence,
    currentCell: a.currentCell,
    waitingHumanCount: a.waitingHumanCount,
    kpi: a.kpi,
    revision: a.revision,
    renderedLine: `${a.actorId} [${canonicalPresenceLabel(a.presence)}]${formatCellSuffix(a.currentCell)}${formatWaitSuffix(a.waitingHumanCount)}${formatKpiSuffix(a.kpi)}`,
  }));
}

/** 2. fed-board projection (reads Nexus read model directly; zero local guessing). */
export function projectFedBoard(snapshot: NexusActorReadModelSnapshot): readonly SurfaceActorProjection[] {
  return snapshot.actors.map((a) => ({
    surface: 'fed-board',
    actorId: a.actorId,
    presence: a.presence,
    currentCell: a.currentCell,
    waitingHumanCount: a.waitingHumanCount,
    kpi: a.kpi,
    revision: a.revision,
    renderedLine: `${a.actorId} | ${canonicalPresenceLabel(a.presence)} | ${a.currentCell ?? '-'}${formatWaitSuffix(a.waitingHumanCount)}${formatKpiSuffix(a.kpi)}`,
  }));
}

/** 3. PWA / Android projection (reads Nexus read model directly; zero local guessing). */
export function projectPwaSurface(snapshot: NexusActorReadModelSnapshot): {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly items: readonly SurfaceActorProjection[];
} {
  return {
    schemaVersion: snapshot.schemaVersion,
    revision: snapshot.revision,
    items: snapshot.actors.map((a) => ({
      surface: 'pwa',
      actorId: a.actorId,
      presence: a.presence,
      currentCell: a.currentCell,
      waitingHumanCount: a.waitingHumanCount,
      kpi: a.kpi,
      revision: a.revision,
      renderedLine: `${a.actorId}: ${canonicalPresenceLabel(a.presence)}${formatCellSuffix(a.currentCell)}${formatWaitSuffix(a.waitingHumanCount)}${formatKpiSuffix(a.kpi)}`,
    })),
  };
}

/** 4. Telegram `/status` projection (reads Nexus read model directly; zero local guessing). */
export function projectTelegramStatus(snapshot: NexusActorReadModelSnapshot): {
  readonly text: string;
  readonly items: readonly SurfaceActorProjection[];
} {
  const items: SurfaceActorProjection[] = snapshot.actors.map((a) => ({
    surface: 'telegram-status',
    actorId: a.actorId,
    presence: a.presence,
    currentCell: a.currentCell,
    waitingHumanCount: a.waitingHumanCount,
    kpi: a.kpi,
    revision: a.revision,
    renderedLine: `/status ${a.actorId} ${canonicalPresenceLabel(a.presence)}${formatCellSuffix(a.currentCell)}${formatWaitSuffix(a.waitingHumanCount)}${formatKpiSuffix(a.kpi)}`,
  }));
  return {
    text: items.map((i) => i.renderedLine).join('\n'),
    items,
  };
}

/** Cross-surface parity verifier: all 4 surfaces match on every actor with 0 heuristic markers. */
export function verifyFourSurfaceParity(snapshot: NexusActorReadModelSnapshot): {
  readonly ok: boolean;
  readonly heuristicMarkerCount: number;
  readonly mismatches: readonly string[];
} {
  const els = projectElsSidebar(snapshot);
  const board = projectFedBoard(snapshot);
  const pwa = projectPwaSurface(snapshot).items;
  const tg = projectTelegramStatus(snapshot).items;
  const all = [els, board, pwa, tg];

  const mismatches: string[] = [];
  let heuristicMarkerCount = 0;

  for (const list of all) {
    if (list.length !== snapshot.actors.length) {
      mismatches.push(`length mismatch: expected=${snapshot.actors.length} got=${list.length}`);
    }
    for (const item of list) {
      if (hasHeuristicStatusMarker(item.renderedLine)) {
        heuristicMarkerCount += 1;
        mismatches.push(`heuristic marker in ${item.surface} for ${item.actorId}: ${item.renderedLine}`);
      }
    }
  }

  for (let i = 0; i < snapshot.actors.length; i += 1) {
    const canonical = snapshot.actors[i]!;
    for (const list of all) {
      const proj = list[i];
      if (!proj) continue;
      if (
        proj.actorId !== canonical.actorId
        || proj.presence !== canonical.presence
        || proj.currentCell !== canonical.currentCell
        || proj.waitingHumanCount !== canonical.waitingHumanCount
        || proj.revision !== canonical.revision
        || JSON.stringify(proj.kpi) !== JSON.stringify(canonical.kpi)
      ) {
        mismatches.push(`parity drift on ${proj.surface} for ${canonical.actorId}`);
      }
    }
  }

  return {
    ok: mismatches.length === 0 && heuristicMarkerCount === 0,
    heuristicMarkerCount,
    mismatches,
  };
}
