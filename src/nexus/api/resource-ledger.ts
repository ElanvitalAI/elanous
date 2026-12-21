import { buildResourceLedgerSnapshot, defaultResourceHosts, defaultResourceRun } from '../../cli/resource-ledger-cli.js';
import { activeResourcePools, declareResourcePool, latestWarmPoolPodReceipts, readResourceLedger, readResourceLedgerWithObservations, recordHostReadinessHeartbeat, recordResourceObservations, replaceResourcePool, resourcePoolsForMachine, type HostReadinessHeartbeat } from '../../resource-ledger/resource-ledger.js';
import { redactSecretText } from '../../debug/log.js';
import { jsonResponse } from './json-response.js';
import { foldWorld } from '../../resource-ledger/world-registry.js';
import { worldApiBody } from '../../resource-ledger/world-summary.js';
import { isResourceObservationEventType, type ResourceObservationEvent } from '../../resource-ledger/resource-observation.js';

export type ResourceLedgerSnapshot = ReturnType<typeof buildResourceLedgerSnapshot>;
let snapshotOverride: (() => ResourceLedgerSnapshot) | null = null;

/** Test seam; production always reads the shared resource ledger and host measurements. */
export function setResourceLedgerSnapshotForTest(snapshot: (() => ResourceLedgerSnapshot) | null): void {
  snapshotOverride = snapshot;
}

export function handleResourceLedgerApi(): Response {
  try {
    const snapshot = (snapshotOverride ?? (() => buildResourceLedgerSnapshot({
      events: readResourceLedger,
      hosts: defaultResourceHosts,
      run: defaultResourceRun,
      now: () => new Date(),
    })))();
    // Machine-local paths are not part of the operator-facing API contract.
    const { ledgerPath: _ledgerPath, ...publicSnapshot } = snapshot;
    const safeText = (text: string) => redactSecretText(text).split(/(\s+)/u).map(part => part.includes('/') || part.includes('\\') ? '[path]' : part).join('');
    const ledgerEvents = readResourceLedger();
    const pools = activeResourcePools(ledgerEvents);
    const podReceipts = latestWarmPoolPodReceipts(ledgerEvents);
    return jsonResponse({ ...publicSnapshot, pools, podReceipts,
      findings: publicSnapshot.findings.map(finding => ({ ...finding, detail: safeText(finding.detail) })),
      recentReclaims: publicSnapshot.recentReclaims.map(reclaim => ({ ...reclaim, reason: safeText(reclaim.reason),
        ...(reclaim.stoppedBy === undefined ? {} : { stoppedBy: safeText(reclaim.stoppedBy) }) })),
      measurements: publicSnapshot.measurements.map(measurement => ({ ...measurement, errors: measurement.errors.map(safeText),
        processes: measurement.processes.map(({ id, fp, lane, mission }) => ({ id, ...(fp ? { fp } : {}),
          ...(lane ? { lane } : {}), ...(mission ? { mission } : {}) })) })),
    });
  } catch {
    return jsonResponse({ error: 'resource-ledger-unavailable' }, 503);
  }
}

/** Minimal machine-authenticated view used by warm-pool providers; it exposes only declarations for pools that include this machine. */
export function handleResourceLedgerPoolsApi(machine: string): Response {
  try {
    const { events, unknownEvents } = readResourceLedgerWithObservations();
    const pools = resourcePoolsForMachine(events, machine);
    const observations = unknownEvents.map(({ eventType, count }) => ({
      kind: 'unknown-ledger-event-skipped' as const, eventType, count,
    }));
    const response = jsonResponse({ pools, ...(observations.length ? { observations } : {}) });
    response.headers.set('cache-control', 'no-store'); return response;
  } catch { return jsonResponse({ error: 'resource-ledger-unavailable' }, 503); }
}

/** Owner-authenticated Nexus write path; declarations remain in the Nexus ledger, local files are caches. */
export async function handleResourceLedgerPoolDeclarationPost(req: Request): Promise<Response> {
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'invalid-json' }, 400); }
  try {
    const fields = body && typeof body === 'object' && !Array.isArray(body)
      ? body as { pool?: unknown; expectedPool?: unknown } : {};
    const raw = fields.pool;
    if (!raw) return jsonResponse({ error: 'pool-required' }, 400);
    const created = fields.expectedPool === undefined
      ? declareResourcePool(raw as Parameters<typeof declareResourcePool>[0])
      : replaceResourcePool(raw as Parameters<typeof replaceResourcePool>[0],
        fields.expectedPool as Parameters<typeof replaceResourcePool>[1]);
    const response = jsonResponse({ ok: true, created }, created ? 201 : 200); response.headers.set('cache-control', 'no-store'); return response;
  } catch (error) { return jsonResponse({ error: error instanceof Error ? error.message : 'invalid-pool' }, 400); }
}

/** Machine-token-authenticated producer path; the host identity always comes from the token, not the body. */
function machineReadiness(machine: string) {
  const { readHostReadiness } = require('../../resource-ledger/host-readiness.js') as typeof import('../../resource-ledger/host-readiness.js');
  return readHostReadiness().find(r => r.host === machine) ?? { host: machine, verdict: 'UNMEASURED' };
}

export async function handleResourceLedgerHostReadinessPost(req: Request, machine: string,
  record: typeof recordHostReadinessHeartbeat = recordHostReadinessHeartbeat): Promise<Response> {
  if (req.method === 'GET') {
    const response = jsonResponse(machineReadiness(machine));
    response.headers.set('cache-control', 'no-store');
    return response;
  }
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'invalid-json' }, 400); }
  const raw = body && typeof body === 'object' && !Array.isArray(body)
    ? ((body as { heartbeat?: unknown }).heartbeat ?? body) : undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return jsonResponse({ error: 'heartbeat-required' }, 400);
  const row = raw as Partial<HostReadinessHeartbeat>;
  if (row.host !== undefined && row.host !== machine) return jsonResponse({ error: 'host-token-mismatch' }, 403);
  try {
    const heartbeat = { ...row, host: machine } as HostReadinessHeartbeat;
    record(heartbeat);
    const response = jsonResponse({ ok: true, host: machine, at: heartbeat.at }, 201);
    response.headers.set('cache-control', 'no-store');
    return response;
  } catch {
    return jsonResponse({ error: 'invalid-heartbeat' }, 400);
  }
}

/** WORLD-REGISTRY read view for coordinators (operator-gated under /v1/ops): every actor folded from the lease ledger.
 *  `?view=summary|anomalies|actors` (default actors) · filters `kind` · `state` · `owner` · `host`. Read-only — writes go
 *  through `eln world register|update` (owners) and the guardian's sweep. */
export function handleWorldApi(url: URL, now: Date = new Date(), events: () => ReturnType<typeof readResourceLedger> = readResourceLedger): Response {
  const v = url.searchParams.get('view');
  if (v !== null && v !== 'summary' && v !== 'anomalies' && v !== 'actors') return jsonResponse({ error: 'invalid-view' }, 400);
  try {
    const body = worldApiBody(foldWorld(events(), now), now, { view: (v ?? 'actors') as 'summary' | 'anomalies' | 'actors',
      kind: url.searchParams.get('kind'), state: url.searchParams.get('state'), owner: url.searchParams.get('owner'), host: url.searchParams.get('host') });
    // Coordinators read this over the network: secrets never leave, even if a crontab line carried one.
    const safe = body.actors ? { ...body, actors: body.actors.map(a => ({ ...a, purpose: a.purpose === null ? null : redactSecretText(a.purpose),
      meta: JSON.parse(redactSecretText(JSON.stringify(a.meta))) as Record<string, unknown> })) } : body;
    const response = jsonResponse(safe); response.headers.set('cache-control', 'no-store'); return response;
  } catch { return jsonResponse({ error: 'resource-ledger-unavailable' }, 503); }
}

let observationRecorderOverride: typeof recordResourceObservations | null = null;
/** Test seam; production appends to the shared resource ledger. */
export function setResourceObservationRecorderForTest(record: typeof recordResourceObservations | null): void {
  observationRecorderOverride = record;
}

/** RES-LEDGER-ONE-READ — owner-authenticated producer path (the caller, ops-api, has already checked the owner credential).
 *  Body `{ observations: [...] }` (or one observation object). Every row is validated before any is appended; the receive
 *  time is stamped here so a future-dated `at` cannot stay fresh. The product never reads the operator files these come
 *  from — RES's scripts POST what they measured. */
export async function handleResourceObservationsPost(req: Request, now: Date = new Date()): Promise<Response> {
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'invalid-json' }, 400); }
  const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  if (!isObject(body)) return jsonResponse({ error: 'observations-required' }, 400);
  const rows: unknown[] = Array.isArray(body.observations) ? body.observations : body.observations === undefined && 'event' in body ? [body] : [];
  if (rows.length === 0) return jsonResponse({ error: 'observations-required' }, 400);
  if (!rows.every(row => isObject(row) && isResourceObservationEventType(row.event)))
    return jsonResponse({ error: 'invalid-observation-kind' }, 400);
  const receivedAt = now.toISOString();
  const events = rows.map(row => ({ ...(row as Record<string, unknown>), receivedAt }) as unknown as ResourceObservationEvent);
  try { (observationRecorderOverride ?? recordResourceObservations)(events); }
  catch { return jsonResponse({ error: 'invalid-observation' }, 400); }
  const response = jsonResponse({ ok: true, recorded: events.length, receivedAt }, 201);
  response.headers.set('cache-control', 'no-store');
  return response;
}
