// REMOTE-UPDATE-TRANSPORT ④ (11-30 대표 «원격탭들도 마이그레이션되는 구조인지»): `els update-all` used to end a failed remote
// host with rc 1 only — 9 days of «unreachable hosts (…:*)» in the rail logs and nobody owned it. A failed host is
// now one kit/incident case (key per host · idempotent · its clock climbs the ladder), and a host that updated this run
// resolves its key. Fail-soft: the result table and rc are unchanged when the incident ledger is unavailable.
// UPDATE-ALL-GRAPH (대표 12-01 09:5x «REL 이 하게 해주세요»): the repair owner of every update-all incident is ONE actor —
// read from graphs/policies/liaison-map.yaml (events.els-update-all → RELEASE-ROCKET · subscribers GUARDIAN · OP), falling
// back to the rail stage owner (graphs/policies/stage-ledger/rail.yaml). No owner literal lives in this file.
import type { Incident, IncidentIo, RaiseInput, RaiseResult } from '../kit/incident/index.js';
import { eventOf, loadLiaisonMap, type LiaisonMap } from '../kit/liaison/index.js';
import { loadRailPolicy } from '../kit/stage-ledger/rail.js';
import {
  BUILD_LAG_INCIDENT_KIND,
  buildLagIncidentKey,
  remoteBuildLagIncidents,
  remoteUpdateIncidentKey,
  remoteUpdateIncidents,
  UNIDENTIFIED_TAB_INCIDENT_KIND,
  unidentifiedTabIncidentKey,
  unidentifiedTabIncidents,
  type RemoteBuildLagRow,
  type UnidentifiedTabAction,
  type UpdateResultRow,
} from './update-all.js';

export const UPDATE_ALL_INCIDENT_DETECTOR = 'els-update-all';
/** Graph-level update-all incidents (UPDATE-ALL-GRAPH): `els-update-all:<reason>` — one key per reason on this host. */
export const updateAllRunIncidentKey = (reason: string): string => `els-update-all:${reason}`;

/** The repair owner of an update-all incident key: the liaison map event that matches it → the rail stage owner → null. */
export function updateAllIncidentOwner(key: string, map: LiaisonMap | null = loadLiaisonMap(),
  railOwner: () => string | null = () => loadRailPolicy().policy?.owner ?? null): string | null {
  const fromMap = map ? eventOf(map, key)?.owner : undefined;
  if (fromMap) return fromMap;
  try { return railOwner(); } catch { return null; }
}

export interface UpdateAllIncidentDoor {
  raise(input: RaiseInput, now: Date): RaiseResult;
  resolve(key: string, m: { by: string; why: string }, now: Date): Incident | null;
  /** Optional open incident keys so tabs cleaned up (absent from rows) also resolve cleanly. */
  listOpenKeys?: () => readonly string[];
}

export interface TabActionDispatch {
  readonly incidentKey: string;
  readonly event: typeof UNIDENTIFIED_TAB_INCIDENT_KIND;
  readonly owner: string;
  readonly target: string;
  readonly reason: string;
  readonly action: UnidentifiedTabAction;
  readonly outcome: RaiseResult['outcome'];
  /** update-all never performs tab deletion or restart itself; the incident owner takes the follow-up action. */
  readonly executed: false;
}

/** Former name (main #41080) — the dispatch is owned by the liaison-map owner now. */
export type GuardianTabActionDispatch = TabActionDispatch;

export interface UnidentifiedTabIncidentResult {
  readonly lines: string[];
  readonly actions: TabActionDispatch[];
  readonly resolved: string[];
}

/** One line per raised / resolved key, for the update-all stderr. */
export function recordRemoteUpdateIncidents(rows: readonly UpdateResultRow[], door: UpdateAllIncidentDoor | null, now = new Date(),
  ownerOf: (key: string) => string | null = updateAllIncidentOwner): string[] {
  const plan = remoteUpdateIncidents(rows);
  if (!plan.raise.length && !plan.resolve.length) return [];
  if (!door) return ['incident ledger unavailable (kit/incident policy.yaml) — remote host failures not raised'];
  const lines: string[] = [];
  for (const r of plan.raise) {
    const key = remoteUpdateIncidentKey(r.host);
    const owner = ownerOf(key);
    if (!owner) { lines.push(`incident ${key} not raised — no owner in liaison-map.yaml or rail.yaml`); continue; }
    const res = door.raise({ key, owner, by: UPDATE_ALL_INCIDENT_DETECTOR, detail: r.detail }, now);
    lines.push(`incident ${key} ${res.outcome}${res.error ? ` (${res.error})` : ''} · owner ${owner}`);
  }
  for (const host of plan.resolve) {
    if (door.resolve(remoteUpdateIncidentKey(host), { by: UPDATE_ALL_INCIDENT_DETECTOR, why: `${host} updated by els update-all` }, now))
      lines.push(`incident ${remoteUpdateIncidentKey(host)} resolved`);
  }
  return lines;
}

/** UNIDENTIFIED-TABS-OWNER: raise one `unidentified-tab-stale:<tab>` incident per seatless stale eln tab (owner = the
 *  liaison map's update-all owner), connect its restart-or-cleanup action to that owner (without executing delete/restart),
 *  and resolve cleared tabs. */
export function recordUnidentifiedTabIncidents(
  rows: readonly UpdateResultRow[],
  door: UpdateAllIncidentDoor | null,
  options?: { readonly now?: Date; readonly onOwnerAction?: (dispatch: TabActionDispatch) => void; readonly ownerOf?: (key: string) => string | null },
): UnidentifiedTabIncidentResult {
  const now = options?.now ?? new Date();
  const owner = (options?.ownerOf ?? updateAllIncidentOwner)(unidentifiedTabIncidentKey('*'));
  const plan = unidentifiedTabIncidents(rows, owner ?? '');
  const raisedKeys = new Set(plan.raise.map(item => item.key));
  const prefix = `${UNIDENTIFIED_TAB_INCIDENT_KIND}:`;
  const resolveKeys = new Set(plan.resolve.map(tab => unidentifiedTabIncidentKey(tab)));
  if (door?.listOpenKeys) {
    for (const key of door.listOpenKeys()) {
      if (key.startsWith(prefix) && !raisedKeys.has(key)) resolveKeys.add(key);
    }
  }
  if (!plan.raise.length && !resolveKeys.size) return { lines: [], actions: [], resolved: [] };
  if (!door) {
    if (!plan.raise.length) return { lines: [], actions: [], resolved: [] };
    return {
      lines: ['incident ledger unavailable (kit/incident policy.yaml) — unidentified-tab-stale incidents not raised'],
      actions: [],
      resolved: [],
    };
  }
  const lines: string[] = [];
  const actions: TabActionDispatch[] = [];
  const resolved: string[] = [];
  for (const item of plan.raise) {
    if (!owner) { lines.push(`incident ${item.key} not raised — no owner in liaison-map.yaml or rail.yaml`); continue; }
    const res = door.raise({
      key: item.key,
      owner,
      by: UPDATE_ALL_INCIDENT_DETECTOR,
      detail: item.detail,
    }, now);
    const dispatch: TabActionDispatch = {
      incidentKey: item.key,
      event: UNIDENTIFIED_TAB_INCIDENT_KIND,
      owner,
      target: item.tab,
      reason: item.reason,
      action: item.action,
      outcome: res.outcome,
      executed: false,
    };
    actions.push(dispatch);
    options?.onOwnerAction?.(dispatch);
    lines.push(`incident ${item.key} ${res.outcome}${res.error ? ` (${res.error})` : ''} · owner ${owner} · action ${item.action.kind} (${item.tab})`);
  }
  for (const key of resolveKeys) {
    if (door.resolve(key, { by: UPDATE_ALL_INCIDENT_DETECTOR, why: `${key.slice(prefix.length)} cleared in els update-all` }, now)) {
      resolved.push(key);
      lines.push(`incident ${key} resolved`);
    }
  }
  return { lines, actions, resolved };
}

export interface RemoteBuildLagIncidentResult {
  readonly lines: string[];
  readonly raised: string[];
  readonly resolved: string[];
}

/** UPDATEALL-PIN-TARGET: raise one `remote-build-lag:<tab>` incident when a remote eln tab lags behind the installed SHA by
 *  strictly more than the policy threshold (60 min), and resolve on recovery. Owner = liaison-map events.remote-build-lag
 *  (GUARDIAN) — read, not written here (UPDATE-ALL-GRAPH «no owner literal»). */
export function recordRemoteBuildLagIncidents(
  rows: readonly RemoteBuildLagRow[],
  door: UpdateAllIncidentDoor | null,
  options?: { readonly now?: Date; readonly thresholdMin?: number },
  ownerOf: (key: string) => string | null = updateAllIncidentOwner,
): RemoteBuildLagIncidentResult {
  const now = options?.now ?? new Date();
  const plan = remoteBuildLagIncidents(rows, options?.thresholdMin);
  const resolveKeys = new Set(plan.resolve.map(tab => buildLagIncidentKey(tab)));
  if (plan.raise.length === 0 && resolveKeys.size === 0) return { lines: [], raised: [], resolved: [] };
  if (!door) {
    if (plan.raise.length === 0) return { lines: [], raised: [], resolved: [] };
    return {
      lines: ['incident ledger unavailable (kit/incident policy.yaml) — remote-build-lag incidents not raised'],
      raised: [],
      resolved: [],
    };
  }
  const lines: string[] = [];
  const raised: string[] = [];
  const resolved: string[] = [];
  const prefix = `${BUILD_LAG_INCIDENT_KIND}:`;
  for (const item of plan.raise) {
    const owner = ownerOf(item.key);
    if (!owner) { lines.push(`incident ${item.key} not raised — no owner in liaison-map.yaml or rail.yaml`); continue; }
    const res = door.raise({
      key: item.key,
      owner,
      by: UPDATE_ALL_INCIDENT_DETECTOR,
      detail: item.detail,
    }, now);
    raised.push(item.key);
    lines.push(`incident ${item.key} ${res.outcome}${res.error ? ` (${res.error})` : ''} · owner ${owner} · lag ${item.lagMinutes}분`);
  }
  for (const key of resolveKeys) {
    if (door.resolve(key, { by: UPDATE_ALL_INCIDENT_DETECTOR, why: `${key.slice(prefix.length)} caught up to installed build` }, now)) {
      resolved.push(key);
      lines.push(`incident ${key} resolved`);
    }
  }
  return { lines, raised, resolved };
}

/** The live door: the instance incident ledger, ladder mail from the update-all owner. Null when the policy does not parse. */
export function liveUpdateAllIncidentDoor(stateRoot: string): UpdateAllIncidentDoor | null {
  try {
    const k = require('../kit/incident/index.js') as typeof import('../kit/incident/index.js');
    const live = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
    const io: IncidentIo | null = live.liveIncidentIo(stateRoot, live.msgStoreMail(updateAllIncidentOwner(updateAllRunIncidentKey('ledger')) ?? UPDATE_ALL_INCIDENT_DETECTOR));
    if (!io) return null;
    return {
      raise: (input, now) => k.raise(io, input, now),
      resolve: (key, m, now) => k.resolve(io, key, m, now),
      listOpenKeys: () => k.readIncidents(io).filter(inc => inc.state !== 'resolved').map(inc => inc.key),
    };
  } catch { return null; }
}
