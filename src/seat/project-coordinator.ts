// COORDINATOR-GENERALIZE (0.4.12 · PLAN-MULTI-PROJECT-COORDINATOR-DEC.md 축 ②):
// Generalize the coordinator profile and all 4 ledgers (demands · directives · retro · queue)
// so they are anchored to any project repository (`<repoRoot>/.elanous/coordinator/...`) with
// zero HQ path (`elanous-hq`, `seat-state`) or hardcoded seat name (`OP`) coupling.
// HQ itself is modeled as a coordinator of coordinators using the exact same engine.

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';

export type CoordinatorScope = 'project' | 'federation';

export interface CoordinatorLedgerPaths {
  readonly root: string;
  readonly profile: string;
  readonly demands: string;
  readonly directives: string;
  readonly retro: string;
  readonly queue: string;
}

export interface CoordinatorProfile {
  readonly version: 1;
  readonly coordinatorId: string;
  readonly projectName: string;
  readonly repoRoot: string;
  readonly scope: CoordinatorScope;
  readonly handSeats: readonly string[];
  readonly childCoordinators: readonly string[];
  readonly updatedAt: string;
}

export interface CoordinatorDemand {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly priority: 'P0' | 'P1' | 'P2';
  readonly status: 'open' | 'in-progress' | 'done' | 'dropped';
  readonly createdAt: string;
}

export interface CoordinatorDirective {
  readonly id: string;
  readonly text: string;
  readonly issuer: string;
  readonly active: boolean;
  readonly supersedes?: string;
  readonly expiresAt?: string;
  readonly createdAt: string;
}

export interface CoordinatorRetroEntry {
  readonly id: string;
  readonly summary: string;
  readonly lessons: readonly string[];
  readonly actionItems: readonly string[];
  readonly createdAt: string;
}

export interface CoordinatorQueueItem {
  readonly id: string;
  readonly title: string;
  readonly demandId?: string;
  readonly assignedTo?: string;
  readonly status: 'queued' | 'running' | 'blocked' | 'done' | 'failed';
  readonly updatedAt: string;
}

export interface CoordinatorSnapshot {
  readonly profile: CoordinatorProfile;
  readonly openDemands: number;
  readonly activeDirectives: number;
  readonly queuePending: number;
  readonly queueRunning: number;
  readonly retroCount: number;
}

export interface ProjectCoordinatorOpts {
  readonly repoRoot: string;
  readonly coordinatorId: string;
  readonly projectName: string;
  readonly scope?: CoordinatorScope;
  readonly handSeats?: readonly string[];
  readonly childCoordinators?: readonly string[];
  readonly now?: () => Date;
}

export interface ProjectCoordinatorEngine {
  readonly paths: CoordinatorLedgerPaths;
  readonly coordinatorId: string;
  readonly scope: CoordinatorScope;
  loadProfile(): CoordinatorProfile;
  saveProfile(patch?: Partial<Pick<CoordinatorProfile, 'projectName' | 'handSeats' | 'childCoordinators'>>): CoordinatorProfile;
  recordDemand(input: { readonly id?: string; readonly title: string; readonly source: string; readonly priority?: 'P0' | 'P1' | 'P2'; readonly status?: CoordinatorDemand['status'] }): CoordinatorDemand;
  listDemands(): readonly CoordinatorDemand[];
  recordDirective(input: { readonly id?: string; readonly text: string; readonly issuer: string; readonly active?: boolean; readonly supersedes?: string; readonly expiresAt?: string }): CoordinatorDirective;
  activeDirectives(at?: Date): readonly CoordinatorDirective[];
  recordRetro(input: { readonly id?: string; readonly summary: string; readonly lessons?: readonly string[]; readonly actionItems?: readonly string[] }): CoordinatorRetroEntry;
  listRetros(): readonly CoordinatorRetroEntry[];
  enqueueWork(input: { readonly id?: string; readonly title: string; readonly demandId?: string; readonly assignedTo?: string; readonly status?: CoordinatorQueueItem['status'] }): CoordinatorQueueItem;
  updateWorkStatus(id: string, status: CoordinatorQueueItem['status'], assignedTo?: string): CoordinatorQueueItem;
  listQueue(): readonly CoordinatorQueueItem[];
  snapshot(): CoordinatorSnapshot;
}

/** Normalize a coordinator id into a safe directory segment (no path traversal, no HQ coupling). */
function safeCoordinatorSegment(coordinatorId: string): string {
  const cleaned = coordinatorId.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error(`invalid coordinatorId: ${JSON.stringify(coordinatorId)}`);
  }
  return cleaned;
}

/** Resolve project-scoped coordinator profile and ledger paths under `<repoRoot>/.elanous/coordinator/<id>/`. */
export function resolveCoordinatorLedgerPaths(repoRoot: string, coordinatorId: string): CoordinatorLedgerPaths {
  if (!repoRoot || !repoRoot.trim()) throw new Error('repoRoot is required');
  const root = join(resolve(repoRoot), '.elanous', 'coordinator', safeCoordinatorSegment(coordinatorId));
  return {
    root,
    profile: join(root, 'profile.json'),
    demands: join(root, 'demands.jsonl'),
    directives: join(root, 'directives.jsonl'),
    retro: join(root, 'retro.jsonl'),
    queue: join(root, 'queue.jsonl'),
  };
}

/** Check that a set of resolved paths has zero HQ-specific directory references (`elanous-hq`, `seat-state`). */
export function findHqPathLeaks(paths: CoordinatorLedgerPaths): readonly string[] {
  const leaks: string[] = [];
  for (const [key, value] of Object.entries(paths)) {
    if (/(?:^|[/\\])(?:elanous-hq|seat-state)(?:[/\\]|$)/i.test(value)) {
      leaks.push(`${key}:${value}`);
    }
  }
  return leaks;
}

function appendJsonl<T>(filePath: string, entry: T): void {
  mkdirSync(dirname(filePath), { recursive: true });
  appendFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

function readJsonl<T>(filePath: string): T[] {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, 'utf8');
  const rows: T[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    rows.push(JSON.parse(trimmed) as T);
  }
  return rows;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmp, filePath);
}

/** Create a repository-scoped coordinator engine usable for both project coordinators and HQ federation coordinators. */
export function createProjectCoordinator(opts: ProjectCoordinatorOpts): ProjectCoordinatorEngine {
  const now = opts.now ?? (() => new Date());
  const repoRoot = resolve(opts.repoRoot);
  const scope: CoordinatorScope = opts.scope ?? 'project';
  const coordinatorId = opts.coordinatorId.trim();
  if (!coordinatorId) throw new Error('coordinatorId is required');
  const paths = resolveCoordinatorLedgerPaths(repoRoot, coordinatorId);

  const defaultProfile = (): CoordinatorProfile => ({
    version: 1,
    coordinatorId,
    projectName: opts.projectName.trim() || coordinatorId,
    repoRoot,
    scope,
    handSeats: [...(opts.handSeats ?? [])],
    childCoordinators: [...(opts.childCoordinators ?? [])],
    updatedAt: now().toISOString(),
  });

  const loadProfile = (): CoordinatorProfile => {
    if (!existsSync(paths.profile)) return defaultProfile();
    return JSON.parse(readFileSync(paths.profile, 'utf8')) as CoordinatorProfile;
  };

  const saveProfile: ProjectCoordinatorEngine['saveProfile'] = (patch = {}) => {
    const current = loadProfile();
    const next: CoordinatorProfile = {
      ...current,
      ...(patch.projectName !== undefined ? { projectName: patch.projectName } : {}),
      ...(patch.handSeats !== undefined ? { handSeats: [...patch.handSeats] } : {}),
      ...(patch.childCoordinators !== undefined ? { childCoordinators: [...patch.childCoordinators] } : {}),
      updatedAt: now().toISOString(),
    };
    writeJsonAtomic(paths.profile, next);
    return next;
  };

  const listDemands = (): readonly CoordinatorDemand[] => {
    const byId = new Map<string, CoordinatorDemand>();
    for (const row of readJsonl<CoordinatorDemand>(paths.demands)) byId.set(row.id, row);
    return [...byId.values()];
  };

  const activeDirectives = (at: Date = now()): readonly CoordinatorDirective[] => {
    const rows = readJsonl<CoordinatorDirective>(paths.directives);
    const superseded = new Set<string>();
    const byId = new Map<string, CoordinatorDirective>();
    for (const row of rows) {
      if (row.supersedes) superseded.add(row.supersedes);
      byId.set(row.id, row);
    }
    const atMs = at.getTime();
    return [...byId.values()].filter((row) => {
      if (!row.active || superseded.has(row.id)) return false;
      if (row.expiresAt) {
        const expMs = Date.parse(row.expiresAt);
        if (Number.isFinite(expMs) && expMs <= atMs) return false;
      }
      return true;
    });
  };

  const listRetros = (): readonly CoordinatorRetroEntry[] => readJsonl<CoordinatorRetroEntry>(paths.retro);

  const listQueue = (): readonly CoordinatorQueueItem[] => {
    const byId = new Map<string, CoordinatorQueueItem>();
    for (const row of readJsonl<CoordinatorQueueItem>(paths.queue)) byId.set(row.id, row);
    return [...byId.values()];
  };

  return {
    paths,
    coordinatorId,
    scope,
    loadProfile,
    saveProfile,

    recordDemand(input) {
      if (!input.title.trim()) throw new Error('demand title is required');
      const entry: CoordinatorDemand = {
        id: input.id?.trim() || `dem-${randomUUID().slice(0, 8)}`,
        title: input.title.trim(),
        source: input.source.trim() || 'user',
        priority: input.priority ?? 'P1',
        status: input.status ?? 'open',
        createdAt: now().toISOString(),
      };
      appendJsonl(paths.demands, entry);
      return entry;
    },

    listDemands,

    recordDirective(input) {
      if (!input.text.trim()) throw new Error('directive text is required');
      const entry: CoordinatorDirective = {
        id: input.id?.trim() || `dir-${randomUUID().slice(0, 8)}`,
        text: input.text.trim(),
        issuer: input.issuer.trim() || coordinatorId,
        active: input.active ?? true,
        ...(input.supersedes ? { supersedes: input.supersedes } : {}),
        ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
        createdAt: now().toISOString(),
      };
      appendJsonl(paths.directives, entry);
      return entry;
    },

    activeDirectives,

    recordRetro(input) {
      if (!input.summary.trim()) throw new Error('retro summary is required');
      const entry: CoordinatorRetroEntry = {
        id: input.id?.trim() || `ret-${randomUUID().slice(0, 8)}`,
        summary: input.summary.trim(),
        lessons: [...(input.lessons ?? [])],
        actionItems: [...(input.actionItems ?? [])],
        createdAt: now().toISOString(),
      };
      appendJsonl(paths.retro, entry);
      return entry;
    },

    listRetros,

    enqueueWork(input) {
      if (!input.title.trim()) throw new Error('queue item title is required');
      const item: CoordinatorQueueItem = {
        id: input.id?.trim() || `wrk-${randomUUID().slice(0, 8)}`,
        title: input.title.trim(),
        ...(input.demandId ? { demandId: input.demandId } : {}),
        ...(input.assignedTo ? { assignedTo: input.assignedTo } : {}),
        status: input.status ?? 'queued',
        updatedAt: now().toISOString(),
      };
      appendJsonl(paths.queue, item);
      return item;
    },

    updateWorkStatus(id, status, assignedTo) {
      const existing = listQueue().find((row) => row.id === id);
      if (!existing) throw new Error(`unknown queue item: ${id}`);
      const updated: CoordinatorQueueItem = {
        ...existing,
        status,
        ...(assignedTo !== undefined ? { assignedTo } : {}),
        updatedAt: now().toISOString(),
      };
      appendJsonl(paths.queue, updated);
      return updated;
    },

    listQueue,

    snapshot() {
      const demands = listDemands();
      const directives = activeDirectives();
      const queue = listQueue();
      const retros = listRetros();
      return {
        profile: loadProfile(),
        openDemands: demands.filter((d) => d.status === 'open' || d.status === 'in-progress').length,
        activeDirectives: directives.length,
        queuePending: queue.filter((q) => q.status === 'queued' || q.status === 'blocked').length,
        queueRunning: queue.filter((q) => q.status === 'running').length,
        retroCount: retros.length,
      };
    },
  };
}

/**
 * HQ = Coordinator of Coordinators: composes multiple project coordinator engines under one
 * federation-scoped coordinator using the exact same ledger engine (zero special HQ storage code).
 */
export function createFederationCoordinator(opts: {
  readonly repoRoot: string;
  readonly coordinatorId: string;
  readonly projectName?: string;
  readonly children: readonly ProjectCoordinatorEngine[];
  readonly now?: () => Date;
}) {
  const childMap = new Map<string, ProjectCoordinatorEngine>();
  for (const child of opts.children) childMap.set(child.coordinatorId, child);

  const engine = createProjectCoordinator({
    repoRoot: opts.repoRoot,
    coordinatorId: opts.coordinatorId,
    projectName: opts.projectName ?? opts.coordinatorId,
    scope: 'federation',
    childCoordinators: [...childMap.keys()],
    now: opts.now,
  });

  return {
    engine,
    children: (): readonly ProjectCoordinatorEngine[] => [...childMap.values()],
    dispatchDirective(childId: string, input: { readonly text: string; readonly expiresAt?: string }): CoordinatorDirective {
      const target = childMap.get(childId);
      if (!target) throw new Error(`unknown child coordinator: ${childId}`);
      // Record both in federation directives ledger and propagate down into child project coordinator ledger.
      engine.recordDirective({ text: `[→ ${childId}] ${input.text}`, issuer: engine.coordinatorId, expiresAt: input.expiresAt });
      return target.recordDirective({ text: input.text, issuer: engine.coordinatorId, expiresAt: input.expiresAt });
    },
    rollup(): {
      readonly federation: CoordinatorSnapshot;
      readonly projects: readonly CoordinatorSnapshot[];
      readonly totals: { readonly openDemands: number; readonly activeDirectives: number; readonly queuePending: number; readonly queueRunning: number };
    } {
      const projects = [...childMap.values()].map((c) => c.snapshot());
      return {
        federation: engine.snapshot(),
        projects,
        totals: {
          openDemands: projects.reduce((sum, p) => sum + p.openDemands, 0),
          activeDirectives: projects.reduce((sum, p) => sum + p.activeDirectives, 0),
          queuePending: projects.reduce((sum, p) => sum + p.queuePending, 0),
          queueRunning: projects.reduce((sum, p) => sum + p.queueRunning, 0),
        },
      };
    },
  };
}
