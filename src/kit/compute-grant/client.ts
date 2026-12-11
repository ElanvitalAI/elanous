// kit/compute-grant — the seat holder's side (desktop Settings › Connections & codes · Booth Studio · `eln grant redeem|me|run`).
// Keeps only the seat token (0600 file), never a provider key. GPU source order for a job: own key → a seat → local CPU.
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseShareInput } from './policy.js';

export interface SeatEntry { relay: string; grant: string; seat: string; token: string; from: string; jobs: string[]; until: string; redeemedAt: string;
  /** class code v1 — where the class key went (never the key itself) */
  llm?: { provider: string; envKey: string; profile: string; providerId: string; model: string; limit?: string; expiresAt?: string };
  /** what the code gave, as the server named it (provider-credential · credits · …) — older seats: inferred from `llm` */
  benefit?: CodeBenefit;
  /** GRANT-REDEEM-IDEMPOTENT-DEVICE — the code ⊕ this device's retry key for it, kept after success: the same code typed again on
   *  this device asks with the same key, so the relay hands back the same seat (store.redeem retry · no new seat taken). */
  code?: string; redeemKey?: string }
/** A code's benefit as the server names it: the device chooses a handler by `kind`; `name` ⊕ `until` make the result line. */
export interface CodeBenefit { kind: string; name: string; until: string }
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export const seatsFile = (instanceRoot: string) => join(instanceRoot, 'compute-grant', 'seats.json');
interface PendingRedeem { code: string; relay: string; key: string; at: string }
interface SeatState { seats: SeatEntry[]; pending: PendingRedeem[] }

/** The seat file. A missing file = empty · `strict` (before a write) refuses an unreadable or corrupt file instead of treating it
 *  as empty, so a redeem never overwrites seat tokens it failed to read. */
function readState(path: string, strict: boolean): SeatState {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { seats: [], pending: [] };
    if (strict) throw new Error(`seat file unreadable: ${(e as NodeJS.ErrnoException)?.code ?? 'error'}`);
    return { seats: [], pending: [] };
  }
  try {
    const v = JSON.parse(text) as Partial<SeatState>;
    if (Array.isArray(v.seats)) return { seats: v.seats, pending: Array.isArray(v.pending) ? v.pending : [] };
  } catch { /* fall through */ }
  if (strict) throw new Error('seat file is not valid — left untouched');
  return { seats: [], pending: [] };
}
export const readSeats = (path: string): SeatEntry[] => readState(path, false).seats;

function writeState(path: string, state: SeatState): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

/** Read-modify-write under an exclusive lock file (two redeems at once never drop each other's seat). */
async function updateState(path: string, change: (s: SeatState) => SeatState): Promise<void> {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lock = `${path}.lock`;
  for (let i = 0; ; i++) {
    try { closeSync(openSync(lock, 'wx', 0o600)); break; } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) { rmSync(lock, { force: true }); continue; } } catch { /* gone */ } // 출처: 내부 문서 `COMPUTE-GRANT` §3b — a crashed writer's lock
      if (i >= 200) throw new Error('seat file is busy'); // 출처: 내부 문서 `COMPUTE-GRANT` §3b — ~5 s of 25 ms waits
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  try { writeState(path, change(readState(path, true))); } finally { rmSync(lock, { force: true }); }
}

const base = (relay: string) => relay.replace(/\/+$/, '');
/** One request · a relay that cannot be reached answers as status 0 with a one-line message (callers never throw). */
async function call(fetchImpl: Fetch, url: string, init: RequestInit): Promise<{ status: number; body: any }> {
  try {
    const res = await fetchImpl(url, { ...init, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: { error: { code: 'unreachable', message: 'Could not reach the person who shared this credit.' } } };
  }
}

/** The «Accept» screen's content: what this code would give. No seat is taken. */
export async function previewCode(input: string, opts: { relay?: string | null; fetch?: Fetch;
  /** CLASS-CODE-EDGES-1212 — this device's seat file: a full code is not «taken» for a device that already holds one of its seats */
  seatsPath?: string } = {}) {
  const parsed = parseShareInput(input);
  if (!parsed) return { ok: false as const, code: 'invalid-code', message: 'Invalid code.' };
  const relay = parsed.relay ?? opts.relay;
  if (!relay) return { ok: false as const, code: 'no-relay', message: 'Open the shared link, or add the relay address.' };
  const r = await call(opts.fetch ?? fetch, `${base(relay)}/v1/grant/preview`, { method: 'POST', body: JSON.stringify({ code: parsed.code }) });
  // CLASS-CODE-EDGES-1212: every seat taken, but one of them is this device's (the same code typed again after a restart) → the
  // offer is this device's own seat; the redeem that follows asks with the kept retry key and the relay hands that seat back
  const held = r.status !== 200 && r.body?.error?.code === 'seats-full' && opts.seatsPath ? heldSeat(opts.seatsPath, parsed.code, relay) : undefined;
  if (held) return { ok: true as const, code: parsed.code, relay: base(held.relay), offer: { from: held.from, jobs: held.jobs, perSeat: held.llm?.limit ?? '', left: '', until: held.until }, held: true as const };
  if (r.status !== 200) return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? 'Could not reach the credit.') };
  // kind: app (DESKTOP-APPS-FIND-RUN PR2) — an app code is not credit: say where it goes instead of reading an offer it has not.
  if (r.body?.kind === 'app') return { ok: false as const, code: 'not-credit', message: 'This code is for an app — add it in Apps.' };
  return { ok: true as const, code: parsed.code, relay: base(relay), offer: r.body.offer as { from: string; jobs: string[]; perSeat: string; left: string; until: string }, held: false as const };
}

/** Accept: take one seat for this install and keep its token locally. A retry key is written down before asking, so an answer
 *  lost on the way (or a local write that failed) is recovered by asking again with the same code — the same seat comes back. */
export async function redeemCode(input: string, opts: { install: string; name: string; seatsPath: string; relay?: string | null; fetch?: Fetch; now?: () => Date;
  /** class code v1 — set up Codex desktop / Elanous chat with the key the relay issued (codex-setup.ts · applyClassLlm). The key
   *  is handed to this callback only; it is not written to the seat file. */
  onLlm?: (llm: import('./codex-setup.js').ClassLlmSetup, ctx: { grant: string; benefit: CodeBenefit }) => Promise<{ ok: boolean; detail?: string }>;
  /** benefit kinds this caller can put on the device (the desktop passes its handler registry) — any other kind is refused */
  knownKinds?: readonly string[] }) {
  const parsed = parseShareInput(input);
  if (!parsed) return { ok: false as const, code: 'invalid-code', message: 'Invalid code.' };
  const relay = parsed.relay ?? opts.relay;
  if (!relay) return { ok: false as const, code: 'no-relay', message: 'Open the shared link, or add the relay address.' };
  const at = (opts.now?.() ?? new Date()).toISOString();
  let key = '';
  try {
    await updateState(opts.seatsPath, (st) => {
      const prior = st.pending.find((p) => p.code === parsed.code && p.relay === base(relay));
      // a seat this device already holds for the code: ask again with its own key → the relay returns that seat (GRANT-REDEEM-IDEMPOTENT-DEVICE)
      const held = st.seats.find((s) => s.code === parsed.code && s.relay === base(relay) && s.redeemKey);
      key = prior?.key ?? held?.redeemKey ?? `egr_${randomBytes(32).toString('base64url')}`;
      return prior ? st : { ...st, pending: [...st.pending, { code: parsed.code, relay: base(relay), key, at }] };
    });
  } catch (e) { return { ok: false as const, code: 'seat-file', message: `${(e as Error).message} (${opts.seatsPath})` }; }
  const r = await call(opts.fetch ?? fetch, `${base(relay)}/v1/grant/redeem`, { method: 'POST', body: JSON.stringify({ code: parsed.code, install: opts.install, name: opts.name, redeemKey: key, kind: 'credit' }) });
  const dropPending = (st: SeatState) => ({ ...st, pending: st.pending.filter((p) => !(p.code === parsed.code && p.relay === base(relay))) });
  if (r.status !== 200) {
    // a definite «no» clears the retry key · no answer (0) or a server error keeps it for the next try
    if (r.status >= 400 && r.status < 500) await updateState(opts.seatsPath, dropPending).catch(() => {});
    return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? 'Could not redeem.') };
  }
  if (r.body?.kind === 'app' || !r.body?.badge) {
    await updateState(opts.seatsPath, dropPending).catch(() => {});
    return { ok: false as const, code: 'not-credit', message: 'This code is for an app — add it in Apps.' };
  }
  const llmBody = r.body?.llm && typeof r.body.llm === 'object' && typeof r.body.llm.key === 'string' ? r.body.llm as import('./codex-setup.js').ClassLlmSetup : null;
  const b = r.body?.benefit;
  const benefit: CodeBenefit = b && typeof b.kind === 'string' && /^[a-z][a-z0-9-]{0,40}$/.test(b.kind)
    ? { kind: b.kind, name: String(b.name ?? r.body.badge.from ?? ''), until: String(b.until ?? r.body.badge.until ?? '') }
    : { kind: llmBody ? 'provider-credential' : 'credits', name: String(r.body.badge.from ?? ''), until: String(llmBody?.expiresAt ?? r.body.badge.until ?? '') };
  const entry: SeatEntry = { relay: base(relay), grant: r.body.grant, seat: r.body.seat, token: r.body.token, from: r.body.badge.from, jobs: r.body.badge.jobs, until: r.body.badge.until, redeemedAt: at, benefit, code: parsed.code, redeemKey: key,
    ...(llmBody ? { llm: { provider: llmBody.provider, envKey: llmBody.envKey, profile: llmBody.profile, providerId: llmBody.providerId, model: llmBody.model, limit: llmBody.limit, expiresAt: llmBody.expiresAt } } : {}) };
  try {
    // a class key that is not set up yet keeps the retry key: redeeming the same code again re-issues it (the old key is disabled)
    await updateState(opts.seatsPath, (st) => { const d = llmBody ? st : dropPending(st); return { ...d, seats: [...d.seats.filter((s) => s.grant !== entry.grant), entry] }; });
  } catch (e) {
    // If the seat could not be saved locally (no way to list/remove it from Settings), hand it back on the relay so it is not left counted.
    await call(opts.fetch ?? fetch, `${entry.relay}/v1/grant/release`, { method: 'POST', headers: { authorization: `Bearer ${entry.token}` }, body: '{}' });
    return { ok: false as const, code: 'seat-file', message: `${(e as Error).message} — try redeeming the same code again on this device (${opts.seatsPath})` };
  }
  // a key payload is written only for a benefit the server named as a provider credential — any other kind with a payload is
  // refused before anything is written, and the seat goes back (every caller: desktop · `eln grant redeem` · Terra #44400 r2)
  const known = opts.knownKinds ?? ['provider-credential', 'credits'];
  const refuse = async (code: string, message: string) => {
    const back = await releaseSeat(entry, opts.seatsPath, opts.fetch ?? fetch).catch(() => ({ ok: false as const }));
    return { ok: false as const, code, message: back.ok ? message : `${message} (the code could not be handed back yet — it stays on this device; run the same command again later)` };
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
    if (!llm.applied) return refuse('setup-failed', `Could not set it up on this device: ${llm.detail ?? 'not set up'} — nothing was kept; fix that and redeem the code again.`);
  }
  return { ok: true as const, seat: entry.seat, badge: r.body.badge as { from: string; left: string; until: string }, benefit, ...(llm ? { llm } : {}) };
}

/** DESKTOP-WIN-CODE-BRAIN-WSL — keep a seat redeemed by another side of this PC (the Windows desktop hands its seat to the eln
 *  inside WSL): the same entry, so `eln ai` there shows the code ✓ and a release from either side gives back the one seat. */
export async function adoptSeat(entry: SeatEntry, seatsPath: string): Promise<void> {
  await updateState(seatsPath, (st) => ({ ...st, seats: [...st.seats.filter((s) => s.grant !== entry.grant), entry] }));
}

export async function seatBadge(seat: SeatEntry, fetchImpl: Fetch = fetch, now: () => Date = () => new Date()) {
  const r = await call(fetchImpl, `${seat.relay}/v1/grant/me`, { method: 'GET', headers: { authorization: `Bearer ${seat.token}` } });
  if (r.status !== 200) return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? '') };
  // CLASS-CODE-EDGES-1212: the relay names the grant's status and this seat's own withdrawal — a withdrawn or ended credit is
  // never shown as money left (the student's key is already off at the provider)
  const b = r.body.badge as { from: string; jobs: string[]; left: string; leftMicros?: number; until: string; status?: string; revoked?: boolean; ended?: 'withdrawn' | 'expired' };
  const ended = b.status === 'revoked' || b.revoked ? 'withdrawn' as const : b.until && Date.parse(b.until) <= now().getTime() ? 'expired' as const : null;
  return { ok: true as const, badge: ended ? { ...b, left: '$0.00', leftMicros: 0, ended } : b };
}

/** The seat this device already holds for a code (CLASS-CODE-EDGES-1212 · preview of a full code). */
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

export async function runOnSeat(seat: SeatEntry, job: string, input: Record<string, unknown> | undefined, fetchImpl: Fetch = fetch) {
  const r = await call(fetchImpl, `${seat.relay}/v1/grant/run`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` }, body: JSON.stringify({ job, input }) });
  return r.status === 200 ? { ok: true as const, ...r.body } : { ok: false as const, status: r.status, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? ''), left: r.body?.left as string | undefined };
}

export type GpuSource = { kind: 'own-key'; secretRef: string } | { kind: 'grant'; seat: SeatEntry } | { kind: 'local-cpu' };
/** Booth Studio's order: the person's own key → a seat whose credit allows the job and has not expired → the local CPU. */
export function resolveGpuSource(job: string, opts: { ownKeyPresent: boolean; ownSecretRef?: string; seatsPath: string; now?: () => Date }): GpuSource {
  if (opts.ownKeyPresent) return { kind: 'own-key', secretRef: opts.ownSecretRef ?? 'RUNPOD_API_KEY' };
  const now = (opts.now?.() ?? new Date()).getTime();
  const seat = readSeats(opts.seatsPath).find((s) => s.jobs.includes(job) && Date.parse(s.until) > now);
  return seat ? { kind: 'grant', seat } : { kind: 'local-cpu' };
}

/** kind: app — take an app shared by code or link (DESKTOP-APPS-FIND-RUN PR2). The manifest is checked by the caller. */
export async function redeemAppCode(input: string, opts: { install: string; name: string; relay?: string | null; fetch?: Fetch }) {
  let parsed: ReturnType<typeof parseShareInput> = null;
  try { parsed = parseShareInput(input); } catch { parsed = null; } // a broken link (bad %-escape) is «not valid», never a throw
  if (!parsed) return { ok: false as const, code: 'unknown-code', message: 'This code is not valid.' };
  const relay = parsed.relay ?? opts.relay;
  if (!relay) return { ok: false as const, code: 'no-relay', message: 'Open the shared link, or add the relay address.' };
  const r = await call(opts.fetch ?? fetch, `${base(relay)}/v1/grant/redeem`, { method: 'POST', body: JSON.stringify({ code: parsed.code, install: opts.install, name: opts.name, kind: 'app' }) });
  if (r.status === 0) return { ok: false as const, code: 'unreachable', message: 'The person who shared this is not reachable right now. Try again later.' };
  if (r.status !== 200) return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? 'Could not redeem.') };
  if (r.body?.kind !== 'app') return { ok: false as const, code: 'not-an-app', message: 'This code is for compute credit — redeem it in Settings › Connections & codes.' };
  return { ok: true as const, code: parsed.code, relay: base(relay), from: String(r.body.from ?? ''), app: r.body.app as unknown };
}

/** Give a seat back (a paid account of one's own · leaving the class): the relay stops it and switches its key off, then the seat
 *  leaves this device's seat file. The Codex setup is undone by the caller (codex-setup.ts · undoClassLlm). */
export async function releaseSeat(seat: SeatEntry, seatsPath: string, fetchImpl: Fetch = fetch) {
  const r = await call(fetchImpl, `${seat.relay}/v1/grant/release`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` }, body: '{}' });
  // 401 = the relay no longer knows this seat (already given back) · anything else but 200 keeps the seat for a retry
  if (r.status !== 200 && r.status !== 401) return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? 'Could not reach the credit.') };
  await updateState(seatsPath, (st) => ({ ...st, seats: st.seats.filter((s) => s.seat !== seat.seat) }));
  return { ok: true as const };
}
