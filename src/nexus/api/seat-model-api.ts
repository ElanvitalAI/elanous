// SEAT-MODEL-DESIRED — the nexus door to a seat's brain model (PWA · desktop · guardian). Same ledger, same resolver as
// `eln seat model` (src/seat/seat-model-desired.ts):
//   GET  /v1/ops/world/seat-model?seat=OP           (operator)  → desired vs observed · state · the seat's note
//   POST /v1/ops/world/seat-model {seat, model, reason?} (owner) → writes desired as CEO (KING); the seat converges at its next turn boundary
// The daemon never drives the seat: the seat reads its ledger row at the boundary (a busy seat is never touched mid-turn).
import { jsonResponse } from './json-response.js';
import { readSeatModelView, writeSeatModelDesired } from '../../seat/seat-model-desired.js';

export interface SeatModelApiDeps {
  readonly stateRoot?: () => string;
  readonly now?: () => Date;
}

const stateRootOf = (deps: SeatModelApiDeps): string =>
  deps.stateRoot ? deps.stateRoot() : (require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js')).elanousStateRoot();

export function handleSeatModelGet(url: URL, deps: SeatModelApiDeps = {}): Response {
  const seat = (url.searchParams.get('seat') ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_-]{0,63}$/u.test(seat)) return jsonResponse({ error: 'invalid-seat' }, 400);
  try { return jsonResponse(readSeatModelView(stateRootOf(deps), seat)); }
  catch { return jsonResponse({ error: 'world-ledger-unavailable' }, 503); }
}

export async function handleSeatModelPost(req: Request, deps: SeatModelApiDeps = {}): Promise<Response> {
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'invalid-json' }, 400); }
  const fields = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
  if (typeof fields.seat !== 'string' || typeof fields.model !== 'string') return jsonResponse({ error: 'seat-and-model-required' }, 400);
  if (fields.reason !== undefined && typeof fields.reason !== 'string') return jsonResponse({ error: 'invalid-reason' }, 400);
  const written = writeSeatModelDesired({ stateRoot: stateRootOf(deps), seat: fields.seat, model: fields.model, by: 'KING',
    ...(typeof fields.reason === 'string' && fields.reason.trim() ? { reason: fields.reason } : {}), ...(deps.now ? { now: deps.now } : {}) });
  if (!written.ok) return jsonResponse({ error: written.code, message: written.message }, written.code === 'write-rejected' ? 503 : 400);
  const response = jsonResponse({ ok: true, seat: written.row.actorId, desired: written.row, choice: { id: written.choice.id, family: written.choice.family, billing: written.choice.billing } }, 201);
  response.headers.set('cache-control', 'no-store');
  return response;
}
