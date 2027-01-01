// NEXUS · host registry API (HOSTS-FROM-REGISTRY-TAGS · 대표 12-05 15:45 «수호자는 원장을 넥서스와 연계해서 관리 · CRUD»).
//   GET  /v1/ops/world/hosts[?tag=<selector>&all=1]  operator — active hosts the selector picks (or every row) with tags · state · health
//   POST /v1/ops/world/hosts                          owner credential (= CROWN) — { op, host, reason, addTags?, removeTags?, kind? }
// The same write door as `eln world host …` (src/resource-ledger/host-registry.ts writeHost): schema validation · idempotent ·
// audited. GUARDIAN-only fields (health · heartbeat · sanitize · golden image · capacity) are refused here — GUARDIAN writes them locally.
import { jsonResponse } from '../api/json-response.js';

export function handleHostRegistryGet(url: URL): Response {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rf = require('../../kit/resource-facts/index.js') as typeof import('../../kit/resource-facts/index.js');
    const f = rf.resourceFacts({ fresh: true });
    // The same rule hostsByTag keeps: a paid VM nobody approved is never handed to a consumer.
    const rows = [...f.hosts, ...(f.retiredHosts ?? [])].filter(h => url.searchParams.get('all') === '1' || !h.paid || h.paidApproved).map(h => ({ ...h, tags: h.tags ?? [], state: h.state ?? 'active', registryHealth: h.registryHealth ?? 'ready' }));
    const picked = url.searchParams.get('all') === '1' ? rows : rf.selectFrom(rows, url.searchParams.get('tag') ?? '', rf.tryHostTagSchema());
    return jsonResponse({ hosts: picked.map(h => ({ host: h.host, tags: h.tags, state: h.state, health: h.registryHealth, routeHealth: h.health, paid: h.paid, hq: h.hq, guardian: h.guardian ?? null })) });
  } catch { return jsonResponse({ error: 'host-registry-unavailable' }, 503); }
}

const OPS = new Set(['add', 'tag', 'retire', 'rm', 'restore']);
const GUARDIAN_ONLY = ['health', 'lastHeartbeatAt', 'lastHeartbeatSource', 'lastSanitizeAt', 'sanitizeVerdict', 'goldenImage', 'capacity'] as const;
const strList = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every(x => typeof x === 'string') ? v as string[] : undefined);

export async function handleHostRegistryPost(req: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; } catch { return jsonResponse({ error: 'invalid-json' }, 400); }
  if (!body || typeof body !== 'object' || typeof body.op !== 'string' || !OPS.has(body.op) || typeof body.host !== 'string' || typeof body.reason !== 'string') {
    return jsonResponse({ error: 'invalid-body', need: '{ op: add|tag|retire|rm|restore, host, reason, addTags?, removeTags?, kind? }' }, 400);
  }
  // GUARDIAN-only fields are refused whole — never silently dropped while the rest applies.
  const guardianOnly = GUARDIAN_ONLY.filter(k => body[k] !== undefined);
  if (guardianOnly.length) return jsonResponse({ error: 'guardian-only-fields', fields: guardianOnly, why: 'health · heartbeat · sanitize · golden image · capacity are written by GUARDIAN only' }, 422);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const hr = require('../../resource-ledger/host-registry.js') as typeof import('../../resource-ledger/host-registry.js');
  const addTags = strList(body.addTags); const removeTags = strList(body.removeTags);
  // A malformed field is refused, never dropped while the rest of the write goes ahead.
  const bad = [body.addTags !== undefined && !addTags ? 'addTags' : '', body.removeTags !== undefined && !removeTags ? 'removeTags' : '',
    body.kind !== undefined && body.kind !== 'vm' && body.kind !== 'host' ? 'kind' : ''].filter(Boolean);
  if (bad.length) return jsonResponse({ error: 'invalid-fields', fields: bad, need: 'addTags/removeTags: string[] · kind: vm|host' }, 400);
  try {
    const plan = hr.writeHost({ op: body.op as 'add', host: body.host, reason: body.reason, by: 'CROWN',
      ...(addTags ? { addTags } : {}), ...(removeTags ? { removeTags } : {}), ...(body.kind === 'vm' || body.kind === 'host' ? { kind: body.kind } : {}) });
    return jsonResponse({ result: plan.result, why: plan.why, after: plan.after }, plan.result === 'refused' ? 422 : 200);
  } catch (error) {
    return jsonResponse({ error: 'host-registry-write-failed', why: error instanceof Error ? error.message : String(error) }, 503);
  }
}

// HOST-CHANGE-RECORD (대표 12-06 18:1x «외부에서도 머신 변경사항을 기록하게끔»):
//   POST /v1/world/hosts/change   machine token (the heartbeat door's credential) — { change: { host, change, reason, source?, observedAt?, key? } }
// The same door as `eln world host record` on the HQ (src/resource-ledger/host-change.ts recordHostChange): the HQ ledger is the only
// one; the writer is `machine:<token machine>`, the source says who made the change. GUARDIAN reacts in the same request (one ledger lock).
export interface HostChangePostDeps {
  /** record ⊕ GUARDIAN's reaction in one ledger lock (default: host-change.ts recordAndReact on the live ledger) */
  readonly run?: typeof import('../../resource-ledger/host-change.js').recordAndReact;
  readonly wake?: (row: { host: string; change: string; key: string }) => void;
}
export async function handleHostChangePost(req: Request, machine: string, deps: HostChangePostDeps = {}): Promise<Response> {
  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; } catch { return jsonResponse({ error: 'invalid-json' }, 400); }
  const c = body && typeof body === 'object' && body.change && typeof body.change === 'object' && !Array.isArray(body.change) ? body.change as Record<string, unknown> : null;
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);
  if (!c || !str(c.host) || !str(c.change) || !str(c.reason)) return jsonResponse({ error: 'invalid-body', need: '{ change: { host, change, reason, source?, observedAt?, key? } }' }, 400);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const hc = require('../../resource-ledger/host-change.js') as typeof import('../../resource-ledger/host-change.js');
  if (!hc.isHostChange(c.change)) return jsonResponse({ result: 'refused', why: `unknown change «${String(c.change)}» (allowed: ${hc.HOST_CHANGES.join(' · ')})` }, 422);
  let plan: import('../../resource-ledger/host-change.js').HostChangePlan;
  let reactions: import('../../resource-ledger/host-change.js').Reaction[] = [];
  try {
    const done = (deps.run ?? hc.recordAndReact)([{ host: str(c.host)!, change: c.change, reason: str(c.reason)!, by: `machine:${machine}`,
      source: str(c.source) ?? `machine:${machine}`, ...(str(c.observedAt) ? { observedAt: str(c.observedAt) } : {}), ...(str(c.key) ? { key: str(c.key) } : {}) }]);
    plan = done.plans[0]!; reactions = done.reactions;
  } catch { return jsonResponse({ error: 'host-change-unavailable' }, 503); }
  if (plan.result === 'refused') return jsonResponse({ result: plan.result, why: plan.why }, 422);
  if (plan.result === 'recorded') {
    try {
      (deps.wake ?? ((row) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const te = require('../../loops/trigger-events.js') as typeof import('../../loops/trigger-events.js');
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
        te.appendTriggerEvent(te.triggerEventLedgerPath(effectiveInstanceRoot()), hc.loadChangePolicy().wakeTopic, row);
      }))({ host: plan.event!.host, change: plan.event!.change, key: plan.event!.key });
    } catch { /* the inline reaction already ran */ }
  }
  return jsonResponse({ result: plan.result, why: plan.why, reactions: reactions.map(r => ({ host: r.host, change: r.change, result: r.result, cognition: r.cognition, action: r.action })) }, plan.result === 'recorded' ? 201 : 200);
}
