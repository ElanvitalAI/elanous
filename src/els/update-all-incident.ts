// REMOTE-UPDATE-TRANSPORT ④ (11-30 대표 «원격탭들도 마이그레이션되는 구조인지»): `els update-all` used to end a failed remote
// host with rc 1 only — 9 days of «unreachable hosts (…:*)» in the rail logs and nobody owned it. A failed host is
// now one kit/incident case owned by the guardian (key per host · idempotent · its clock climbs the ladder), and a host that
// updated this run resolves its key. Fail-soft: the result table and rc are unchanged when the incident ledger is unavailable.
import type { Incident, IncidentIo, RaiseInput, RaiseResult } from '../kit/incident/index.js';
import { remoteUpdateIncidentKey, remoteUpdateIncidents, type UpdateResultRow } from './update-all.js';

export const UPDATE_ALL_INCIDENT_OWNER = 'GUARDIAN';
export const UPDATE_ALL_INCIDENT_DETECTOR = 'els-update-all';

export interface UpdateAllIncidentDoor {
  raise(input: RaiseInput, now: Date): RaiseResult;
  resolve(key: string, m: { by: string; why: string }, now: Date): Incident | null;
}

/** One line per raised / resolved key, for the update-all stderr. */
export function recordRemoteUpdateIncidents(rows: readonly UpdateResultRow[], door: UpdateAllIncidentDoor | null, now = new Date()): string[] {
  const plan = remoteUpdateIncidents(rows);
  if (!plan.raise.length && !plan.resolve.length) return [];
  if (!door) return ['incident ledger unavailable (kit/incident policy.yaml) — remote host failures not raised'];
  const lines: string[] = [];
  for (const r of plan.raise) {
    const res = door.raise({ key: remoteUpdateIncidentKey(r.host), owner: UPDATE_ALL_INCIDENT_OWNER, by: UPDATE_ALL_INCIDENT_DETECTOR, detail: r.detail }, now);
    lines.push(`incident ${remoteUpdateIncidentKey(r.host)} ${res.outcome}${res.error ? ` (${res.error})` : ''} · owner ${UPDATE_ALL_INCIDENT_OWNER}`);
  }
  for (const host of plan.resolve) {
    if (door.resolve(remoteUpdateIncidentKey(host), { by: UPDATE_ALL_INCIDENT_DETECTOR, why: `${host} updated by els update-all` }, now))
      lines.push(`incident ${remoteUpdateIncidentKey(host)} resolved`);
  }
  return lines;
}

/** The live door: the instance incident ledger, ladder mail from the guardian. Null when the policy does not parse. */
export function liveUpdateAllIncidentDoor(stateRoot: string): UpdateAllIncidentDoor | null {
  try {
    const k = require('../kit/incident/index.js') as typeof import('../kit/incident/index.js');
    const live = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
    const io: IncidentIo | null = live.liveIncidentIo(stateRoot, live.msgStoreMail(UPDATE_ALL_INCIDENT_OWNER));
    if (!io) return null;
    return { raise: (input, now) => k.raise(io, input, now), resolve: (key, m, now) => k.resolve(io, key, m, now) };
  } catch { return null; }
}
