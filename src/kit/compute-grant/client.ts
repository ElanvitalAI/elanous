// kit/compute-grant — the seat holder's side (desktop Settings › Connections & codes · Booth Studio · `eln grant redeem|me|run`).
// Keeps only the seat token (0600 file), never a provider key. GPU source order for a job: own key → a seat → local CPU.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import grantPolicy from '../../../graphs/policies/compute-grant.yaml';
import tour from '../../../graphs/policies/booth-studio-tour-video.yaml';
import { join, parse } from 'node:path';
import type { MissingBenefit } from './class-bundle.js';
import { configureMeshySeat, clearEndedClassEnv, type CodexSetupDeps } from './codex-setup.js';
import { parseGrantPolicy, parseShareInput } from './policy.js';
import { redeemTimeoutMs } from './redeem-timeout.js';
import { surfaceImagePath } from './surface-image-path.js';

import { readPending, readSeats, updateState, type SeatEntry, type SeatState } from './seat-state.js';
export { seatsFile, readSeats, deviceSeatsFile, deviceInstallIdFile, deviceInstallId, adoptSeatsInto } from './seat-state.js';
export type { SeatEntry, CodeBenefit } from './seat-state.js';
import type { CodeBenefit } from './seat-state.js';
export const CLIENT_CODE_REFUSAL_CODES = Object.freeze([
  'unreachable', 'invalid-code', 'no-relay', 'not-credit', 'seat-file',
  'unsupported-benefit', 'missing-payload', 'setup-failed', 'unknown-code', 'not-an-app',
] as const);
export type ClientRefusalCode = (typeof CLIENT_CODE_REFUSAL_CODES)[number];
const clientRefusal = (code: ClientRefusalCode, message: string) => ({ ok: false as const, code, message });
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

// Desktop main supplies the default transport for nested seat clients (Studio, tours).
let relayTransport: Fetch | undefined;
export function setGrantRelayTransport(send: Fetch) { relayTransport = send; }

const base = (relay: string) => relay.replace(/\/+$/, '');
/** A code's own calls wait this long for the whole answer (compute-grant.yaml redeem.timeout_ms) · paid runs are never cut here. */
const CODE_TIMEOUT_MS = redeemTimeoutMs(grantPolicy);
/** One request · a relay that cannot be reached answers as status 0 with a one-line message (callers never throw). An answer that
 *  never came whole — cut in the middle, or later than `timeoutMs` — is «no answer» too, whatever its status line said: a redeem
 *  must then keep its retry key (CLASS-REDEEM-ANSWER-LOST: a cut 200 used to read as a definite «no» and lost the seat). */
async function call(fetchImpl: Fetch, url: string, init: RequestInit, timeoutMs?: number): Promise<{ status: number; body: any }> {
  const stop = timeoutMs ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ask = async () => {
    const send = fetchImpl === fetch && relayTransport ? relayTransport : fetchImpl;
    const res = await send(url, { ...init, ...(stop ? { signal: stop.signal } : {}), headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } });
    const raw = await res.text();
    try { return { status: res.status, body: JSON.parse(raw) }; } catch (e) {
      if (raw) throw e; // half an answer, or somebody else's page
      return { status: res.status, body: {} };
    }
  };
  try {
    if (!stop) return await ask();
    // the race also covers a transport that does not listen to the signal
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => { no(new Error('timeout')); stop.abort(); }, timeoutMs); });
    return await Promise.race([ask(), late]);
  } catch {
    const error: { code: ClientRefusalCode; message: string } = { code: 'unreachable', message: 'Could not reach the person who shared this credit.' };
    return { status: 0, body: { error } };
  } finally { clearTimeout(timer); }
}

/** The last offer shown per relay ⊕ code — a redeem writes it next to its retry key. */
const shown = new Map<string, NonNullable<SeatState['pending'][number]['offer']>>();
const shownKey = (relay: string, code: string) => `${base(relay)} ${code}`;

/** The «Accept» screen's content: what this code would give. No seat is taken. */
export async function previewCode(input: string, opts: { relay?: string | null; fetch?: Fetch;
  /** CLASS-CODE-EDGES-1212 — this device's seat file: a full code is not «taken» for a device that already holds one of its seats */
  seatsPath?: string; timeoutMs?: number } = {}) {
  const parsed = parseShareInput(input);
  if (!parsed) return clientRefusal('invalid-code', 'Invalid code.');
  const relay = parsed.relay ?? opts.relay;
  if (!relay) return clientRefusal('no-relay', 'Open the shared link, or add the relay address.');
  const r = await call(opts.fetch ?? fetch, `${base(relay)}/v1/grant/preview`, { method: 'POST', body: JSON.stringify({ code: parsed.code }) }, opts.timeoutMs ?? CODE_TIMEOUT_MS);
  // CLASS-CODE-EDGES-1212: every seat taken, but one of them is this device's (the same code typed again after a restart) → the
  // offer is this device's own seat; the redeem that follows asks with the kept retry key and the relay hands that seat back
  const held = r.status !== 200 && r.body?.error?.code === 'seats-full' && opts.seatsPath ? heldSeat(opts.seatsPath, parsed.code, relay) : undefined;
  if (held) return { ok: true as const, code: parsed.code, relay: base(held.relay), offer: { from: held.from, jobs: held.jobs, perSeat: held.llm?.limit ?? '', left: '', until: held.until }, offers: undefined, held: true as const };
  // the seat was given but its answer never came whole, then the app was restarted: the seat that fills the code is this device's own
  const lost = r.status !== 200 && r.body?.error?.code === 'seats-full' && opts.seatsPath ? pendingOffer(opts.seatsPath, parsed.code, relay) : undefined;
  if (lost) return { ok: true as const, code: parsed.code, relay: base(relay), offer: lost, offers: undefined, held: true as const };
  if (r.status !== 200) return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? 'Could not reach the credit.') };
  // kind: app (DESKTOP-APPS-FIND-RUN PR2) — an app code is not credit: say where it goes instead of reading an offer it has not.
  if (r.body?.kind === 'app') return clientRefusal('not-credit', 'This code is for an app — add it in Apps.');
  if (r.body?.offer) shown.set(shownKey(relay, parsed.code), r.body.offer);
  return { ok: true as const, code: parsed.code, relay: base(relay),
    offer: r.body.offer as { from: string; jobs: string[]; perSeat: string; left: string; until: string },
    offers: r.body.offers as { provider: string; jobs: string[]; perSeat: string }[] | undefined, held: false as const };
}

/** Accept: take one seat for this install and keep its token locally. A retry key is written down before asking, so an answer
 *  lost on the way (or a local write that failed) is recovered by asking again with the same code — the same seat comes back. */
export async function redeemCode(input: string, opts: { install: string; name: string; seatsPath: string; relay?: string | null; fetch?: Fetch; now?: () => Date; timeoutMs?: number;
  meshyCodex?: CodexSetupDeps;
  /** class code v1 — set up Codex desktop / Elanous chat with the key the relay issued (codex-setup.ts · applyClassLlm). The key
   *  is handed to this callback only; it is not written to the seat file. */
  onLlm?: (llm: import('./codex-setup.js').ClassLlmSetup, ctx: { grant: string; benefit: CodeBenefit }) => Promise<{ ok: boolean; detail?: string }>;
  /** benefit kinds this caller can put on the device (the desktop passes its handler registry) — any other kind is refused */
  knownKinds?: readonly string[];
  /** CLASS-CODE-BUNDLE — what this app can put on the device (credits · llm-relay · llm-key); absent = every benefit of the code */
  want?: readonly string[] }) {
  const parsed = parseShareInput(input);
  if (!parsed) return clientRefusal('invalid-code', 'Invalid code.');
  const relay = parsed.relay ?? opts.relay;
  if (!relay) return clientRefusal('no-relay', 'Open the shared link, or add the relay address.');
  const at = (opts.now?.() ?? new Date()).toISOString();
  let key = '';
  const offer = shown.get(shownKey(relay, parsed.code));
  try {
    await updateState(opts.seatsPath, (st) => {
      const prior = st.pending.find((p) => p.code === parsed.code && p.relay === base(relay));
      // a seat this device already holds for the code: ask again with its own key → the relay returns that seat (GRANT-REDEEM-IDEMPOTENT-DEVICE)
      const held = st.seats.find((s) => s.code === parsed.code && s.relay === base(relay) && s.redeemKey);
      key = prior?.key ?? held?.redeemKey ?? `egr_${randomBytes(32).toString('base64url')}`;
      if (prior) return offer && !prior.offer ? { ...st, pending: st.pending.map((p) => p === prior ? { ...p, offer } : p) } : st;
      return { ...st, pending: [...st.pending, { code: parsed.code, relay: base(relay), key, at, ...(offer ? { offer } : {}) }] };
    });
  } catch (e) { return clientRefusal('seat-file', `${(e as Error).message} (${opts.seatsPath})`); }
  const r = await call(opts.fetch ?? fetch, `${base(relay)}/v1/grant/redeem`, { method: 'POST', body: JSON.stringify({ code: parsed.code, install: opts.install, name: opts.name, redeemKey: key, kind: 'credit', ...(opts.want ? { want: opts.want } : {}) }) }, opts.timeoutMs ?? CODE_TIMEOUT_MS);
  const dropPending = (st: SeatState) => ({ ...st, pending: st.pending.filter((p) => !(p.code === parsed.code && p.relay === base(relay))) });
  const missing: MissingBenefit[] = Array.isArray(r.body?.missing) ? r.body.missing : [];
  if (r.status !== 200) {
    // a definite «no» (the relay's own refusal, by name) clears the retry key · no answer (0), a server error, «wait a moment» (429)
    // or an answer that is not the relay's (a proxy page) keeps it for the next try
    if (r.status >= 400 && r.status < 500 && r.status !== 429 && typeof r.body?.error?.code === 'string') await updateState(opts.seatsPath, dropPending).catch(() => {});
    return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: missing.length ? missing.map((item) => `${item.provider}: ${item.message}`).join(' · ') : String(r.body?.error?.message ?? 'Could not redeem.') };
  }
  // a «yes» without a seat in it is not an answer either (an empty body) — keep the retry key
  if (r.body?.kind !== 'app' && !r.body?.badge) return clientRefusal('unreachable', 'Could not reach the person who shared this credit.');
  if (r.body.kind === 'app') {
    await updateState(opts.seatsPath, dropPending).catch(() => {});
    return clientRefusal('not-credit', 'This code is for an app — add it in Apps.');
  }
  const bundled = Array.isArray(r.body.seats);
  const llmBody = r.body?.llm && typeof r.body.llm === 'object' && typeof r.body.llm.key === 'string' ? r.body.llm as import('./codex-setup.js').ClassLlmSetup : null;
  // Use the exact relay the device redeemed against, never a Host header supplied to the server.
  if (llmBody?.provider === 'openrouter' && r.body.llm.codexRelay === true) llmBody.apiBase = base(relay) + '/llm/openai/v1';
  const b = r.body?.benefit;
  const benefit: CodeBenefit = b && typeof b.kind === 'string' && /^[a-z][a-z0-9-]{0,40}$/.test(b.kind)
    ? { kind: b.kind, name: String(b.name ?? r.body.badge.from ?? ''), until: String(b.until ?? r.body.badge.until ?? '') }
    : { kind: llmBody ? 'provider-credential' : 'credits', name: String(r.body.badge.from ?? ''), until: String(llmBody?.expiresAt ?? r.body.badge.until ?? '') };
  const entry: SeatEntry = { relay: base(relay), grant: r.body.grant, seat: r.body.seat, token: r.body.token, from: r.body.badge.from, jobs: r.body.badge.jobs, until: r.body.badge.until, redeemedAt: at, benefit, code: parsed.code, redeemKey: key,
    ...(bundled ? { bundle: true } : {}),
    ...(llmBody ? { llm: { provider: llmBody.provider, envKey: llmBody.envKey, profile: llmBody.profile, providerId: llmBody.providerId, model: llmBody.model, limit: llmBody.limit, expiresAt: llmBody.expiresAt } } : {}) };
  const extra: SeatEntry[] = [];
  if (bundled) {
    for (const member of r.body.seats.slice(1)) {
      if (member?.benefit?.kind !== 'credits' || member.llm || !member.badge ||
          typeof member.grant !== 'string' || typeof member.token !== 'string' || typeof member.seat !== 'string') continue;
      extra.push({ relay: entry.relay, grant: member.grant, seat: member.seat, token: member.token,
        from: member.badge.from, jobs: member.badge.jobs, until: member.badge.until, benefit: member.benefit,
        redeemedAt: at, code: parsed.code, redeemKey: key, bundle: true });
    }
  }
  const entries = [entry, ...extra];
  const grants = new Set(entries.map((seat) => seat.grant));
  const result = (primary: SeatEntry, seats: SeatEntry[], llm?: { applied: boolean; detail?: string }) => ({
    ok: true as const, seat: primary.seat,
    badge: { from: primary.from, left: primary === entry ? String(r.body.badge.left) : '', until: primary.until },
    benefit: primary.benefit!, seats, missing, ...(llm ? { llm } : {}),
  });
  try {
    // a class key that is not set up yet keeps the retry key: redeeming the same code again re-issues it (the old key is disabled)
    await updateState(opts.seatsPath, (st) => { const d = llmBody ? st : dropPending(st); return { ...d, seats: [...d.seats.filter((s) => !grants.has(s.grant)), ...entries] }; });
  } catch (e) {
    // If the seat could not be saved locally (no way to list/remove it from Settings), hand it back on the relay so it is not left counted.
    await Promise.all(entries.map((seat) => call(opts.fetch ?? fetch, `${seat.relay}/v1/grant/release`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` }, body: '{}' }, CODE_TIMEOUT_MS)));
    return clientRefusal('seat-file', `${(e as Error).message} — try redeeming the same code again on this device (${opts.seatsPath})`);
  }
  // a key payload is written only for a benefit the server named as a provider credential — any other kind with a payload is
  // refused before anything is written, and the seat goes back (every caller: desktop · `eln grant redeem` · Terra #44400 r2)
  const known = opts.knownKinds ?? ['provider-credential', 'credits'];
  const refuse = async (code: ClientRefusalCode, message: string) => {
    const back = await releaseSeat(entry, opts.seatsPath, opts.fetch ?? fetch).catch(() => ({ ok: false as const }));
    if (extra.length) {
      missing.push({ provider: String(r.body.badge.provider ?? benefit.name), code, message: back.ok ? message : `${message} (could not hand back this seat yet)` });
      return result(extra[0]!, extra);
    }
    return clientRefusal(code, back.ok ? message : `${message} (the code could not be handed back yet — it stays on this device; run the same command again later)`);
  };
  if (!known.includes(benefit.kind) || (llmBody && benefit.kind !== 'provider-credential')) {
    return refuse('unsupported-benefit', `This code gives «${benefit.kind}», which this version of Elanous cannot set up — update Elanous and try again.`);
  }
  // a provider credential without its settings is not «applied» (Terra #44400 r3 — every caller, the CLI too)
  if (benefit.kind === 'provider-credential' && !llmBody) return refuse('missing-payload', 'The code came without its settings — nothing was set up; try again or ask whoever shared it.');
  let llm: { applied: boolean; detail?: string } | undefined;
  if (llmBody) {
    if (!opts.onLlm) llm = { applied: false, detail: 'no setup step on this device' };
    else { try { const a = await opts.onLlm(llmBody, { grant: entry.grant, benefit }); llm = { applied: a.ok, ...(a.detail ? { detail: a.detail } : {}) }; } catch (e) { llm = { applied: false, detail: String((e as Error)?.message ?? e).replaceAll(llmBody.key, '[key]') }; } }
    // not set up on this device → not «accepted»: the seat goes back (its key is switched off) and nothing is kept half-done.
    // The retry key stays: redeeming the same code again on this device takes the same seat back (its spend carried — no
    // refill) — train review ② · every caller, the CLI included.
    if (llm.applied) await updateState(opts.seatsPath, dropPending).catch(() => {});
    if (!llm.applied) return refuse('setup-failed', `Could not set it up on this device: ${llm.detail ?? 'not set up'} — fix that and redeem the code again.`);
  }
  if (opts.meshyCodex) {
    const jobs = parseGrantPolicy(grantPolicy).jobs;
    const mesh = entries.find(s => s.jobs.some(id => jobs[id]?.provider === 'meshy'));
    if (mesh) {
      try { configureMeshySeat(opts.meshyCodex, mesh); }
      catch { return clientRefusal('setup-failed', 'Seat saved. Check Codex config.toml and .env, then retry setup.'); }
    }
  }
  return result(entry, entries, llm);
}

/** DESKTOP-WIN-CODE-BRAIN-WSL — keep a seat redeemed by another side of this PC (the Windows desktop hands its seat to the eln
 *  inside WSL): the same entry, so `eln ai` there shows the code ✓ and a release from either side gives back the one seat. */
export async function adoptSeat(entry: SeatEntry, seatsPath: string): Promise<void> {
  await updateState(seatsPath, (st) => ({ ...st, seats: [...st.seats.filter((s) => s.grant !== entry.grant), entry] }));
}

function observeSeatEnd(seat: SeatEntry, codex?: CodexSetupDeps, response?: { body: any }) {
  if (!seat.llm) return;
  const code = response?.body?.error?.code;
  if (response && code !== 'unknown-seat' && code !== 'seat-revoked' && code !== 'grant-revoked' && code !== 'grant-expired') return;
  try { clearEndedClassEnv(seat.grant, codex); }
  catch { console.warn('[compute-grant] Codex .env cleanup failed; retry: eln grant me'); }
}

export async function seatBadgeObservation(seat: SeatEntry, fetchImpl: Fetch = fetch, now: () => Date = () => new Date()) {
  const r = await call(fetchImpl, `${seat.relay}/v1/grant/me`, { method: 'GET', headers: { authorization: `Bearer ${seat.token}` } }, CODE_TIMEOUT_MS);
  if (r.status !== 200) {
    return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? '') };
  }
  // CLASS-CODE-EDGES-1212: the relay names the grant's status and this seat's own withdrawal — a withdrawn or ended credit is
  // never shown as money left (the student's key is already off at the provider)
  const b = r.body.badge as { from: string; jobs: string[]; left: string; leftMicros?: number; creditBlocked?: boolean; until: string; status?: string; revoked?: boolean; ended?: 'withdrawn' | 'expired' };
  const ended = b.status === 'revoked' || b.revoked ? 'withdrawn' as const : b.status === 'expired' || b.until && Date.parse(b.until) <= now().getTime() ? 'expired' as const : null;
  return { ok: true as const, badge: ended ? { ...b, left: '$0.00', leftMicros: 0, ended } : b };
}

export async function seatBadge(seat: SeatEntry, fetchImpl: Fetch = fetch, now: () => Date = () => new Date(), codex?: CodexSetupDeps) {
  const b = await seatBadgeObservation(seat, fetchImpl, now);
  if (!b.ok) observeSeatEnd(seat, codex, Date.parse(seat.until) <= now().getTime() ? undefined : { body: { error: { code: b.code } } });
  else if (b.badge.ended) observeSeatEnd(seat, codex);
  return b;
}

/** The seat this device already holds for a code (CLASS-CODE-EDGES-1212 · preview of a full code). */
function pendingOffer(seatsPath: string, code: string, relay: string) {
  try {
    const p = readPending(seatsPath).find((x) => x.code === code && base(x.relay) === base(relay));
    // a try kept without its offer (an earlier version wrote it, or nobody previewed) is named by its code's last four, never the code — the redeem answers the rest
    return p && (p.offer ?? { from: `•••• ${code.slice(-4)}`, jobs: [], perSeat: '', left: '', until: '' });
  } catch { return undefined; }
}
export function heldSeat(seatsPath: string, code: string, relay?: string): SeatEntry | undefined {
  // the same code on another relay is another credit — only a seat of this relay is this device's (review r1)
  try { return readSeats(seatsPath).find((s) => s.code === code && !!s.redeemKey && (relay === undefined || base(s.relay) === base(relay))); } catch { return undefined; }
}

/** «until» for people: the local wall clock with its zone (a UTC date slice shows the day before for a class ending early morning KST). */
export function untilLocal(iso: string, timeZone?: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso.slice(0, 10);
  const f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} ${p.timeZoneName}`;
}

/** The desktop's own transport when it set one: a plain fetch in its main process gives up on an answer after 300 s. */
export const seatFetch: Fetch = (url, init) => (relayTransport ?? fetch)(url, init);

export async function runOnSeat(seat: SeatEntry, job: string, input: Record<string, unknown> | undefined, fetchImpl: Fetch = fetch, codex?: CodexSetupDeps) {
  return answered(seat, await call(fetchImpl, `${seat.relay}/v1/grant/run`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` }, body: JSON.stringify({ job, input }) }), codex);
}

function answered(seat: SeatEntry, r: { status: number; body: any }, codex?: CodexSetupDeps) {
  if (r.status !== 200) observeSeatEnd(seat, codex, r);
  if (r.status === 200) return { ok: true as const, ...r.body };
  return {
    ok: false as const, status: r.status, code: String(r.body?.error?.code ?? r.status),
    message: String(r.body?.error?.message ?? ''), left: r.body?.left as string | undefined,
    ...(typeof r.body?.request_id === 'string' ? { requestId: r.body.request_id } : {}),
  };
}

export type LinePlace = { ahead: number; seconds: number };
export interface LineOptions { signal?: AbortSignal; onPlace?(place: LinePlace | null): void; sleep?(ms: number): Promise<void> }
type SeatAnswer = ReturnType<typeof answered> & { run?: string };

/** PAVILION-3D-LINE — a run the relay keeps: ask once, then look every few seconds in short requests. Leaving (a closed app, a cut
 *  line) stops only the looking: the place, the work and the result stay with the seat. `input` undefined = pick up what is there.
 *  A relay from before the line answers the first request itself, as it always did. */
export async function runInLine(seat: SeatEntry, job: string, input: Record<string, unknown> | undefined, fetchImpl: Fetch = seatFetch, opts: LineOptions = {}): Promise<SeatAnswer | null> {
  const headers = { authorization: `Bearer ${seat.token}` };
  const url = `${base(seat.relay)}/v1/grant/run`;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => {
    const timer = setTimeout(end, ms); // wait-reason: one pause between two questions to the relay, as long as the caller says (compute-grant.yaml line.*) · ends at once when the person cancels
    function end() { clearTimeout(timer); opts.signal?.removeEventListener('abort', end); done(); }
    opts.signal?.addEventListener('abort', end, { once: true });
  }));
  const ask = () => call(fetchImpl, url, { method: 'POST', headers, body: JSON.stringify({ job, input, later: true }) });
  const look = () => call(fetchImpl, `${url}?job=${encodeURIComponent(job)}`, { method: 'GET', headers }, CODE_TIMEOUT_MS);
  const line = grantPolicy.line;
  let r = await (input ? ask() : look());
  const told = (): SeatAnswer => ({ ...answered(seat, r), ...(typeof r.body?.run === 'string' ? { run: r.body.run as string } : {}) });
  if (input && r.status !== 202 && r.status !== 0) return told();
  for (let missed = 0; ;) {
    opts.signal?.throwIfAborted();
    const state = r.status === 200 || r.status === 202 ? r.body?.state : undefined;
    if (state === 'done') {
      const answer = answered(seat, { status: r.body.status, body: r.body.answer });
      const run = String(r.body.run);
      return { ...(answer.ok || !('requestId' in answer) || !answer.requestId ? answer : await recovered(answer.requestId, answer)), run };
    }
    if (state === 'waiting' || state === 'making') { missed = 0; opts.onPlace?.(state === 'waiting' && typeof r.body.ahead === 'number' ? { ahead: r.body.ahead, seconds: r.body.seconds } : null); }
    else if (!input && (state !== undefined || r.status !== 0)) return null; // nothing waits for this seat
    else if (state === 'again' || state === 'none') { r = await ask(); if (r.status !== 202 && r.status !== 0) return told(); continue; }
    else if (r.status !== 0 || ++missed * line.poll_ms >= line.give_up_ms) return answered(seat, r);
    await sleep(line.poll_ms); // wait-reason: the run is still in the line or being made; ask again at the pace the relay is built for (compute-grant.yaml line.poll_ms)
    opts.signal?.throwIfAborted();
    r = await look();
  }

  // paid, but the relay stopped waiting for the provider: the same model is fetched under its number, free
  async function recovered(requestId: string, otherwise: SeatAnswer): Promise<SeatAnswer> {
    for (let tries = 0; tries < grantPolicy.recover.max_attempts; tries++) {
      opts.signal?.throwIfAborted();
      const got = await call(fetchImpl, `${base(seat.relay)}/v1/grant/recover`, { method: 'POST', headers, body: JSON.stringify({ request_id: requestId }) });
      if (got.status === 200 && got.body?.ok) return answered(seat, got);
      if (got.status !== 202 && got.status !== 0) break;
      await sleep(line.recover_every_ms); // wait-reason: a paid model whose file did not come down yet; try the download again (compute-grant.yaml line.recover_every_ms)
    }
    return otherwise;
  }
}

/** The file is on this device: the relay need not offer that run again. */
export async function runTaken(seat: SeatEntry, run: string, fetchImpl: Fetch = seatFetch): Promise<void> {
  await call(fetchImpl, `${base(seat.relay)}/v1/grant/run/taken`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` }, body: JSON.stringify({ run }) }, CODE_TIMEOUT_MS);
}

/** GRANT-MESHY-IN-CODEX · ATELIER-MCP-SURFACE-MIN — the seat path of the elanous-studio `gen3d` command: one photo → one GLB file
 *  next to it (outDir), through a seat whose credit allows `job` (image-to-3d · image-to-3d-meshy). The seat token is read from the
 *  seats file and sent only to that seat's relay — never returned, never to another origin. Refusals use the command's named codes. */
export type Gen3dRefusal = 'still-making' | 'provider-credit-out' | 'no-credit' | 'seat-ended' | 'engine-unavailable' | 'bad-image';
export type Gen3dSeatResult =
  | { ok: true; glbPath: string; seconds: number; left?: string; job: string }
  | { ok: false; refusal: Gen3dRefusal; message: string; requestId?: string; creditExhausted?: true; minutes?: number };
const GEN3D_REFUSAL: Record<string, Gen3dRefusal> = {
  'provider-credit-out': 'provider-credit-out',
  'seat-cap-reached': 'no-credit', 'budget-exhausted': 'no-credit', 'rate-limited': 'no-credit',
  'unknown-seat': 'seat-ended', 'seat-revoked': 'seat-ended', 'grant-revoked': 'seat-ended', 'grant-expired': 'seat-ended', 'not-yet-open': 'seat-ended',
  'too-large': 'bad-image',
};
const meshyJobs = Object.entries((grantPolicy.jobs ?? {}) as Record<string, { provider?: string }>)
  .filter(([, spec]) => spec?.provider === 'meshy')
  .map(([id]) => id);

async function saveGlb(link: unknown, seat: SeatEntry, outDir: string, name: string, fetchImpl: Fetch):
  Promise<{ ok: true; glbPath: string } | { ok: false; refusal: 'engine-unavailable'; message: string }> {
  if (typeof link !== 'string' || !link) return { ok: false, refusal: 'engine-unavailable', message: 'the run finished without a model link' };
  const got = await downloadModel(link, seat, fetchImpl);
  if (!got.ok) return got;
  if (!got.bytes.length) return { ok: false, refusal: 'engine-unavailable', message: 'the model file was empty' };
  const bytes = got.bytes;
  // never over another file: the name is taken by creating it (wx) — two runs at once (Codex · Atelier) each get their own name
  let glbPath = '';
  try {
    mkdirSync(outDir, { recursive: true });
    for (let i = 0; !glbPath; i++) {
      const candidate = join(outDir, i ? `${name}-${i}.glb` : `${name}.glb`);
      try { writeFileSync(candidate, bytes, { flag: 'wx' }); glbPath = candidate; } catch (e) { if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e; }
    }
  } catch (e) { return { ok: false, refusal: 'engine-unavailable', message: `the model could not be saved in ${outDir} (${String((e as Error)?.message ?? e)})` }; }
  return { ok: true, glbPath };
}

export async function runGen3dOnSeat(opts: { seatsPath: string; imagePath: string; job: string; outDir: string; stage?: string; fetch?: Fetch; now?: () => number; sleep?: LineOptions['sleep']; waitMs?: number; signal?: AbortSignal }): Promise<Gen3dSeatResult> {
  const fetchImpl = opts.fetch ?? fetch;
  const now = (opts.now ?? Date.now)();
  let photo: Buffer;
  try { photo = readFileSync(opts.imagePath); } catch { return { ok: false, refusal: 'bad-image', message: `cannot read ${opts.imagePath}` }; }
  const seat = readSeats(opts.seatsPath).find((s) => s?.jobs?.includes(opts.job) && (!s.until || Date.parse(s.until) > now));
  if (!seat) return { ok: false, refusal: 'no-credit', message: `no class seat on this device allows ${opts.job}` };
  const started = Date.now();
  let r: SeatAnswer;
  let place: LinePlace | null = null;
  // a tool call has its own time limit: it stops looking before that, and the same photo asked again joins the same run
  const enough = AbortSignal.timeout(opts.waitMs ?? grantPolicy.line.tool_wait_ms);
  try { r = (await runInLine(seat, opts.job, { image_b64: photo.toString('base64'), ...(opts.stage ? { model: opts.stage } : {}) }, fetchImpl, { signal: opts.signal ? AbortSignal.any([enough, opts.signal]) : enough, sleep: opts.sleep, onPlace: (p) => { place = p; } }))!; }
  catch (e) {
    if (!enough.aborted || opts.signal?.aborted) throw e; // stopped by the person: no «ask again»
    const at = place as LinePlace | null;
    return { ok: false, refusal: 'still-making', ...(at ? { minutes: Math.max(1, Math.ceil(at.seconds / 60)) } : {}), message: `still being made${at ? ` · ${at.ahead} in front, about ${Math.ceil(at.seconds / 60)} min` : ''} — ask again with the same photo; it keeps its place and is paid once` };
  }
  if (!r.ok) {
    const refusal = GEN3D_REFUSAL[r.code] ?? (/photo|image|jpg|png|webp/i.test(r.message) ? 'bad-image' : 'engine-unavailable');
    return { ok: false, refusal, message: r.message || r.code,
      ...(r.code === 'budget-exhausted' || r.code === 'seat-cap-reached' ? { creditExhausted: true as const } : {}),
      ...(r.requestId ? { requestId: r.requestId } : {}) };
  }
  const out = (r as { output?: Record<string, unknown> }).output ?? {};
  const name = (opts.imagePath.split(/[\\/]/).pop() ?? 'model').replace(/\.[^.]+$/, '') || 'model';
  const saved = await saveGlb(out.modelUrl, seat, opts.outDir, name, fetchImpl);
  // Paid, but the file is not here: the number lets the person ask for the same model again without paying again.
  const lost = (r as { request_id?: unknown }).request_id;
  if (!saved.ok) return { ...saved, ...(typeof lost === 'string' ? { requestId: lost } : {}) };
  if (r.run) await runTaken(seat, r.run, fetchImpl);
  return { ok: true, glbPath: saved.glbPath, seconds: Math.round((Date.now() - started) / 1000), left: (r as { left?: string }).left, job: opts.job };
}

function recover404Refusal(r: { status: number; body: any }): string | undefined {
  if (r.status !== 404) return undefined;
  const code = r.body?.error?.code;
  return typeof code === 'string' && code && code !== 'not-found' ? code : undefined;
}

export async function recoverGen3dOnSeat(opts: { seatsPath: string; requestId: string; outDir: string; fetch?: Fetch }) {
  const fetchImpl = opts.fetch ?? fetch;
  const fail = (refusal: string) => ({ ok: false as const, refusal, requestId: opts.requestId });
  const seats = readSeats(opts.seatsPath).filter((s) => s.jobs.some((j) => meshyJobs.includes(j)));
  let refusal = seats.length ? 'not-found' : 'no-credit';
  for (const seat of seats) {
    const r = await call(fetchImpl, `${base(seat.relay)}/v1/grant/recover`, {
      method: 'POST', headers: { authorization: `Bearer ${seat.token}` }, body: JSON.stringify({ request_id: opts.requestId }),
    });
    if (r.status === 404) {
      const code = recover404Refusal(r);
      if (code) return fail(code);
      continue;
    }
    if (r.status === 202) return fail('pending');
    if (r.status !== 200 || !r.body?.ok) {
      refusal = r.body?.error?.code ?? 'engine-unavailable';
      if (r.status === 401 || r.status === 403 || !r.status) continue;
      return fail(refusal);
    }
    const link = r.body.output?.modelUrl;
    if (typeof link !== 'string' || !link.startsWith(`${base(seat.relay)}/v1/grant/files/`)) return fail('engine-unavailable');
    const saved = await saveGlb(link, seat, opts.outDir, 'model', fetchImpl);
    return saved.ok ? saved : fail(saved.refusal);
  }
  return fail(refusal);
}

/** GRANT-MESHY-IN-CODEX — fetch the model file a paid run made. The seat token goes only to the seat's own relay (a kept file); a
 *  provider link is fetched without it. A request that fails, a non-2xx answer, or a body that breaks while reading are one named
 *  refusal (engine-unavailable) — never a thrown error (review r1 · #46494). */
export async function downloadModel(link: string, seat: Pick<SeatEntry, 'relay' | 'token'>, fetchImpl: Fetch = fetch):
  Promise<{ ok: true; bytes: Buffer } | { ok: false; refusal: 'engine-unavailable'; message: string }> {
  const sameRelay = (() => { try { return new URL(link).origin === new URL(seat.relay).origin; } catch { return false; } })();
  try {
    const res = await fetchImpl(link, sameRelay ? { headers: { authorization: `Bearer ${seat.token}` } } : {});
    if (!res.ok) return { ok: false, refusal: 'engine-unavailable', message: `the model file could not be fetched (${res.status})` };
    return { ok: true, bytes: Buffer.from(await res.arrayBuffer()) };
  } catch (e) {
    return { ok: false, refusal: 'engine-unavailable', message: `the model file could not be fetched (${String((e as Error)?.message ?? e)})` };
  }
}

/** CLASS-IMAGE-RELAY — the elanous-studio `image` command's seat path: one prompt → one picture file in the workspace, through the class
 *  LLM seat's relay (openai surface image path · the relay holds the model and the seat key). The seat token goes only to that relay.
 *  Refusals use the command's named codes; a picture is never written over another file. */
export type ImageRefusal = 'no-credit' | 'seat-ended' | 'not-yet-open' | 'engine-unavailable' | 'bad-prompt';
export type ImageSeatResult = { ok: true; path: string; bytes: number; costUsd?: number; seat?: SeatEntry } | { ok: false; refusal: ImageRefusal; message: string };
const IMAGE_REFUSAL: Record<string, ImageRefusal> = {
  'seat-cap-reached': 'no-credit', 'budget-exhausted': 'no-credit', busy: 'no-credit',
  'unknown-seat': 'seat-ended', 'seat-revoked': 'seat-ended', 'grant-revoked': 'seat-ended', 'grant-expired': 'seat-ended', 'not-yet-open': 'not-yet-open',
};
export async function runImageOnSeat(opts: { codex?: CodexSetupDeps; seatsPath: string; prompt: string; outDir: string; name?: string; size?: string; fetch?: Fetch; now?: () => number }): Promise<ImageSeatResult> {
  const now = (opts.now ?? Date.now)();
  const prompt = String(opts.prompt ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!prompt || prompt.length > 4000) return { ok: false, refusal: 'bad-prompt', message: 'give a prompt of 1–4000 characters' };
  const llmSeats = readSeats(opts.seatsPath).filter((s) => !!s.llm);
  for (const s of llmSeats) if (Date.parse(s.until) <= now) observeSeatEnd(s, opts.codex);
  const seat = llmSeats.find((s) => !s.until || Date.parse(s.until) > now);
  // a model seat that is only past its end → the session ended (review r1 · #46549), not «no credit»
  if (!seat) return llmSeats.length ? { ok: false, refusal: 'seat-ended', message: 'the class session has ended' } : { ok: false, refusal: 'no-credit', message: 'no class seat with a model credit on this device' };
  const imagePath = surfaceImagePath(grantPolicy.llm_keys['openrouter-relay']?.relay_surfaces?.openai?.image?.path);
  if (!imagePath) return { ok: false, refusal: 'engine-unavailable', message: 'Image generation is unavailable.' };
  const r = await call(opts.fetch ?? fetch, `${seat.relay}/llm/openai/${imagePath}`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` },
    body: JSON.stringify({ prompt, ...(opts.size && /^\d{2,4}x\d{2,4}$/.test(opts.size) ? { size: opts.size } : {}) }) });
  if (r.status !== 200) {
    observeSeatEnd(seat, opts.codex, r);
    const code = String(r.body?.error?.code ?? '');
    const refusal = IMAGE_REFUSAL[code] ?? (r.status === 402 ? 'no-credit' : 'engine-unavailable');
    return { ok: false, refusal, message: String(r.body?.error?.message ?? `the picture could not be made (${r.status})`) };
  }
  const b64 = typeof r.body?.data?.[0]?.b64_json === 'string' ? r.body.data[0].b64_json as string : '';
  const bytes = b64 ? Buffer.from(b64, 'base64') : Buffer.alloc(0);
  const ext = bytes[0] === 0x89 && bytes.subarray(1, 4).toString('latin1') === 'PNG' ? 'png' : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'jpg'
    : bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP' ? 'webp' : null;
  if (!ext) return { ok: false, refusal: 'engine-unavailable', message: 'the answer held no picture' };
  const base = (opts.name ?? 'image').replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\.[^.]+$/, '').slice(0, 60) || 'image';
  let path = '';
  try {
    mkdirSync(opts.outDir, { recursive: true });
    for (let i = 0; !path; i++) {
      const candidate = join(opts.outDir, i ? `${base}-${i}.${ext}` : `${base}.${ext}`);
      try { writeFileSync(candidate, bytes, { flag: 'wx' }); path = candidate; } catch (e) { if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e; }
    }
  } catch (e) { return { ok: false, refusal: 'engine-unavailable', message: `the picture could not be saved in ${opts.outDir} (${String((e as Error)?.message ?? e)})` }; }
  // only a number the provider gave is a cost — none or null stays unknown (never reported as free · review r1 · #46549)
  const cost = r.body?.usage?.cost;
  return { ok: true, path, bytes: bytes.length, seat, ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}) };
}

/** The class seat with a model credit that is still open, from any of these seat files (null = no such code on this device). */
export function openLlmSeat(seatsPaths: readonly string[], now = Date.now()): { seat: SeatEntry; seatsPath: string } | null {
  for (const seatsPath of seatsPaths) {
    const seat = readSeats(seatsPath).find((s) => !!s.llm && (!s.until || Date.parse(s.until) > now));
    if (seat) return { seat, seatsPath };
  }
  return null;
}

/** One question → one JSON answer from the class model, paid by the seat's own credit. The relay holds the model, the key and every
 *  limit: this sends the seat token to that relay only, and never says it. The answer is streamed so a long think is not cut. */
export type AskedAnswer = { ok: true; text: string } | { ok: false; reason: 'no-seat' | 'no-credit' | 'busy' | 'failed' };
export async function askOnSeat(opts: { seatsPaths: readonly string[]; prompt: string; schema: Record<string, unknown>; name: string; signal?: AbortSignal; fetch?: Fetch; now?: () => number }): Promise<AskedAnswer> {
  const found = openLlmSeat(opts.seatsPaths, (opts.now ?? Date.now)());
  if (!found) return { ok: false, reason: 'no-seat' };
  const { seat } = found;
  const send = opts.fetch ?? relayTransport ?? fetch;
  try {
    const res = await send(`${seat.relay}/llm/openai/v1/responses`, { method: 'POST', signal: opts.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${seat.token}` },
      body: JSON.stringify({ model: seat.llm!.model, stream: true, store: false, input: [{ role: 'user', content: [{ type: 'input_text', text: opts.prompt }] }],
        text: { format: { type: 'json_schema', name: opts.name, strict: true, schema: opts.schema } } }) });
    const raw = await res.text();
    if (!res.ok) {
      let body: any = {}; try { body = JSON.parse(raw); } catch { /* not ours */ }
      observeSeatEnd(seat, undefined, { body });
      const code = String(body?.error?.code ?? '');
      if (res.status === 429 || res.status === 503) return { ok: false, reason: 'busy' };
      if (res.status === 402 || code === 'seat-cap-reached' || code === 'budget-exhausted') return { ok: false, reason: 'no-credit' };
      return { ok: false, reason: res.status === 401 ? 'no-seat' : 'failed' };
    }
    const events = raw.split('\n').filter((line) => line.startsWith('data: {')).map((line) => JSON.parse(line.slice('data: '.length)) as any);
    const whole = events.find((event) => event.type === 'response.completed');
    const text = events.filter((event) => event.type === 'response.output_text.delta').map((event) => event.delta).join('')
      || (whole?.response?.output ?? []).flatMap((item: any) => item.content ?? []).map((part: any) => part.text ?? '').join('');
    const failed = events.find((event) => event.type === 'response.failed' || event.type === 'error');
    if (failed) return { ok: false, reason: /rate_limit|429|overloaded/u.test(JSON.stringify(failed)) ? 'busy' : 'failed' };
    return whole && text ? { ok: true, text } : { ok: false, reason: 'failed' };
  } catch { return { ok: false, reason: 'failed' }; }
}

export type GpuSource = { kind: 'own-key'; secretRef: string } | { kind: 'grant'; seat: SeatEntry } | { kind: 'local-cpu' };
/** Booth Studio's order: the person's own key → a seat whose credit allows the job and has not expired → the local CPU. */
export function resolveGpuSource(job: string, opts: { ownKeyPresent: boolean; ownSecretRef?: string; seatsPath: string; now?: () => Date }): GpuSource {
  if (opts.ownKeyPresent) return { kind: 'own-key', secretRef: opts.ownSecretRef ?? 'RUNPOD_API_KEY' };
  const now = (opts.now?.() ?? new Date()).getTime();
  const seat = readSeats(opts.seatsPath).find((s) => s.jobs.includes(job) && (!s.until || Date.parse(s.until) > now));
  return seat ? { kind: 'grant', seat } : { kind: 'local-cpu' };
}

/** kind: app — take an app shared by code or link (DESKTOP-APPS-FIND-RUN PR2). The manifest is checked by the caller. */
export async function redeemAppCode(input: string, opts: { install: string; name: string; relay?: string | null; fetch?: Fetch }) {
  let parsed: ReturnType<typeof parseShareInput> = null;
  try { parsed = parseShareInput(input); } catch { parsed = null; } // a broken link (bad %-escape) is «not valid», never a throw
  if (!parsed) return clientRefusal('unknown-code', 'This code is not valid.');
  const relay = parsed.relay ?? opts.relay;
  if (!relay) return clientRefusal('no-relay', 'Open the shared link, or add the relay address.');
  const r = await call(opts.fetch ?? fetch, `${base(relay)}/v1/grant/redeem`, { method: 'POST', body: JSON.stringify({ code: parsed.code, install: opts.install, name: opts.name, kind: 'app' }) });
  if (r.status === 0) return clientRefusal('unreachable', 'The person who shared this is not reachable right now. Try again later.');
  if (r.status !== 200) return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? 'Could not redeem.') };
  if (r.body?.kind !== 'app') return clientRefusal('not-an-app', 'This code is for compute credit — redeem it in Settings › Connections & codes.');
  return { ok: true as const, code: parsed.code, relay: base(relay), from: String(r.body.from ?? ''), app: r.body.app as unknown };
}

/** Give a seat back (a paid account of one's own · leaving the class): the relay stops it and switches its key off, then the seat
 *  leaves this device's seat file. The Codex setup is undone by the caller (codex-setup.ts · undoClassLlm). */
export async function releaseSeat(seat: SeatEntry, seatsPath: string, fetchImpl: Fetch = fetch) {
  const r = await call(fetchImpl, `${seat.relay}/v1/grant/release`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` }, body: '{}' }, CODE_TIMEOUT_MS);
  // 401 = the relay no longer knows this seat (already given back) · anything else but 200 keeps the seat for a retry
  if (r.status !== 200 && r.status !== 401) return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? 'Could not reach the credit.') };
  await updateState(seatsPath, (st) => ({ ...st, seats: st.seats.filter((s) => s.seat !== seat.seat || s.relay !== seat.relay || s.token !== seat.token) }));
  return { ok: true as const };
}

export const videoJob: string = tour.seatJob;
export const videoSpec = grantPolicy.jobs[videoJob] as { durations: number[]; max_image_bytes: number };
export type VideoRefusal = Gen3dRefusal | 'seat-cap-reached';
type VideoResult = { ok: true; mp4Path: string; seconds: number; left?: string; seat: SeatEntry }
  | { ok: false; refusal: VideoRefusal; message: string; requestId?: string };

export function pickVideoSeat(seatsPath: string, now = Date.now()) {
  const matching = readSeats(seatsPath).filter(s => s.jobs.includes(videoJob));
  const seat = matching.find(s => !s.until || Date.parse(s.until) > now);
  if (seat) return { seat };
  return { refusal: matching.length ? 'seat-ended' as const : 'no-credit' as const };
}

// The screen already has a render in memory. Only the MCP caller needs to read a file.
export async function runVideoOnSeat(opts: {
  seatsPath: string; outDir: string; prompt: string; seconds: number; fetch?: Fetch; now?: () => number;
} & ({ imagePath: string } | { image: Blob })): Promise<VideoResult> {
  const fail = (refusal: VideoRefusal): VideoResult => ({ ok: false, refusal, message: refusal });
  const { seat, refusal } = pickVideoSeat(opts.seatsPath, opts.now?.());
  if (!seat) return fail(refusal);
  if (!videoSpec.durations.includes(opts.seconds) || !opts.prompt.trim()) return fail('engine-unavailable');
  let photo: Buffer;
  try {
    const size = 'imagePath' in opts ? statSync(opts.imagePath).size : opts.image.size;
    if (!size || size > videoSpec.max_image_bytes) return fail('bad-image');
    photo = 'imagePath' in opts ? readFileSync(opts.imagePath) : Buffer.from(await opts.image.arrayBuffer());
  } catch { return fail('bad-image'); }
  const run = await runOnSeat(seat, videoJob, {
    image_b64: photo.toString('base64'), prompt: opts.prompt, seconds: opts.seconds,
  }, opts.fetch);
  if (!run.ok) {
    if (run.code === 'seat-cap-reached') return fail('seat-cap-reached');
    if (run.message === 'unsupported-input') return fail('bad-image');
    const refusal = GEN3D_REFUSAL[run.code] ?? 'engine-unavailable';
    return { ok: false, refusal, message: refusal, ...(run.requestId ? { requestId: run.requestId } : {}) };
  }
  const saved = await saveVideo(run.output?.videoUrl, seat, opts, 'imagePath' in opts ? parse(opts.imagePath).name : 'tour');
  return saved.ok ? { ...saved, seconds: opts.seconds, left: run.left, seat } : fail('engine-unavailable');
}

export async function recoverVideoOnSeat(opts: { seatsPath: string; requestId: string; outDir: string; fetch?: Fetch }) {
  const fail = (refusal: string) => ({ ok: false as const, refusal, requestId: opts.requestId });
  const seats = readSeats(opts.seatsPath).filter(s => s.jobs.includes(videoJob));
  let refusal = seats.length ? 'not-found' : 'no-credit';
  for (const seat of seats) {
    const r = await call(opts.fetch ?? fetch, seat.relay + '/v1/grant/recover', {
      method: 'POST', headers: { authorization: 'Bearer ' + seat.token }, body: JSON.stringify({ request_id: opts.requestId }),
    });
    if (r.status === 404) {
      const code = recover404Refusal(r);
      if (code) return fail(code);
      continue;
    }
    if (r.status === 202) return fail('pending');
    if (r.status !== 200 || !r.body?.ok) {
      refusal = r.body?.error?.code ?? 'engine-unavailable';
      if (r.status === 401 || r.status === 403 || !r.status) continue;
      return fail(refusal);
    }
    const link = r.body.output?.videoUrl;
    if (typeof link !== 'string' || !link.startsWith(base(seat.relay) + '/v1/grant/files/')) return fail('engine-unavailable');
    const saved = await saveVideo(link, seat, opts, 'tour');
    return saved.ok ? saved : fail(saved.refusal);
  }
  return fail(refusal);
}

async function saveVideo(link: unknown, seat: SeatEntry, opts: { outDir: string; fetch?: Fetch }, name: string) {
  const fail = (refusal: string) => ({ ok: false as const, refusal });
  if (typeof link !== 'string' || !link) return fail('engine-unavailable');
  const file = await downloadModel(link, seat, opts.fetch);
  if (!file.ok || !file.bytes.length) return fail('engine-unavailable');
  try {
    mkdirSync(opts.outDir, { recursive: true });
    for (let i = 0; ; i++) {
      const mp4Path = join(opts.outDir, name + (i ? '-' + i : '') + '.mp4');
      try {
        writeFileSync(mp4Path, file.bytes, { flag: 'wx' });
        return { ok: true as const, mp4Path };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  } catch { return fail('engine-unavailable'); }
}
