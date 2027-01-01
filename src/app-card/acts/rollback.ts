import { randomUUID } from 'node:crypto';
import { debug } from '../../debug/log.js';
import type { InstantApp, InstantAppStore } from '../../instant-apps/store.js';
import type { AppRestoreResult, AppRestoreService } from '../../nexus/apps/app-restore.js';

/** The owner-facing rollback command. It never builds and never changes application data. */
export interface RollbackRequest {
  /** `page:<slug>` and `hosted:<slug>` are accepted; a bare slug is inferred from the stores. */
  readonly appId: string;
  /** A version number for a one-page app, or a hosted version id. Omit for the version live before this one. */
  readonly versionId?: string | number;
  readonly requestId?: string;
  readonly actor?: 'user' | 'system';
  /** Set this when the selected versions have different tables. It is only used for the explanation. */
  readonly tablesDiffer?: boolean;
}

export interface HostedRollbackDependencies {
  readonly restore: Pick<AppRestoreService, 'restore'>;
  /** The pointer currently served by the host. */
  readonly currentVersion?: string | (() => string | null | undefined);
  /** The version that was live before the current pointer. */
  readonly previousVersion?: string | (() => string | null | undefined);
  /** Optional history, used to find the previous pointer when the ledger projection is not supplied. */
  readonly listVersions?: () => readonly { readonly versionId: string }[];
  readonly tablesDiffer?: (targetVersionId: string, currentVersionId: string) => boolean | Promise<boolean>;
}

export interface RollbackDependencies {
  readonly instantApps?: InstantAppStore;
  /** Alias kept for callers that name the one-page store after its product surface. */
  readonly onePageApps?: InstantAppStore;
  readonly hosted?: HostedRollbackDependencies;
}

export type RollbackFailureCode =
  | 'invalid-request'
  | 'app-not-found'
  | 'version-not-found'
  | 'already-live'
  | 'restore-failed';

/** Errors include both sides of the failed expectation so a scene or card can report the useful fact. */
export class RollbackActError extends Error {
  readonly code: RollbackFailureCode;
  readonly expected: string;
  readonly observed: string;

  constructor(code: RollbackFailureCode, expected: string, observed: string) {
    super(`${code}: expected ${expected}; observed ${observed}`);
    this.name = 'RollbackActError';
    this.code = code;
    this.expected = expected;
    this.observed = observed;
  }
}

export interface RollbackResult {
  readonly ok: true;
  readonly appId: string;
  readonly kind: 'page' | 'hosted';
  readonly targetVersionId: string;
  readonly liveVersionId: string;
  /** Explicitly false: rollback is a pointer/materialization operation, not a build. */
  readonly built: false;
  /** Explicitly false: this act never rolls back tables or other application data. */
  readonly dataRolledBack: false;
  readonly changed: boolean;
  readonly message: string;
  /** The pointer which this action displaced; pressing it is the undo of this rollback. */
  readonly undoVersionId?: string;
  readonly restore?: AppRestoreResult;
  readonly app?: InstantApp;
}

function cleanAppId(input: string): { readonly kind?: 'page' | 'hosted'; readonly id: string } {
  const value = input.trim();
  if (!value) throw new RollbackActError('invalid-request', 'a non-empty app id', JSON.stringify(input));
  if (value.startsWith('page:')) {
    const id = value.slice('page:'.length).trim();
    if (!id) throw new RollbackActError('invalid-request', 'a non-empty page app id', JSON.stringify(input));
    return { kind: 'page', id };
  }
  if (value.startsWith('hosted:')) {
    const id = value.slice('hosted:'.length).trim();
    if (!id) throw new RollbackActError('invalid-request', 'a non-empty hosted app id', JSON.stringify(input));
    return { kind: 'hosted', id };
  }
  return { id: value };
}

function versionNumber(value: string | number | undefined, field: string): number | undefined {
  if (value === undefined) return undefined;
  const number = typeof value === 'number' ? value : /^\d+$/u.test(value.trim()) ? Number(value.trim()) : NaN;
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new RollbackActError('invalid-request', `${field} must be a positive version number`, JSON.stringify(value));
  }
  return number;
}

function ordinal(value: string): string {
  const match = /(?:^|[^0-9])(\d+)$/.exec(value);
  return match ? match[1]! : value;
}

function pageMessage(target: number, previous: number | undefined, same: boolean, dataNotice: boolean): string {
  const notice = dataNotice ? ' · 데이터는 그대로 둡니다' : '';
  if (same) return `이미 ${target}번째 판이 live입니다${notice}`;
  return ` ${target}번째 판으로 되돌렸습니다${previous === undefined ? '' : ` · 다시 ${previous}번째로`}${notice}`.trim();
}

function hostedMessage(target: string, previous: string | undefined, same: boolean, dataNotice: boolean): string {
  const notice = dataNotice ? ' · 데이터는 그대로 둡니다' : '';
  if (same) return `이미 ${ordinal(target)}번째 판이 live입니다${notice}`;
  return `${ordinal(target)}번째 판으로 되돌렸습니다${previous ? ` · 다시 ${ordinal(previous)}번째로` : ''}${notice}`;
}

function readPointer(pointer: string | (() => string | null | undefined) | undefined): string | undefined {
  const value = typeof pointer === 'function' ? pointer() : pointer;
  return value ?? undefined;
}

async function rollbackPage(
  request: RollbackRequest,
  appId: string,
  store: InstantAppStore,
): Promise<RollbackResult> {
  const app = store.read(appId);
  if (!app) throw new RollbackActError('app-not-found', `one-page app ${appId}`, 'no app in the one-page store');
  const requested = versionNumber(request.versionId, 'versionId');
  const target = requested ?? app.previous;
  if (target === undefined) {
    throw new RollbackActError('version-not-found', 'a version id or a previous live version', `app ${appId} has no previous pointer`);
  }
  const available = app.versions.map(version => version.n).join(',') || 'none';
  if (!app.versions.some(version => version.n === target)) {
    throw new RollbackActError('version-not-found', `version ${target} in [${available}]`, `version ${target} is absent`);
  }
  const same = app.current === target;
  if (same) {
    return {
      ok: true, appId, kind: 'page', targetVersionId: String(target), liveVersionId: String(app.current),
      built: false, dataRolledBack: false, changed: false,
      message: pageMessage(target, app.previous, true, request.tablesDiffer === true), undoVersionId: app.previous === undefined ? undefined : String(app.previous), app,
    };
  }
  const changed = store.use(appId, target);
  if (!changed || changed.current !== target) {
    throw new RollbackActError('restore-failed', `current pointer ${target}`, `store returned ${changed?.current ?? 'no app'}`);
  }
  return {
    ok: true, appId, kind: 'page', targetVersionId: String(target), liveVersionId: String(changed.current),
    built: false, dataRolledBack: false, changed: true,
    message: pageMessage(target, app.current, false, request.tablesDiffer === true), undoVersionId: String(app.current), app: changed,
  };
}

async function rollbackHosted(
  request: RollbackRequest,
  appId: string,
  hosted: HostedRollbackDependencies,
): Promise<RollbackResult> {
  const current = readPointer(hosted.currentVersion);
  const listed = hosted.listVersions?.() ?? [];
  const previous = readPointer(hosted.previousVersion) ?? (current ? listed.find(version => version.versionId !== current)?.versionId : listed[1]?.versionId);
  const target = request.versionId === undefined ? previous : String(request.versionId).trim();
  if (!target) throw new RollbackActError('version-not-found', 'a version id or a previous live version', 'no previous live version was supplied');
  if (!target.trim()) throw new RollbackActError('invalid-request', 'a non-empty hosted version id', JSON.stringify(request.versionId));
  if (current && current === target) {
    return {
      ok: true, appId, kind: 'hosted', targetVersionId: target, liveVersionId: current,
      built: false, dataRolledBack: false, changed: false,
      message: hostedMessage(target, previous, true, request.tablesDiffer === true), undoVersionId: previous,
    };
  }
  if (listed.length && !listed.some(version => version.versionId === target)) {
    throw new RollbackActError('version-not-found', `hosted version ${target} in history`, `history does not contain ${target}`);
  }
  const tablesDiffer = request.tablesDiffer === true || (current !== undefined && hosted.tablesDiffer ? await hosted.tablesDiffer(target, current) : false);
  try {
    const restore = await hosted.restore.restore({
      requestId: request.requestId?.trim() || `rollback-${randomUUID()}`,
      appId,
      targetVersionId: target,
      environment: 'live',
      actor: request.actor ?? 'user',
      summary: `Rollback to ${target}`,
    });
    // The restore service materializes a fresh version. It is the live pointer, while target remains in history.
    const liveVersionId = restore.checkpoint.versionId;
    return {
      ok: true, appId, kind: 'hosted', targetVersionId: target, liveVersionId,
      built: false, dataRolledBack: false, changed: true,
      message: hostedMessage(target, current, false, tablesDiffer), undoVersionId: current, restore,
    };
  } catch (error) {
    if (error instanceof RollbackActError) throw error;
    const observed = error instanceof Error ? error.message : String(error);
    throw new RollbackActError('restore-failed', `hosted version ${target} becomes live`, observed);
  }
}

/** Execute the owner’s `rollback` act through the already-shipped store/service entrypoints. */
export async function rollback(request: RollbackRequest, deps: RollbackDependencies): Promise<RollbackResult> {
  const parsed = cleanAppId(request.appId);
  const pageStore = deps.instantApps ?? deps.onePageApps;
  const isPage = parsed.kind === 'page' || (parsed.kind === undefined && !!pageStore?.read(parsed.id));
  if (isPage) {
    if (!pageStore) throw new RollbackActError('app-not-found', `one-page app ${parsed.id}`, 'one-page store is unavailable');
    const result = await rollbackPage(request, parsed.id, pageStore);
    debug.log('app-card.rollback', 'page', { appId: parsed.id, targetVersionId: result.targetVersionId, changed: result.changed, built: result.built });
    return result;
  }
  if (!deps.hosted) throw new RollbackActError('app-not-found', `hosted app ${parsed.id}`, 'hosted restore service is unavailable');
  const result = await rollbackHosted(request, parsed.id, deps.hosted);
  debug.log('app-card.rollback', 'hosted', { appId: parsed.id, targetVersionId: result.targetVersionId, liveVersionId: result.liveVersionId, changed: result.changed, built: result.built });
  return result;
}

/** Bound form used by the app-card dispatcher. */
export function createRollbackAct(deps: RollbackDependencies): (request: RollbackRequest) => Promise<RollbackResult> {
  return request => rollback(request, deps);
}

export const runRollbackAct = rollback;
export default rollback;
