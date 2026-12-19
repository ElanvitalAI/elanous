// SEAT-MODEL-DESIRED (CEO 12-04 07:01 «slash command 로만 고칠 수 있는 게 결함 · 외부에서 CLI 등으로 · 넥서스에서 신호 등으로») —
// a seat's brain model is a field of the nexus world ledger (src/nexus/world · world_desired.model), not a slash command.
// Writers (`eln seat model` · the ops API · a person's `/model` in that seat) put the desired model there; the seat's own TUI
// converges at its next turn boundary (src/tui-client/seat-model-converge.ts) through the same session selection `/model`
// sets, keeps its context, and reports the model it now runs as observed. A message only wakes the seat (pty IPC), it never
// carries the truth.
//
// 세 얼굴: 관측 = `eln seat model <SEAT>` (desired ⊕ observed ⊕ note) · world_events desired/observed/diff/converged ·
//          `seat.model-desired-*` log rows ·
//          인지 = the model id is resolved only through the LLM catalog (graphs/policies/llm/catalog.yaml — ids · aliases ·
//          routes); an id the catalog does not name, a retired model, or a route that is not a brain is refused with a hint ·
//          수복과 인계 = a seat that cannot run the model (CLI missing · not signed in · no credential) keeps its old model and
//          reports observed = old ⊕ the reason; the writer sees «diverged: <reason>» and decides.
import { existsSync } from 'node:fs';
import { isAcpLlmBackendId, parseAcpModelRef } from '../llm/acp-llm/backends.js';
import { loadLlmCatalog, resolveCatalog, type CatalogModel, type CatalogRoute, type LlmCatalog } from '../kit/resource-facts/llm-catalog.js';
import { TIER_PROVIDERS } from '../model-tier/llm-tier-map.js';
import { issueWriterKey, signDesiredWrite, writerKeyPath, type DesiredWriter } from '../nexus/world/guard.js';
import { desiredWritePayload, worldDbPath, WorldStore } from '../nexus/world/store.js';
import type { ActorRole, DesiredRow, ObservedRow } from '../nexus/world/types.js';
import { isOpFaceSeat } from './director-seat.js';

export const SEAT_ID_RE = /^[A-Z][A-Z0-9_-]{0,63}$/u;

/** What a seat runs: the ledger value (`id` · `family`) and the session selection the TUI applies. */
export interface SeatModelChoice {
  /** world_desired.model — the model string the session runs (`claude:claude-opus-5-5` · `gpt-6.1-terra`). */
  readonly id: string;
  /** world_desired.provider — the route family (`acp:claude` · `openai-codex`). */
  readonly family: string;
  /** The session selection (`/provider use` shape). An ACP ref rides on `auto` (root-provider-flags · ACP-LLM-PR3-TUI-ROUTE). */
  readonly selection: { readonly provider: string; readonly model: string };
  /** The catalog model this names. */
  readonly catalogModel: string;
  readonly billing: string;
}

export type SeatModelRefusal = 'empty' | 'unknown-model' | 'retired-model' | 'not-a-brain-route';
export type SeatModelResolution =
  | { readonly ok: true; readonly choice: SeatModelChoice }
  | { readonly ok: false; readonly code: SeatModelRefusal; readonly message: string };

export interface ResolveDeps {
  readonly catalog?: LlmCatalog;
  /** Provider names the session selection accepts (default: the tier map's providers). */
  readonly providers?: readonly string[];
}

const BRAIN_CHANNELS = new Set(['acp', 'cli', 'api']);

function choiceFor(model: CatalogModel, route: CatalogRoute, providers: ReadonlySet<string>, acpModel?: string): SeatModelResolution {
  if (model.status === 'retired') {
    return { ok: false, code: 'retired-model', message: `${model.id} is retired in the LLM catalog — pick an active model` };
  }
  if (route.channel === 'acp' && isAcpLlmBackendId(route.provider)) {
    const id = `${route.provider}:${acpModel ?? route.modelId}`;
    return { ok: true, choice: { id, family: `acp:${route.provider}`, selection: { provider: 'auto', model: id }, catalogModel: model.id, billing: route.billing } };
  }
  if (BRAIN_CHANNELS.has(route.channel) && providers.has(route.provider)) {
    return { ok: true, choice: { id: route.modelId, family: route.provider, selection: { provider: route.provider, model: route.modelId }, catalogModel: model.id, billing: route.billing } };
  }
  return { ok: false, code: 'not-a-brain-route', message: `route ${route.name} (${route.provider} · ${route.channel}) is not a seat brain — use an acp, cli or api route` };
}

/** Active brain routes, for the «unknown id» hint (catalog order). */
function knownHint(catalog: LlmCatalog): string {
  const names: string[] = [];
  for (const m of catalog.models) {
    if (m.status !== 'active') continue;
    for (const r of m.routes) {
      if (r.channel === 'acp' && isAcpLlmBackendId(r.provider)) names.push(`${r.provider}:${m.id}`);
      else if (BRAIN_CHANNELS.has(r.channel) && !r.account) names.push(r.name);
    }
  }
  return [...new Set(names)].slice(0, 14).join(' · ');
}

/**
 * The one door from a model id to what a seat runs. Accepted forms:
 *   `claude:claude-opus-5-5` · `agy:gemini-4-hydrogen-high` — an ACP ref (the model must have an ACP route on that backend)
 *   `openai-codex:gpt-6.1-terra` — provider:model (the model must have a route on that provider)
 *   `terra` · `sol` · `or-glm` — a catalog route name ·  `gpt-6.1-terra` · `opus` — a catalog model id or alias (first brain route)
 */
export function resolveSeatModelId(raw: string, deps: ResolveDeps = {}): SeatModelResolution {
  const text = raw.trim();
  if (!text) return { ok: false, code: 'empty', message: 'model id is empty' };
  const catalog = deps.catalog ?? loadLlmCatalog();
  const providers = new Set(deps.providers ?? TIER_PROVIDERS);
  const unknown = (what: string): SeatModelResolution => ({ ok: false, code: 'unknown-model',
    message: `${what} is not in the LLM catalog (graphs/policies/llm/catalog.yaml) — known: ${knownHint(catalog)}` });

  const acp = parseAcpModelRef(text);
  if (acp) {
    if (!acp.model) return unknown(`"${text}" (no model after ${acp.backend}:)`);
    const named = resolveCatalog(acp.model, catalog)?.model
      ?? catalog.models.find((m) => m.routes.some((r) => r.provider === acp.backend && r.modelId === acp.model));
    if (!named) return unknown(`"${acp.model}"`);
    const route = named.routes.find((r) => r.provider === acp.backend && r.channel === 'acp');
    if (!route) return { ok: false, code: 'not-a-brain-route', message: `${named.id} has no ACP route on ${acp.backend} — see its routes in the LLM catalog` };
    return choiceFor(named, route, providers, acp.model);
  }

  const colon = text.indexOf(':');
  if (colon > 0 && providers.has(text.slice(0, colon))) {
    const provider = text.slice(0, colon);
    const model = text.slice(colon + 1).trim();
    for (const m of catalog.models) {
      const nameMatches = m.id === model || m.aliases.includes(model);
      const route = m.routes.find((r) => r.provider === provider && BRAIN_CHANNELS.has(r.channel) && (nameMatches || r.modelId === model || r.name === model));
      if (route) return choiceFor(m, route, providers);
    }
    return unknown(`"${model}" on ${provider}`);
  }

  const found = resolveCatalog(text, catalog);
  if (!found) return unknown(`"${text}"`);
  if (found.route) return choiceFor(found.model, found.route, providers);
  const route = found.model.routes.find((r) => r.channel === 'acp' || r.channel === 'cli')
    ?? found.model.routes.find((r) => r.channel === 'api');
  if (!route) return { ok: false, code: 'not-a-brain-route', message: `${found.model.id} has no acp, cli or api route` };
  return choiceFor(found.model, route, providers);
}

/** The choice a ledger row (or a session selection) names. Null when it no longer resolves. */
export function choiceFromLedger(model: string | undefined, provider: string | undefined, deps: ResolveDeps = {}): SeatModelChoice | null {
  if (!model) return null;
  const tries = provider && !provider.startsWith('acp:') && provider !== 'auto' && !parseAcpModelRef(model) ? [`${provider}:${model}`, model] : [model];
  for (const t of tries) {
    try {
      const r = resolveSeatModelId(t, deps);
      if (r.ok) return r.choice;
    } catch { /* an unreadable catalog resolves nothing */ }
  }
  return null;
}

/** The world role a seat id takes when it is registered by this door. */
export function seatActorRole(seat: string): ActorRole {
  if (isOpFaceSeat(seat)) return 'op'; // SEAT-RENAME-DIRECTOR: DIRECTOR is the OP seat
  if (seat.startsWith('HAND-')) return 'hand';
  return 'coord';
}

/** Who writes: a person at a plain terminal = CEO (KING) · OP (the DIRECTOR seat and the Claude OP proxy act as OP) · GUARDIAN. Any other seat is refused. */
export function seatModelWriter(caller: string | null): DesiredWriter | null {
  if (caller === null) return 'KING';
  if (isOpFaceSeat(caller) || caller === 'CLAUDE-OP') return 'OP';
  if (caller === 'GUARDIAN' || caller === 'KING') return caller;
  return null;
}

export type SeatModelWrite =
  | { readonly ok: true; readonly row: DesiredRow; readonly choice: SeatModelChoice; readonly keyIssued: boolean; readonly actorCreated: boolean }
  | { readonly ok: false; readonly code: SeatModelRefusal | 'invalid-seat' | 'write-rejected'; readonly message: string };

/** Write a seat's desired model into the world ledger (signed as `by`). The seat converges at its next turn boundary. */
export function writeSeatModelDesired(input: {
  readonly stateRoot: string; readonly seat: string; readonly model: string; readonly by: DesiredWriter;
  readonly reason?: string; readonly now?: () => Date; readonly resolve?: ResolveDeps;
}): SeatModelWrite {
  const seat = input.seat.trim().toUpperCase();
  if (!SEAT_ID_RE.test(seat)) return { ok: false, code: 'invalid-seat', message: `"${input.seat}" is not a seat id` };
  const resolved = resolveSeatModelId(input.model, input.resolve);
  if (!resolved.ok) return resolved;
  const { choice } = resolved;
  const store = WorldStore.fromStateRoot(input.stateRoot, input.now ? { now: input.now } : {});
  try {
    const actorCreated = !store.getActor(seat);
    if (actorCreated) store.upsertActor({ id: seat, kind: 'seat', role: seatActorRole(seat) });
    // The key is the local writer's own (eln world key issue does the same) — issued once, then reused.
    const keyIssued = !existsSync(writerKeyPath(input.stateRoot, input.by));
    issueWriterKey(input.stateRoot, input.by);
    const fields = { model: choice.id, provider: choice.family };
    const reason = input.reason?.trim() || undefined;
    const signature = signDesiredWrite(input.stateRoot, input.by, desiredWritePayload(seat, fields, reason));
    const row = store.setDesired(seat, fields, { by: input.by, signature, ...(reason ? { reason } : {}) });
    return { ok: true, row, choice, keyIssued, actorCreated };
  } catch (error) {
    return { ok: false, code: 'write-rejected', message: error instanceof Error ? error.message : String(error) };
  } finally {
    store.close();
  }
}

export type SeatModelState = 'no-desired' | 'pending' | 'converged' | 'diverged';
export interface SeatModelView {
  readonly seat: string;
  readonly desired?: DesiredRow;
  readonly observed?: ObservedRow;
  readonly state: SeatModelState;
  /** The seat's own reason when it could not run the desired model (latest observed event). */
  readonly note?: string;
}

/** desired vs observed for one seat. Never creates the ledger. */
export function readSeatModelView(stateRoot: string, rawSeat: string): SeatModelView {
  const seat = rawSeat.trim().toUpperCase();
  if (!existsSync(worldDbPath(stateRoot))) return { seat, state: 'no-desired' };
  const store = WorldStore.fromStateRoot(stateRoot);
  try {
    const desired = store.getDesired(seat);
    const observed = store.getObserved(seat);
    let note: string | undefined;
    for (const ev of store.events({ actorId: seat, limit: 20 })) {
      if (ev.type !== 'diff' && ev.type !== 'converged') continue;
      try { const p = JSON.parse(ev.payload) as { note?: unknown }; if (typeof p.note === 'string') note = p.note; } catch { /* a malformed row has no note */ }
      break;
    }
    if (!desired?.model) return { seat, ...(desired ? { desired } : {}), ...(observed ? { observed } : {}), state: 'no-desired' };
    const state: SeatModelState = !observed || Date.parse(observed.updatedAt) < Date.parse(desired.updatedAt)
      ? 'pending'
      : observed.model === desired.model ? 'converged' : 'diverged';
    return { seat, desired, ...(observed ? { observed } : {}), state, ...(note && state !== 'converged' ? { note } : {}) };
  } finally {
    store.close();
  }
}

/** Human lines for `eln seat model <SEAT>`. */
export function formatSeatModelView(view: SeatModelView): string[] {
  const d = view.desired;
  const o = view.observed;
  return [
    `${view.seat} model`,
    `  desired   ${d?.model ? `${d.model} (${d.provider ?? '-'}) · rev ${d.revision} · by ${d.writtenBy} · ${d.updatedAt}${d.reason ? ` · ${d.reason}` : ''}` : '-'}`,
    `  observed  ${o?.model ? `${o.model} (${o.provider ?? '-'}) · reported by ${o.reportedBy} · ${o.updatedAt}` : '-'}`,
    `  state     ${view.state}${view.note ? ` · ${view.note}` : ''}`,
  ];
}
