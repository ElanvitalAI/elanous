// kit/compute-grant — class code v1: one official, limited, same-day provider key per seat (대표 12-08 17:3x «그날만 쓸 수 있는 한도로
// OpenRouter 키 공급 · 오피셜로 키 공급에 문제 없게»). 🔗 내부 문서 `COMPUTE-GRANT` §9
//
// The sharer keeps one management (provisioning) key in `eln secret`. On a redeem — or for a printed sheet — the relay asks the
// provider for a new key with a hard credit limit (the seat's share) and an expiry (the end of the class day). The student gets
// that key once (for Codex desktop · Elanous chat). The ledger keeps only the provider's key id and the key's sha256.
// Two fences: the per-key limit here ⊕ the provider workspace's own budget cap (set by the sharer — §9d).
//
// 세 얼굴: 관측 = `eln grant usage` (per-key usage pulled from the provider) ⊕ audit.jsonl (no key) / 판단 근거 = `reserveKey`
// (budget check ⊕ reservation in one transaction) / 수복과 인계 = revoke → every live key disabled at the provider · expired keys
// swept · a mint whose answer was lost is found by its unique name and disabled (never a key nobody tracks).
import { writeOwnerOnlyFile, type Protect } from './owner-only.js';
import type { LlmKeyProviderSpec } from './policy.js';
import { sha256 } from './policy.js';
import { maskKey } from './providers.js';
import type { GrantRow, GrantStore, KeyRow, RefusalCode, SeatRow } from './store.js';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface ProviderKeyInfo { hash: string; name: string; disabled: boolean; limitUsd: number | null; usageUsd: number; expiresAt: string | null }
export interface LlmKeysClient {
  create(k: { name: string; limitUsd: number; expiresAt: string }): Promise<{ hash: string; key: string }>;
  list(): Promise<ProviderKeyInfo[]>;
  get(hash: string): Promise<ProviderKeyInfo | null>;
  disable(hash: string): Promise<void>;
  enable(hash: string): Promise<void>;
}

/** definitive = the provider answered «no» (nothing was made) · otherwise the call may have taken effect. */
export class LlmKeyError extends Error { constructor(message: string, readonly definitive: boolean) { super(message); } }

const info = (d: Record<string, unknown>): ProviderKeyInfo => ({
  hash: String(d.hash ?? ''), name: String(d.name ?? ''), disabled: d.disabled === true,
  limitUsd: typeof d.limit === 'number' ? d.limit : null, usageUsd: typeof d.usage === 'number' ? d.usage : 0,
  expiresAt: typeof d.expires_at === 'string' ? d.expires_at : null,
});

/** OpenRouter provisioning API (`/api/v1/keys`). The management key is used for these calls only and never leaves an error unmasked. */
/** the explicit escape for keys in the management key's Default workspace (GRANT-CLASS-WORKSPACE-REQUIRED) */
export const DEFAULT_WORKSPACE = 'default';

export function openRouterKeysClient(managementKey: string, opts: { apiBase: string; fetch?: Fetch; callTimeoutMs?: number; workspace?: string | null }): LlmKeysClient {
  const doFetch: Fetch = opts.fetch ?? ((u, i) => fetch(u, i));
  const base = `${opts.apiBase}/keys`;
  const call = async (method: string, path: string, body?: unknown): Promise<Record<string, any>> => {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${managementKey}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(opts.callTimeoutMs ?? 20_000) });
    } catch (e) { throw new LlmKeyError(maskKey(`provider unreachable: ${(e as Error)?.message ?? e}`, managementKey), false); }
    const text = await res.text().catch(() => '');
    let parsed: Record<string, any> | null = null;
    try { parsed = JSON.parse(text) as Record<string, any>; } catch { parsed = null; }
    if (!res.ok || !parsed) {
      const msg = String(parsed?.error?.message ?? text).slice(0, 200);
      // 4xx with a parsed answer = the provider said no · 5xx / garbled = it may have acted
      throw new LlmKeyError(maskKey(`provider ${res.status}: ${msg}`, managementKey), res.status >= 400 && res.status < 500 && !!parsed);
    }
    return parsed;
  };
  // the workspace a key is made in (its budget cap is fence 2) — slug or id · an account-wide management key makes keys in the
  // default workspace unless told (live 12-08: `workspace_id` on create puts it in the class workspace)
  let workspaceId: string | null = null;
  const resolveWorkspace = async (): Promise<string | null> => {
    // `default` = the deliberate Default workspace (`eln grant class --workspace default`) — no workspace_id, as before
    if (!opts.workspace || opts.workspace === DEFAULT_WORKSPACE) return null;
    if (workspaceId) return workspaceId;
    let r: Record<string, any>;
    try {
      const res = await doFetch(`${opts.apiBase}/workspaces`, { method: 'GET', headers: { authorization: `Bearer ${managementKey}` }, signal: AbortSignal.timeout(opts.callTimeoutMs ?? 20_000) });
      r = await res.json() as Record<string, any>;
    } catch (e) { throw new LlmKeyError(maskKey(`workspace lookup failed: ${(e as Error)?.message ?? e}`, managementKey), true); }
    const w = (Array.isArray(r?.data) ? r.data as Array<Record<string, unknown>> : []).find((x) => x.slug === opts.workspace || x.id === opts.workspace);
    if (!w) throw new LlmKeyError(`workspace ${opts.workspace} not found for this management key`, true);
    workspaceId = String(w.id);
    return workspaceId;
  };
  return {
    async create(k) {
      const ws = await resolveWorkspace();
      const r = await call('POST', '', { name: k.name, limit: Math.floor(k.limitUsd * 1e4) / 1e4, expires_at: k.expiresAt, include_byok_in_limit: true, ...(ws ? { workspace_id: ws } : {}) });
      const key = typeof r.key === 'string' ? r.key : typeof r.data?.key === 'string' ? r.data.key : '';
      const hash = String(r.data?.hash ?? '');
      if (!key || !hash) throw new LlmKeyError('provider answered without a key', false);
      return { hash, key };
    },
    async list() {
      const all: ProviderKeyInfo[] = [];
      for (let offset = 0; offset < 10_000; offset += 100) {
        const r = await call('GET', `?include_disabled=true&offset=${offset}`);
        const page = Array.isArray(r.data) ? (r.data as Array<Record<string, unknown>>).map(info) : [];
        all.push(...page);
        if (page.length < 100) break;
      }
      return all;
    },
    async get(hash) {
      try { const r = await call('GET', `/${encodeURIComponent(hash)}`); return r.data ? info(r.data) : null; }
      catch (e) { if (e instanceof LlmKeyError && e.definitive) return null; throw e; }
    },
    async disable(hash) { await call('PATCH', `/${encodeURIComponent(hash)}`, { disabled: true }); },
    async enable(hash) { await call('PATCH', `/${encodeURIComponent(hash)}`, { disabled: false }); },
  };
}

export interface IssuedKey { key: string; keyId: string; name: string; limitMicros: number; expiresAt: string; waitingUntil?: string | null }
export type IssueResult = { ok: true; issued: IssuedKey } | { ok: false; refusal: RefusalCode | 'provider-error'; detail?: string };

/** What a seat holder's tools need besides the key (Codex desktop provider block · Elanous chat). No secret here.
 *  The model is the grant's class model when the instructor picked one (CLASS-MODEL-LUNA-TERRA), else the policy default. */
export function llmSetup(spec: LlmKeyProviderSpec, grant?: Pick<GrantRow, 'model'> | null) {
  return { provider: spec.id, apiBase: spec.apiBase, providerId: spec.codex.providerId, profile: spec.codex.profile, envKey: spec.codex.envKey, model: classModelOf(spec, grant), wireApi: spec.codex.wireApi };
}

/** The grant's class model if it is still one of the policy's choices, else the policy default (a choice removed later never sticks). */
export function classModelOf(spec: LlmKeyProviderSpec, grant?: Pick<GrantRow, 'model'> | null): string {
  const m = grant?.model;
  return m && Object.values(spec.codex.choices).includes(m) ? m : spec.codex.model;
}

/** How long a mint in flight blocks its seat from a new mint (one mint per seat at a time). A mint whose answer was lost stays
 *  reserved and tracked past this — it only stops blocking the seat. */

/** A reservation still minting (no provider id yet): look for it by name. Found → adopted and switched off (a lost answer
 *  means nobody holds the key) · not found → still pending (its limit stays counted) until its expiry has passed. */
async function resolvePending(store: GrantStore, client: LlmKeysClient, row: KeyRow, now: number, listed?: ProviderKeyInfo[]): Promise<'adopted' | 'dropped' | 'pending'> {
  let keys: ProviderKeyInfo[];
  try { keys = listed ?? await client.list(); } catch { return 'pending'; }
  const tracked = new Set(store.keys(row.grant_id).map((x) => x.provider_hash).filter(Boolean));
  const k = keys.find((x) => x.name === row.name && !tracked.has(x.hash));
  if (!k) {
    // never given up while the key could still work: only once its expiry has passed is an unseen mint harmless (Terra r3)
    if (now >= Date.parse(row.expires_at)) { store.dropKeyReservation(row.id); return 'dropped'; }
    return 'pending';
  }
  store.keyMinted(row.id, k.hash, '');
  if (k.disabled) { store.keyDisabled(row.id, Math.round(k.usageUsd * 1e6)); return 'adopted'; }
  try { await client.disable(k.hash); store.keyDisabled(row.id, Math.round(k.usageUsd * 1e6)); } catch { /* adopted · stays live in the ledger until the next sync switches it off */ }
  return 'adopted';
}

/** Disable one tracked key at the provider and record what it used. false = not done (the provider could not be told, or the
 *  key is still being minted) — it stays live in the ledger and counted in full. */
export async function disableKey(store: GrantStore, client: LlmKeysClient, row: KeyRow, now = Date.now()): Promise<boolean> {
  if (row.disabled_at) return true;
  if (!row.provider_hash) {
    const r = await resolvePending(store, client, row, now);
    if (r === 'dropped') return true;
    const after = store.key(row.id);
    return !!after?.disabled_at || (r === 'adopted' && !!after && (await disableKey(store, client, after, now)));
  }
  try { await client.disable(row.provider_hash); } catch { return false; }
  let usage: number | null = null;
  try { const i = await client.get(row.provider_hash); usage = i ? Math.round(i.usageUsd * 1e6) : null; } catch { usage = null; }
  store.keyDisabled(row.id, usage);
  return true;
}

/** Mint one key for a seat: reserve (budget · one mint per seat at a time) → create at the provider → record id ⊕ sha256 →
 *  check again that the grant and seat are still open (a withdraw that landed during the mint wins). A seat that already holds
 *  keys (a retried redeem) has them switched off first — one seat never holds two live keys. */
export async function issueSeatKey(store: GrantStore, client: LlmKeysClient, spec: LlmKeyProviderSpec, grant: GrantRow, seat: SeatRow, opts: { namePrefix?: string; early?: boolean; now?: () => number } = {}): Promise<IssueResult> {
  const now = opts.now ?? Date.now;
  // CLASS-CODE-MANY-PCS: PCs share a key only while the relay holds it. A key a person already has in hand is never switched off for another PC.
  const mine = (live = false) => spec.delivery === 'relay' ? store.seatKeys(grant.id, seat.id, live) : store.keys(grant.id, { seatId: seat.id, live });
  for (const old of mine(true)) {
    if (await disableKey(store, client, old, now())) continue;
    // a lost mint still unseen is tracked (counted · adopted and switched off when it appears) — it does not hold the seat
    if (!old.provider_hash && now() - Date.parse(old.created_at) >= spec.pendingMintGraceMs) continue;
    return { ok: false, refusal: old.provider_hash ? 'provider-error' : 'busy', detail: 'the earlier key for this seat is not switched off yet — try again in a minute' };
  }
  // a re-issued key carries what is left of the seat's share, not a fresh one (Terra #44400 — re-redeem must not refill the seat).
  // A switched-off key whose final usage could not be read counts as fully spent (the budget is never over-promised).
  // every earlier key of the seat counts: switched off = its final use (unknown → its whole limit) · a mint still unseen (past
  // its grace it no longer blocks the seat) = its whole limit, since it may still work (train review ③)
  const spent = mine().reduce((sum, k) => sum + (k.disabled_at ? (k.final_usage_micros ?? k.limit_micros) : k.limit_micros), 0);
  const limitMicros = Math.min(grant.per_seat_micros, spec.maxPerSeatMicros) - spent;
  if (limitMicros <= 0) return { ok: false, refusal: 'seat-cap-reached', detail: 'this seat has used its whole share' };
  const r = store.reserveKey(grant.id, seat.id, limitMicros, grant.expires_at, opts.namePrefix ?? grant.key_prefix ?? spec.keyNamePrefix, spec.maxKeysPerGrant, { early: opts.early, pendingGraceMs: spec.pendingMintGraceMs });
  if (!r.ok) return { ok: false, refusal: r.refusal };
  let made: { hash: string; key: string };
  try {
    made = await client.create({ name: r.name, limitUsd: limitMicros / 1e6, expiresAt: grant.expires_at });
  } catch (e) {
    const detail = (e as Error).message;
    if (e instanceof LlmKeyError && e.definitive) { store.dropKeyReservation(r.id); return { ok: false, refusal: 'provider-error', detail }; }
    // The answer was lost — the key may exist (or appear a little later). Nobody holds it: adopt it by name and switch it off.
    // Not seen yet → the reservation stays (its whole limit counted) until a later look adopts it or the grace ends.
    await resolvePending(store, client, store.key(r.id)!, now());
    return { ok: false, refusal: 'provider-error', detail };
  }
  // a sync that ran while the provider was minting may have taken this key for a lost mint (adopted by name, switched off):
  // then it is not handed out — only a key that can work is ever a success (Terra #44400 r2)
  const mid = store.key(r.id);
  // (any provider id already on the row means a sync adopted it — even before its disable lands · r3: no window)
  if (!mid || mid.disabled_at || mid.provider_hash) {
    if (mid && !mid.disabled_at) await disableKey(store, client, mid, now());
    return { ok: false, refusal: 'provider-error', detail: 'the key was switched off while it was being made — try again' };
  }
  store.keyMinted(r.id, made.hash, sha256(made.key));
  // a withdraw (grant · seat) that landed while the provider was minting: the new key never goes out
  const g = store.grant(grant.id);
  const st = store.seats(grant.id).find((x) => x.id === seat.id);
  if (!g || g.status !== 'active' || !st || st.revoked_at) {
    await disableKey(store, client, store.key(r.id)!, now());
    return { ok: false, refusal: g?.status === 'paused' ? 'grant-paused' : st?.revoked_at ? 'seat-revoked' : 'grant-revoked' };
  }
  if (r.waitingUntil) {
    // made before the class opens: off at the provider until `valid_from` (the sync turns it on) — the provider makes keys
    // live, so there is a create→disable window of one call; if the disable fails the key is withdrawn for good
    try { await client.disable(made.hash); } catch {
      await disableKey(store, client, store.key(r.id)!, now());
      return { ok: false, refusal: 'provider-error', detail: 'could not hold the key until the class opens — it was withdrawn' };
    }
  }
  return { ok: true, issued: { key: made.key, keyId: r.id, name: r.name, limitMicros, expiresAt: grant.expires_at, waitingUntil: r.waitingUntil } };
}

/** Pull usage for every live key of a grant (one list call) · keys past their expiry or of a revoked grant/seat are disabled ·
 *  sheet keys whose class has opened are switched on · mints whose answer was lost are adopted (and switched off). */
export async function syncGrantKeys(store: GrantStore, client: LlmKeysClient, grantId: string, now = Date.now()): Promise<{ live: number; disabled: number; unresolved: number }> {
  const grant = store.grant(grantId);
  if (!grant) return { live: 0, disabled: 0, unresolved: 0 };
  const rows = store.keys(grantId, { live: true });
  if (rows.length === 0) return { live: 0, disabled: 0, unresolved: 0 };
  const listed = await client.list();
  const byHash = new Map(listed.map((k) => [k.hash, k]));
  const seats = new Map(store.seats(grantId).map((s) => [s.id, s]));
  let disabled = 0; let unresolved = 0; let live = 0;
  for (const row of rows) {
    if (!row.provider_hash) {
      const r = await resolvePending(store, client, row, now, listed);
      if (r === 'pending') unresolved++;
      else if (store.key(row.id)?.disabled_at) disabled++;
      else if (r === 'adopted') unresolved++;
      continue;
    }
    const k = byHash.get(row.provider_hash);
    if (k) store.keyUsage(row.id, Math.round(k.usageUsd * 1e6));
    const waiting = !!row.waiting_until;
    // a lost mint adopted earlier (no key hash: nobody was ever handed it) whose switch-off did not land: try again every round
    const adoptedLost = row.key_sha256 === '';
    const stop = adoptedLost || grant.status === 'revoked' || !!seats.get(row.seat_id)?.revoked_at || Date.parse(row.expires_at) <= now || (!waiting && k?.disabled === true);
    if (!stop) {
      // a sheet key made before the class: turn it on once `valid_from` has come
      if (waiting && Date.parse(row.waiting_until!) <= now) { try { await client.enable(row.provider_hash); store.keyOpened(row.id); } catch { /* next round */ } }
      live++; continue;
    }
    if (k?.disabled) { store.keyDisabled(row.id, Math.round(k.usageUsd * 1e6)); disabled++; continue; }
    if (await disableKey(store, client, store.key(row.id)!, now)) disabled++; else unresolved++;
  }
  return { live, disabled, unresolved };
}

/** Withdraw now: every live key of the grant (or one seat) disabled at the provider. Returns keys that could not be disabled. */
export async function withdrawKeys(store: GrantStore, client: LlmKeysClient, grantId: string, seatId?: string): Promise<{ disabled: number; failed: number }> {
  let disabled = 0; let failed = 0;
  for (const row of store.keys(grantId, { seatId, live: true })) { if (await disableKey(store, client, row)) disabled++; else failed++; }
  return { disabled, failed };
}

/** Mint `count` keys on sheet seats (no app · no code) → CSV rows and a printable HTML page with one QR per key. Stops at the
 *  first refusal (budget · day over). The caller writes the files 0600 and never prints a key. */
export async function mintSheet(store: GrantStore, client: LlmKeysClient, spec: LlmKeyProviderSpec, grant: GrantRow, count: number, seatPrefix: string, qrPngOf: (text: string) => Buffer) {
  const setup = llmSetup(spec, grant);
  const csv = ['seat,key_name,key,limit_usd,valid_from,expires_at,codex_base_url,codex_env_key,codex_model'];
  const cards: string[] = [];
  let stopped: string | null = null;
  const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  for (let i = 1; i <= count; i++) {
    const seat = store.sheetSeat(grant.id, `${seatPrefix}-${String(i).padStart(3, '0')}`);
    const r = await issueSeatKey(store, client, spec, grant, seat, { early: true });
    if (!r.ok) { store.dropFreshSeat(seat.id); stopped = `${r.refusal}${r.detail ? ` (${r.detail})` : ''}`; break; }
    const k = r.issued;
    csv.push([seat.name, k.name, k.key, (k.limitMicros / 1e6).toFixed(4), k.waitingUntil ?? '', k.expiresAt, setup.apiBase, setup.envKey, setup.model].join(','));
    cards.push(`<section><h2>${esc(seat.name)} · ${esc(k.name)}</h2><img alt="key QR" src="data:image/png;base64,${qrPngOf(k.key).toString('base64')}">`
      + `<p class="key">${esc(k.key)}</p><p>limit $${(k.limitMicros / 1e6).toFixed(2)} · ${k.waitingUntil ? `opens ${esc(k.waitingUntil)} · ` : ''}ends ${esc(k.expiresAt)}</p>`
      + `<p>Codex: provider base_url ${esc(setup.apiBase)} · env ${esc(setup.envKey)} · model ${esc(setup.model)}</p></section>`);
  }
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(grant.label)} — key sheet</title><style>body{font-family:system-ui}section{page-break-inside:avoid;border:1px solid #ccc;border-radius:8px;padding:10px;margin:10px 0}img{width:140px;height:140px;image-rendering:pixelated}.key{font-family:monospace;font-size:13px;word-break:break-all}</style></head><body><h1>${esc(grant.label)}</h1>${cards.join('')}</body></html>`;
  return { made: cards.length, csv: `${csv.join('\n')}\n`, html, stopped };
}

/** A file that holds keys (a printed sheet): written to a fresh 0600 file and moved over the target — never into a file other
 *  users may already be able to read. */
export function writeSecretFile(path: string, text: string, protect?: Protect): void {
  // owner-only on every OS before the text is in it (Windows: NTFS ACL — chmod alone leaves it readable · Terra #44400 ⓐ)
  writeOwnerOnlyFile(path, text, protect);
}
