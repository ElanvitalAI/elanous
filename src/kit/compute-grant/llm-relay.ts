// kit/compute-grant — the class LLM relay (GRANT-CLASS-LLM-ALL-TOOLS · 대표 12-10 «오늘 1순위»). 🔗 내부 문서 `COMPUTE-GRANT` §9i
//
// A seat's tools (Codex · Claude Code · Claude Desktop 3P · Elanous chat) hold only the seat token (`egs_…`) and call the relay's
// protocol surfaces; the relay calls the provider with the seat's own limited, same-day key. So:
//   · no provider key on the student PC — the token works only here, only for the allowed paths, and dies with the seat / grant
//   · the provider still enforces the seat's limit and expiry on that key (two fences: the key's limit ⊕ the relay's checks)
//   · the seat key lives in this process's memory only (never on disk, never in the ledger — sha256 there as before); a relay
//     restart mints a new one and switches the old one off (issueSeatKey), carrying what the seat already spent
// Wire: `/llm/<surface>/<path>` — the surface (policy `relay_surfaces`) names the protocol: `openai` = Responses API (Codex speaks
// only `/v1/responses` · wire_api=responses) · `anthropic` = Messages API (Claude Code `ANTHROPIC_BASE_URL` · Claude Desktop
// third-party gateway, whose model picker shows only ids naming claude/anthropic from `GET /v1/models`).
// The token may come as `Authorization: Bearer` (Codex · Claude Desktop bearer · Claude Code ANTHROPIC_AUTH_TOKEN) or `x-api-key`
// (Claude Code ANTHROPIC_API_KEY · Claude Desktop x-api-key scheme). Upstream answers stream through as they come.
import type { GrantPolicy, LlmKeyProviderSpec, LlmSurfaceSpec } from './policy.js';
import { maskKey } from './providers.js';
import type { GrantRow, GrantStore, RefusalCode, SeatRow } from './store.js';
import { classModelOf, issueSeatKey, type LlmKeysClient } from './llm-keys.js';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export interface LlmRelayAudit { event: 'llm'; grant?: string; seat?: string; surface?: string; outcome: 'ok' | 'refused' | 'error'; code?: string; status?: number; ms?: number; detail?: string;
  /** the model the call went out with when the surface pins it (CLASS-MODEL-LUNA-TERRA) */
  model?: string }
export interface LlmRelayDeps {
  store: GrantStore;
  policy(): GrantPolicy;
  llmKeysFor(grant: GrantRow): Promise<LlmKeysClient | null>;
  record(row: LlmRelayAudit): void;
  fetch?: Fetch;
  now?: () => number;
  /** the largest request body passed on (Codex sends whole conversations) */
  maxBodyBytes?: number;
}

const STATUS: Partial<Record<RefusalCode | 'not-relayed' | 'path-not-allowed' | 'model-not-allowed' | 'unavailable' | 'too-large', number>> = {
  'unknown-seat': 401, 'seat-revoked': 403, 'grant-revoked': 403, 'grant-expired': 403, 'grant-paused': 503, 'not-yet-open': 425,
  'seat-cap-reached': 402, 'budget-exhausted': 402, busy: 429, 'not-relayed': 404, 'path-not-allowed': 404, 'model-not-allowed': 403, unavailable: 503, 'too-large': 413,
};
const TEXT: Record<string, string> = {
  'unknown-seat': 'This device has no seat on this class credit.', 'seat-revoked': 'Your seat was withdrawn by the instructor.',
  'grant-revoked': 'The class session has ended.', 'grant-expired': 'The class credit has expired.', 'grant-paused': 'The class credit is paused.',
  'not-yet-open': 'The class credit opens when the class starts.', 'seat-cap-reached': 'You have used your share of the class credit.',
  'budget-exhausted': 'The class credit is used up.', busy: 'Your key is being prepared — try again in a moment.',
  'not-relayed': 'This class credit is not served through the relay.', 'path-not-allowed': 'Not available through the class relay.',
  'model-not-allowed': 'That model is not part of the class credit.', unavailable: 'The instructor has to reconnect the class credit.',
  'bad-image-request': 'Enter a valid image prompt and size.',
  'too-large': 'The request is too large for the class relay.', 'provider-error': 'The AI provider could not be reached — try again in a minute.',
};
/** A refusal in the shape the calling tool reads (OpenAI `{error:{message,code}}` · Anthropic `{type:'error',error:{type,message}}`). */
function refuse(surface: string | null, code: string, status = STATUS[code as keyof typeof STATUS] ?? 502): Response {
  const message = TEXT[code] ?? code;
  const body = surface === 'anthropic' ? { type: 'error', error: { type: status === 401 ? 'authentication_error' : status === 403 ? 'permission_error' : status === 429 ? 'rate_limit_error' : 'api_error', message, code } } : { error: { message, code, type: code } };
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

/** The seat token from whichever header the tool uses. Never a provider key: only the `egs_` shape is accepted. */
export function seatTokenOf(request: Request): string | null {
  const auth = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? request.headers.get('x-api-key') ?? '';
  return /^egs_[A-Za-z0-9_-]{20,80}$/.test(auth) ? auth : null;
}

/** Headers passed upstream: content negotiation and the vendor's protocol headers only (no cookies, no client auth). */
const PASS_HEADERS = ['content-type', 'accept', 'anthropic-version', 'anthropic-beta', 'openai-beta', 'x-stainless-helper-method'];
const PASS_BACK = ['content-type', 'cache-control', 'retry-after', 'request-id', 'x-request-id', 'openai-processing-ms'];

// Direct-key grants keep their existing key and brain handoff. Only the Responses route
// may use it, and only against the same provider origin as the issuing policy.
export function classResponsesSurface(policy: GrantPolicy, provider: string) {
  const spec = policy.llmKeys[provider];
  const surface = policy.llmKeys['openrouter-relay']?.surfaces.openai;
  if (provider === 'openrouter' && spec?.delivery === 'key' && surface?.maxOutputTokens &&
      surface.pinModel && surface.upstream + '/v1' === spec.apiBase) return surface;
  return undefined;
}

export function makeLlmRelay(deps: LlmRelayDeps) {
  const doFetch: Fetch = deps.fetch ?? ((u, i) => fetch(u, i));
  const now = deps.now ?? Date.now;
  const maxBody = deps.maxBodyBytes ?? 16 * 1024 * 1024;
  /** whose key pays: the seat's own, or the code's when its PCs share one (CLASS-CODE-MANY-PCS) */
  const payer = (grant: GrantRow, seat: SeatRow): string => deps.store.oneShare(grant.id) ? grant.id : seat.id;
  /** payer → its key, in memory only · a mint in flight is shared so two first calls never mint twice */
  const keys = new Map<string, { key: string; keyId: string }>();
  const creditBlocked = new Set<string>();
  const minting = new Map<string, Promise<{ ok: true; key: string } | { ok: false; code: string }>>();
  const audit = (row: LlmRelayAudit) => { try { deps.record(row); } catch { /* audit never blocks a call */ } };

  /** The seat's live key — minted (limit = what is left of its share · expiry = the grant's) the first time it is needed. */
  async function seatKey(grant: GrantRow, seat: SeatRow, spec: LlmKeyProviderSpec): Promise<{ ok: true; key: string } | { ok: false; code: string }> {
    const who = payer(grant, seat);
    const have = keys.get(who);
    if (have && deps.store.seatKeys(grant.id, seat.id, true).some((k) => k.id === have.keyId)) return { ok: true, key: have.key };
    keys.delete(who);
    const running = minting.get(who);
    if (running) return running;
    const p = (async () => {
      let client: LlmKeysClient | null = null;
      try { client = await deps.llmKeysFor(grant); } catch { client = null; }
      if (!client) return { ok: false as const, code: 'unavailable' };
      const r = await issueSeatKey(deps.store, client, spec, grant, seat, { now });
      if (!r.ok) return { ok: false as const, code: r.refusal };
      keys.set(who, { key: r.issued.key, keyId: r.issued.keyId });
      return { ok: true as const, key: r.issued.key };
    })().finally(() => minting.delete(who));
    minting.set(who, p);
    return p;
  }

  /** Why this seat may not call now (null = it may). */
  function seatRefusal(grant: GrantRow | null, seat: SeatRow | null): RefusalCode | null {
    if (!seat || !grant) return 'unknown-seat';
    if (seat.revoked_at) return 'seat-revoked';
    if (grant.status === 'revoked') return 'grant-revoked';
    if (grant.status === 'paused') return 'grant-paused';
    const t = now();
    if (Date.parse(grant.expires_at) <= t) return 'grant-expired';
    if (grant.valid_from && Date.parse(grant.valid_from) > t) return 'not-yet-open';
    return null;
  }

  return {
    /** Mint the seat's key at redeem time (refusals — budget, seat share — show at once) · the key stays here. */
    async prepare(grant: GrantRow, seat: SeatRow): Promise<{ ok: true } | { ok: false; code: string }> {
      const spec = deps.policy().llmKeys[grant.provider];
      if (!spec || spec.delivery !== 'relay') return { ok: false, code: 'not-relayed' };
      const r = await seatKey(grant, seat, spec);
      return r.ok ? { ok: true } : r;
    },
    /** Forget the seat's key (the seat was given back / revoked — its key is switched off by the caller). */
    forget(seatId: string): void { keys.delete(seatId); creditBlocked.delete(seatId); },
    creditBlocked(seatId: string): boolean { return creditBlocked.has(seatId); },

    async handle(request: Request): Promise<Response | null> {
      const url = new URL(request.url);
      const m = /^\/llm\/([a-z][a-z0-9-]{0,23})\/(.+)$/.exec(url.pathname);
      if (!m) return null;
      const started = now();
      const surfaceId = m[1]!;
      const path = m[2]!;
      const token = seatTokenOf(request);
      const responses = surfaceId === 'openai' && path === 'v1/responses' && request.method === 'POST';
      const direct = !token && responses ? /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] : undefined;
      const seat = token ? deps.store.seatByToken(token) : direct ? deps.store.seatByLiveKey(direct) : null;
      const grant = seat ? deps.store.grant(seat.grant_id) : null;
      const no = (code: string, status?: number) => { audit({ event: 'llm', grant: grant?.id, seat: seat?.id, surface: surfaceId, outcome: 'refused', code, ms: now() - started }); return refuse(surfaceId, code, status); };
      const refusal = seatRefusal(grant, seat);
      if (refusal) return no(refusal);
      const policy = deps.policy();
      const spec = policy.llmKeys[grant!.provider];
      const surface: LlmSurfaceSpec | undefined = direct ? classResponsesSurface(policy, grant!.provider)
        : spec?.delivery === 'relay' ? spec.surfaces[surfaceId] : undefined;
      if (!spec || !surface) return no('not-relayed');
      const imagePath = !!surface.image && path === surface.image.path;
      if (imagePath && (request.method !== 'POST' || url.search)) return no('path-not-allowed');
      if (imagePath && grant!.per_seat_micros < (surface.image!.fromPerSeatMicros ?? 0)) return no('not-yet-open');
      if (!imagePath && !surface.paths.some((re) => new RegExp(`^(?:${re})$`).test(path))) return no('path-not-allowed');

      let body: ArrayBuffer | undefined;
      let pinned: string | undefined;
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        if (Number(request.headers.get('content-length') ?? 0) > maxBody) return no('too-large');
        const buf = await request.arrayBuffer();
        if (buf.byteLength > maxBody) return no('too-large');
        body = buf;
        if (imagePath) {
          // CLASS-IMAGE-RELAY: the image path goes out with the surface's image model only — no model or that model (full or bare id)
          // is accepted, anything else is refused before the provider · one image, base64, no stream (the seat key pays per image)
          let parsed: Record<string, unknown> | null = null;
          try { const j = JSON.parse(new TextDecoder().decode(buf)) as unknown; parsed = j && typeof j === 'object' && !Array.isArray(j) ? j as Record<string, unknown> : null; } catch { parsed = null; }
          const want = surface.image!.model;
          const asked = parsed?.model;
          if (!parsed || (asked !== undefined && asked !== '' && asked !== want && asked !== want.split('/').pop())) return no('model-not-allowed');
          // Only Studio's inputs cross this boundary. Never forward fallback models, metadata or client credentials.
          const { prompt, size } = parsed;
          if (typeof prompt !== 'string' || !prompt.trim() || (token && prompt.includes(token)) ||
              (size !== undefined && (typeof size !== 'string' || !/^\d{2,4}x\d{2,4}$/.test(size)))) {
            return no('bad-image-request', 400);
          }
          pinned = want;
          // The class picture model knows a shape (3:2), not a size in pixels.
          const [width, height] = typeof size === 'string' ? size.split('x').map(Number) as [number, number] : [0, 0];
          const common = (a: number, b: number): number => b ? common(b, a % b) : a, part = common(width, height);
          const image = { prompt, ...(part ? { aspect_ratio: `${width / part}:${height / part}` } : {}), model: want, n: 1, response_format: 'b64_json' };
          body = new TextEncoder().encode(JSON.stringify(image)).buffer as ArrayBuffer;
        } else if (surface.pinModel || surface.maxOutputTokens || surface.models.length) {
          let parsed: Record<string, unknown> | null = null;
          try { const j = JSON.parse(new TextDecoder().decode(buf)) as unknown; parsed = j && typeof j === 'object' && !Array.isArray(j) ? j as Record<string, unknown> : null; } catch { parsed = null; }
          if (surface.pinModel || surface.maxOutputTokens) {
            // CLASS-MODEL-LUNA-TERRA: the call goes out with the grant's class model (the tool's own pick is replaced) and a capped
            // answer length — a body we cannot read is not passed on, since its model could not be held to the class model
            if (!parsed) return no('model-not-allowed');
            // the surface allow-list still holds on the pinned path: the model asked for and the model sent must both be on it
            // (a pinned grant model outside the list is never sent) — r1 core of the duplicate fleet PR #46376
            const allowed = (m: unknown) => !surface.models.length || (typeof m === 'string' && surface.models.includes(m));
            if (surface.pinModel && (!allowed(parsed.model) || !allowed(classModelOf(spec, grant)))) return no('model-not-allowed');
            if (surface.pinModel) pinned = parsed.model = classModelOf(spec, grant);
            const cap = surface.maxOutputTokens;
            if (cap) {
              // Chat Completions names the same limit max_tokens or max_completion_tokens: whichever the tool sent is held, none sent = the cap.
              const body = parsed, chat = path === 'v1/chat/completions';
              const given = chat ? ['max_tokens', 'max_completion_tokens'].filter((f) => body[f] != null) : ['max_output_tokens'];
              for (const f of given.length ? given : ['max_tokens']) { const m = body[f]; if (typeof m !== 'number' || !Number.isFinite(m) || m <= 0 || m > cap) body[f] = cap; }
            }
            body = new TextEncoder().encode(JSON.stringify(parsed)).buffer as ArrayBuffer;
          }
          if (!surface.pinModel && surface.models.length && (typeof parsed?.model !== 'string' || !surface.models.includes(parsed.model))) return no('model-not-allowed');
        }
      }
      const k = direct ? { ok: true as const, key: direct } : await seatKey(grant!, seat!, spec);
      if (responses && !k.ok && ['seat-cap-reached', 'budget-exhausted'].includes(k.code)) creditBlocked.add(seat!.id);
      if (!k.ok) return no(k.code, k.code === 'provider-error' ? 502 : undefined);

      const headers = new Headers();
      if (imagePath) headers.set('content-type', 'application/json');
      else for (const h of PASS_HEADERS) { const v = request.headers.get(h); if (v) headers.set(h, v); }
      if (surface.auth === 'x-api-key') headers.set('x-api-key', k.key); else headers.set('authorization', `Bearer ${k.key}`);
      const target = `${surface.upstream}/${path}${url.search}`;
      let res: Response;
      try { res = await doFetch(target, { method: request.method, headers, ...(body ? { body } : {}), signal: request.signal }); }
      catch (e) {
        audit({ event: 'llm', grant: grant!.id, seat: seat!.id, surface: surfaceId, outcome: 'error', code: 'provider-error', ms: now() - started, detail: maskKey((e as Error)?.message ?? String(e), k.key), ...(pinned ? { model: pinned } : {}) });
        return refuse(surfaceId, 'provider-error', 502);
      }
      if (responses && res.status === 402) creditBlocked.add(seat!.id);
      if (responses && res.ok) creditBlocked.delete(seat!.id);
      // the provider refused the key (switched off by a sync / revoke): forget it — the next call re-checks the seat and mints anew
      if (res.status === 401 || res.status === 403) keys.delete(payer(grant!, seat!));
      const back = new Headers({ 'cache-control': 'no-store' });
      for (const h of PASS_BACK) { const v = res.headers.get(h); if (v) back.set(h, v); }
      if (request.method === 'GET' && /^v1\/models\/?$/.test(path) && surface.modelsShape === 'anthropic' && res.ok) {
        const list = await res.json().catch(() => null) as { data?: Array<{ id?: unknown; name?: unknown; created?: unknown }> } | null;
        const match = surface.modelsMatch ? new RegExp(surface.modelsMatch, 'i') : null;
        const data = (list?.data ?? []).filter((x) => typeof x.id === 'string' && (!match || match.test(x.id)) && (!surface.models.length || surface.models.includes(x.id)))
          .map((x) => ({ type: 'model', id: x.id as string, display_name: typeof x.name === 'string' ? x.name : x.id as string, created_at: typeof x.created === 'number' ? new Date(x.created * 1000).toISOString() : new Date(0).toISOString() }));
        audit({ event: 'llm', grant: grant!.id, seat: seat!.id, surface: surfaceId, outcome: 'ok', status: 200, ms: now() - started });
        return new Response(JSON.stringify({ data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null }), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      }
      if (!res.ok) {
        // an error text is read whole and masked (a provider may echo what it was given) — never streamed raw
        const text = maskKey(await res.text().catch(() => ''), k.key, 4000);
        if (responses && res.status === 403 && /key limit exceeded/i.test(text)) creditBlocked.add(seat!.id);
        audit({ event: 'llm', grant: grant!.id, seat: seat!.id, surface: surfaceId, outcome: 'error', status: res.status, ms: now() - started, detail: res.status === 402 ? 'class-credit' : text.slice(0, 200), ...(pinned ? { model: pinned } : {}) });
        if ((res.status === 402 || res.status === 403) && /key limit exceeded/i.test(text)) return refuse(surfaceId, 'seat-cap-reached');
        if (res.status === 401 && /user not found/i.test(text)) return refuse(surfaceId, 'seat-revoked');
        return new Response(text, { status: res.status, headers: back });
      }
      audit({ event: 'llm', grant: grant!.id, seat: seat!.id, surface: surfaceId, outcome: 'ok', status: res.status, ms: now() - started, ...(pinned ? { model: pinned } : {}) });
      return new Response(res.body, { status: res.status, headers: back });
    },
  };
}

/** The connection a seat's tools are given for relay delivery: the relay surfaces' bases ⊕ the seat token (never a provider key). */
export function relayToolSetup(relayBase: string, spec: LlmKeyProviderSpec): { openai: string | null; anthropic: string | null } {
  const b = relayBase.replace(/\/+$/, '');
  return { openai: spec.surfaces.openai ? `${b}/llm/openai/v1` : null, anthropic: spec.surfaces.anthropic ? `${b}/llm/anthropic` : null };
}
