// ROOMS-LEDGER-P0 — the Rooms HTTP surface (`/v1/rooms…`). Transport only: every rule lives in the ledger's judges.
//   GET    /v1/rooms[?space=]                     → { spaces, rooms }           (rooms the caller can see)
//   POST   /v1/rooms            {space,title}     → room                         (creator joins)
//   GET    /v1/rooms/agents                       → invite catalog (autocomplete)
//   GET    /v1/rooms/<id>                         → room ⊕ working agents
//   POST   /v1/rooms/<id>/join | /leave
//   POST   /v1/rooms/<id>/agents  {agent}         → invite        DELETE /v1/rooms/<id>/agents/<address> → remove
//   GET    /v1/rooms/<id>/messages?after&limit&thread[&waitMs]   (waitMs = long-poll for the next line — no polling loop)
//   POST   /v1/rooms/<id>/messages {body,to?,replyTo?,thread?,as?}
//   POST   /v1/rooms/<id>/stop    {message?}     → ends the agents' work in progress (of one line, or of the room)
//   POST   /v1/rooms/<id>/read    {seq}
//   POST   /v1/rooms/<id>/messages/<messageId>/reactions {emoji} (toggle) · PATCH {body} · DELETE   (ROOMS-SLACK-LIKE · own lines)
//   POST   /v1/rooms/<id>/topic {topic} · POST /v1/rooms/<id>/pins {message, pinned}
//   GET    …/messages?after&waitMs&rev — wakes on a new line OR any change after rev; answers `changed` (lines as seen now)
//   POST   /v1/rooms/<id>/cards/<messageId> {choice}             (ROOMS-CARD-APPROVAL — a person answers; first answer closes)
// Identity: `authenticate` (the server's session/bearer check) returns the person. `as: <agent address>` is honoured only
// for an operator credential on this host (the CLI an invited seat/hand uses to answer) — and only while that agent is
// invited (the ledger refuses otherwise). Rooms another org owns answer 404, the same as rooms that do not exist.
import { frontPageOpen } from '../browser-shared/front-page.js';
import { loadVapidKeyPair } from '../web-push/vapid-keys.js';
import type { RoomsPolicy } from './room-policy.js';
import type { FingerAsk } from '../auth/finger-proof.js';
import { fingerGap, gapWords } from '../nexus/api/finger-of-request.js';
import { isAgentAddress, type RoomCardAnswer, type RoomCardGate, type RoomLedger, type RoomMessage, type RoomPrincipal, type RoomResult, type RoomSpace } from './room-ledger.js';
import type { RoomRouter } from './room-mention-route.js';
import type { RoomAutomation } from './room-schedule.js';

export interface RoomsCaller {
  readonly principal: Extract<RoomPrincipal, { kind: 'human' }>;
  /** Operator credential on this host (owner bearer) — may post `as` an invited agent. */
  readonly operator: boolean;
  /** Display names of the caller's spaces (space picker). */
  readonly spaceNames?: Readonly<Record<string, string>>;
}

export interface RoomsApiOptions {
  readonly ledger: RoomLedger;
  readonly router?: RoomRouter;
  readonly policy: RoomsPolicy;
  readonly push?: { subscribe: (owner: string, value: unknown) => string | null; unsubscribe: (owner: string, id: string) => void };
  readonly authenticate: (request: Request) => RoomsCaller | null | Promise<RoomsCaller | null>;
  /** DESKTOP-HITL-CARD — the decisions ledger behind a card's decisionRef (rooms-nexus wires the daemon's ledger):
   *  `decide` answers the decision before the room records the card answer (one decision, one answer everywhere);
   *  `closed` says a decision was already answered on another surface (the card then reads as closed). */
  readonly decisions?: RoomsDecisions;
  /** The Automations that are on in a room (the schedule ledger; Rooms keeps none of its own). */
  readonly automations?: (roomId: string) => readonly RoomAutomation[];
}

export interface RoomsDecisions {
  readonly decide: RoomCardGate;
  /** This answer cannot be taken back, so a page on a phone does not give it. */
  /** What a person must read before they sign it: from the decision itself, not from the line in the room. */
  readonly words?: (card: Parameters<RoomCardGate>[0], option: Parameters<RoomCardGate>[1]) => string | undefined;
  readonly needsFinger?: (card: Parameters<RoomCardGate>[0], option: Parameters<RoomCardGate>[1]) => boolean | 'choice' | 'every-choice';
  readonly closed: (ref: string) => { readonly label: string; readonly at: number; readonly via: string } | null;
}

export interface RoomsApi {
  readonly matches: (pathname: string) => boolean;
  readonly handle: (request: Request) => Promise<Response | undefined>;
}

const ROOMS_PATH = '/v1/rooms';
const ROOM_PATH_RE = /^\/v1\/rooms\/(rm-[0-9a-f]{12})(?:\/(join|leave|messages|read|agents|cards|topic|pins|stop|automations)(?:\/([^/]{1,80})(?:\/(reactions))?)?)?$/;

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const fromResult = <T>(result: RoomResult<T>, map: (v: T) => unknown = (v) => v): Response =>
  result.ok ? json(map(result.value)) : json({ error: result.error, message: result.message }, result.status);

async function readJson(request: Request, maxBytes: number): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) return null;
  try {
    const v = text ? JSON.parse(text) as unknown : {};
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch { return null; }
}

/** A card whose decision was answered on another surface (Work · Telegram · phone) reads as answered here too. */
function closedElsewhere(messages: readonly RoomMessage[], cards: Readonly<Record<string, RoomCardAnswer>>, decisions: RoomsDecisions | undefined): Readonly<Record<string, RoomCardAnswer>> {
  if (!decisions) return cards;
  let out: Record<string, RoomCardAnswer> | null = null;
  for (const m of messages) {
    const ref = m.card?.decisionRef;
    if (!ref || cards[m.id]) continue;
    const closed = decisions.closed(ref);
    if (!closed) continue;
    const option = m.card!.options.find((o) => o.label.toLowerCase() === closed.label.toLowerCase());
    out ??= { ...cards };
    out[m.id] = { choice: option?.key ?? closed.label, by: 'human:elsewhere', byName: `Answered on ${closed.via}`, at: closed.at };
  }
  return out ?? cards;
}

export function roomsInviteCatalog(policy: RoomsPolicy): { readonly agents: readonly { readonly address: string; readonly label: string; readonly runtime: string }[]; readonly families: readonly string[]; readonly reactions: { readonly quick: readonly string[]; readonly picker: readonly string[] } } {
  return { agents: policy.agents.map((a) => ({ address: a.address, label: a.label, runtime: a.runtime })), families: policy.families.map((f) => f.prefix), reactions: { quick: policy.reactions.quick, picker: policy.reactions.picker } };
}

export function createRoomsApi(options: RoomsApiOptions): RoomsApi {
  const { ledger, router, policy } = options;
  const matches = (pathname: string): boolean => pathname === ROOMS_PATH || pathname.startsWith(`${ROOMS_PATH}/`);
  return {
    matches,
    async handle(request) {
      const url = new URL(request.url);
      const path = url.pathname;
      if (!matches(path)) return undefined;
      const caller = await options.authenticate(request);
      if (!caller) return json({ error: 'unauthorized' }, 401);
      const person = caller.principal;
      const method = request.method;

      if (path === `${ROOMS_PATH}/push/key` && method === 'GET') {
        if (!options.push) return json({ error: 'push-unavailable' }, 503);
        return json({ publicKey: (await loadVapidKeyPair()).publicKey });
      }
      if (path === `${ROOMS_PATH}/push` && method === 'POST') {
        if (!options.push) return json({ error: 'push-unavailable' }, 503);
        const body = await readJson(request, policy.ledger.requestMaxBytes);
        if (!body) return json({ error: 'invalid-json' }, 400);
        const id = options.push.subscribe(person.address, body.subscription);
        return id ? json({ id }) : json({ error: 'invalid-or-owned-subscription' }, 400);
      }
      if (path.startsWith(`${ROOMS_PATH}/push/`) && method === 'DELETE') {
        if (!options.push) return json({ error: 'push-unavailable' }, 503);
        options.push.unsubscribe(person.address, path.slice(`${ROOMS_PATH}/push/`.length));
        return json({ ok: true });
      }
      if (path === ROOMS_PATH) {
        if (method === 'GET') {
          const space = url.searchParams.get('space') ?? undefined;
          return json({
            me: { address: person.address, ...(person.name ? { name: person.name } : {}) },
            spaces: person.spaces.map((s: RoomSpace) => ({ id: s, name: caller.spaceNames?.[s] ?? (s.startsWith('personal:') ? 'Personal' : s.slice('org:'.length)) })),
            rooms: ledger.listRooms(person, space ? { space } : undefined),
            // Whether a bot may read the page beside the talk at all: the page tells the person which it is.
            readsPageBeside: frontPageOpen(),
            // ROOMS-DM: people you can message, per org space (seen in that space's rooms).
            people: Object.fromEntries(person.spaces.filter((s) => s.startsWith('org:')).map((s) => [s, ledger.people(person, s)])),
          });
        }
        if (method === 'POST') {
          const body = await readJson(request, policy.ledger.requestMaxBytes);
          if (!body) return json({ error: 'invalid-json' }, 400);
          return fromResult(ledger.createRoom(person, { space: String(body.space ?? ''), title: String(body.title ?? '') }), (room) => ({ room }));
        }
        return json({ error: 'method-not-allowed' }, 405);
      }
      if (path === `${ROOMS_PATH}/dms`) {
        if (method !== 'POST') return json({ error: 'method-not-allowed' }, 405);
        const body = await readJson(request, policy.ledger.requestMaxBytes);
        if (!body) return json({ error: 'invalid-json' }, 400);
        return fromResult(ledger.openDm(person, { with: String(body.with ?? ''), ...(typeof body.space === 'string' ? { space: body.space } : {}) }), (room) => ({ room }));
      }
      if (path === `${ROOMS_PATH}/agents`) {
        if (method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
        return json(roomsInviteCatalog(policy));
      }

      const match = ROOM_PATH_RE.exec(path);
      if (!match) return json({ error: 'not-found' }, 404);
      let tail: string | undefined;
      if (match[3]) {
        try { tail = decodeURIComponent(match[3]); } catch { return json({ error: 'bad-path' }, 400); }
      }
      const roomId = match[1]!, sub = match[2], leaf = match[4];
      if (leaf && sub !== 'messages') return json({ error: 'not-found' }, 404);

      if (!sub) {
        if (method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
        return fromResult(ledger.getRoom(person, roomId), (room) => ({ room, working: router?.working(roomId) ?? [] }));
      }
      if (sub === 'join' || sub === 'leave') {
        if (method !== 'POST' || tail) return json({ error: 'method-not-allowed' }, 405);
        return fromResult(sub === 'join' ? ledger.join(person, roomId) : ledger.leave(person, roomId), (room) => ({ room }));
      }
      if (sub === 'agents') {
        if (method === 'POST' && !tail) {
          const body = await readJson(request, policy.ledger.requestMaxBytes);
          if (!body) return json({ error: 'invalid-json' }, 400);
          return fromResult(ledger.invite(person, roomId, String(body.agent ?? '')), (room) => ({ room }));
        }
        if (method === 'DELETE' && tail) return fromResult(ledger.removeAgent(person, roomId, tail), (room) => ({ room }));
        return json({ error: 'method-not-allowed' }, 405);
      }
      if (sub === 'cards') {
        if (method !== 'POST' || !tail) return json({ error: 'method-not-allowed' }, 405);
        const body = await readJson(request, policy.ledger.requestMaxBytes);
        if (!body || typeof body.choice !== 'string') return json({ error: 'choice-required' }, 400);
        let ask: FingerAsk | undefined;
        const answered = ledger.answerCard(person, roomId, tail, body.choice, (card, option, by) => {
          const finger = options.decisions?.needsFinger?.(card, option);
          const { gap } = finger ? fingerGap(request, body, { kind: 'room', id: `${roomId}/${tail}`, answer: option.key, text: options.decisions?.words?.(card, option) ?? option.label }) : { gap: null };
          if (!gap) return options.decisions?.decide(card, option, by) ?? null;
          ask = gap.ask;
          const { error, message } = gapWords(gap, finger === 'every-choice');
          return { status: 403, error, message };
        });
        return ask && !answered.ok ? json({ error: answered.error, message: answered.message, ask }, answered.status) : fromResult(answered);
      }
      if (sub === 'topic') {
        if (method !== 'POST' || tail) return json({ error: 'method-not-allowed' }, 405);
        const body = await readJson(request, policy.ledger.requestMaxBytes);
        if (!body || typeof body.topic !== 'string') return json({ error: 'topic-required' }, 400);
        return fromResult(ledger.setTopic(person, roomId, body.topic), (room) => ({ room }));
      }
      if (sub === 'pins') {
        if (method !== 'POST' || tail) return json({ error: 'method-not-allowed' }, 405);
        const body = await readJson(request, policy.ledger.requestMaxBytes);
        if (!body || typeof body.message !== 'string') return json({ error: 'message-required' }, 400);
        return fromResult(ledger.pin(person, roomId, body.message, body.pinned !== false), (room) => ({ room }));
      }
      if (sub === 'automations') {
        if (method !== 'GET' || tail) return json({ error: 'method-not-allowed' }, 405);
        return fromResult(ledger.getRoom(person, roomId), () => ({ automations: options.automations?.(roomId) ?? [] }));
      }
      if (sub === 'stop') {
        if (method !== 'POST' || tail) return json({ error: 'method-not-allowed' }, 405);
        const body = await readJson(request, policy.ledger.requestMaxBytes);
        if (!body) return json({ error: 'invalid-json' }, 400);
        return fromResult(ledger.getRoom(person, roomId), () => ({ stopped: router?.stop(roomId, typeof body.message === 'string' ? body.message : undefined) ?? 0 }));
      }
      if (sub === 'read') {
        if (method !== 'POST' || tail) return json({ error: 'method-not-allowed' }, 405);
        const body = await readJson(request, policy.ledger.requestMaxBytes);
        if (!body || typeof body.seq !== 'number') return json({ error: 'seq-required' }, 400);
        return fromResult(ledger.markRead(person, roomId, body.seq));
      }
      // messages
      if (tail) {
        if (leaf === 'reactions') {
          if (method !== 'POST') return json({ error: 'method-not-allowed' }, 405);
          const body = await readJson(request, policy.ledger.requestMaxBytes);
          if (!body || typeof body.emoji !== 'string') return json({ error: 'emoji-required' }, 400);
          return fromResult(ledger.react(person, roomId, tail, body.emoji));
        }
        if (method === 'PATCH') {
          const body = await readJson(request, policy.ledger.requestMaxBytes);
          if (!body || typeof body.body !== 'string') return json({ error: 'body-required' }, 400);
          return fromResult(ledger.edit(person, roomId, tail, body.body), (message) => ({ message }));
        }
        if (method === 'DELETE') return fromResult(ledger.remove(person, roomId, tail), (message) => ({ message }));
        return json({ error: 'method-not-allowed' }, 405);
      }
      if (method === 'GET') {
        const num = (k: string): number | undefined => { const v = url.searchParams.get(k); const n = v === null ? NaN : Number(v); return Number.isInteger(n) && n >= 0 ? n : undefined; };
        const after = num('after'), limit = num('limit'), waitMs = num('waitMs'), rev = num('rev');
        const thread = url.searchParams.get('thread') ?? undefined;
        if (waitMs !== undefined && after !== undefined) {
          const waited = await ledger.wait(person, roomId, after, Math.min(waitMs, policy.ledger.waitMaxMs), rev);
          if (!waited.ok) return fromResult(waited);
        }
        const changed = rev !== undefined ? ledger.changedSince(person, roomId, rev) : undefined;
        return fromResult(ledger.read(person, roomId, { ...(after !== undefined ? { after } : {}), ...(limit !== undefined ? { limit } : {}), ...(thread ? { thread } : {}) }),
          (page) => ({ ...page, cards: closedElsewhere(page.messages, page.cards, options.decisions), working: router?.working(roomId) ?? [], live: router?.live(roomId) ?? [], ...(changed?.ok ? { changed: changed.value.messages } : {}) }));
      }
      if (method === 'POST') {
        const body = await readJson(request, policy.ledger.requestMaxBytes);
        if (!body) return json({ error: 'invalid-json' }, 400);
        let principal: RoomPrincipal = person;
        if (body.as !== undefined) {
          if (!caller.operator) return json({ error: 'as-requires-operator', message: 'posting as an agent needs the operator credential on this host' }, 403);
          if (!isAgentAddress(body.as)) return json({ error: 'bad-agent', message: 'as must be an agent address' }, 400);
          principal = { kind: 'agent', address: body.as };
        }
        const to = Array.isArray(body.to) ? body.to.filter((t): t is string => typeof t === 'string') : undefined;
        const posted = ledger.post(principal, roomId, {
          body: typeof body.body === 'string' ? body.body : '',
          ...(to ? { to } : {}),
          ...(body.only === true ? { only: true } : {}),
          ...(body.shared !== undefined ? { shared: body.shared } : {}),
          ...(typeof body.replyTo === 'string' ? { replyTo: body.replyTo } : {}),
          ...(typeof body.thread === 'string' ? { thread: body.thread } : {}),
          ...(body.as !== undefined ? { kind: 'answer' as const } : {}),
          ...(body.card && typeof body.card === 'object' ? { card: body.card as { options: { key: string; label: string }[]; decisionRef?: string } } : {}),
        });
        // Said by the app only; kept with the answers that are under way, never in the room.
        if (posted.ok && body.beside === true && principal === person) router?.besideLine(roomId, posted.value.message.id);
        return fromResult(posted, (outcome) => ({ message: outcome.message, routed: outcome.route, notInvited: outcome.notInvited }));
      }
      return json({ error: 'method-not-allowed' }, 405);
    },
  };
}
