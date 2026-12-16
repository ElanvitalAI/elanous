// kit/compute-grant — the seat holder's side (desktop Settings › Connections & codes · Booth Studio · `eln grant redeem|me|run`).
// Keeps only the seat token (0600 file), never a provider key. GPU source order for a job: own key → a seat → local CPU.
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import grantPolicy from '../../../graphs/policies/compute-grant.yaml';
import tour from '../../../graphs/policies/booth-studio-tour-video.yaml';
import { dirname, join, parse } from 'node:path';
import type { MissingBenefit } from './class-bundle.js';
import { clearEndedClassEnv, type CodexSetupDeps } from './codex-setup.js';
import { parseShareInput } from './policy.js';

export interface SeatEntry { relay: string; grant: string; seat: string; token: string; from: string; jobs: string[]; until: string; redeemedAt: string;
  /** class code v1 — where the class key went (never the key itself) */
  llm?: { provider: string; envKey: string; profile: string; providerId: string; model: string; limit?: string; expiresAt?: string };
  /** what the code gave, as the server named it (provider-credential · credits · …) — older seats: inferred from `llm` */
  benefit?: CodeBenefit;
  /** GRANT-REDEEM-IDEMPOTENT-DEVICE — the code ⊕ this device's retry key for it, kept after success: the same code typed again on
   *  this device asks with the same key, so the relay hands back the same seat (store.redeem retry · no new seat taken). */
  code?: string; redeemKey?: string; bundle?: boolean }
/** A code's benefit as the server names it: the device chooses a handler by `kind`; `name` ⊕ `until` make the result line. */
export interface CodeBenefit { kind: string; name: string; until: string }
export const CLIENT_CODE_REFUSAL_CODES = Object.freeze([
  'unreachable', 'invalid-code', 'no-relay', 'not-credit', 'seat-file',
  'unsupported-benefit', 'missing-payload', 'setup-failed', 'unknown-code', 'not-an-app',
] as const);
export type ClientRefusalCode = (typeof CLIENT_CODE_REFUSAL_CODES)[number];
const clientRefusal = (code: ClientRefusalCode, message: string) => ({ ok: false as const, code, message });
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
    // Keep usable entries in file order. Only a normal update persists the filtered state.
    if (Array.isArray(v.seats)) return {
      seats: v.seats.filter(s => s !== null && typeof s === 'object' && typeof s.grant === 'string' && Array.isArray(s.jobs)),
      pending: Array.isArray(v.pending) ? v.pending.filter(p => p !== null && typeof p === 'object'
        && typeof p.code === 'string' && typeof p.relay === 'string' && typeof p.key === 'string') : [],
    };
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

// CLASS-SEAT-ONE-PER-DEVICE — one install id and one seat file per device for the apps that redeem codes (the Elanous desktop ·
// the standalone Atelier app), so a student who uses both on one PC holds one seat per credit part, not two (12-15: the desktop used
// sha256(its userData) and its own seat file, Atelier its own id and file → a class sized students + 5 could run out). Paths under
// ~/.elanous with the names Atelier's policy declares (atelier-product.yaml code_entry.install_file · shared_seats_file).
// 🔗 내부 문서 `COMPUTE-GRANT` §9k
export const deviceSeatsFile = (home: string) => join(home, '.elanous', 'grant-seats.json');
export const deviceInstallIdFile = (home: string) => join(home, '.elanous', 'device-install-id');
/** what the relay accepts as an install id (relay.ts redeem · `bad-install` otherwise) */
const INSTALL_ID = /^[A-Za-z0-9-]{8,64}$/;

/** The device's install id: the file's · else created once (exclusive create) taking over `adopt` — this app's own earlier id, so a
 *  code it already redeemed keeps its seat on a retry — when that is a valid id, else a random one. Two apps racing: the file wins. */
export function deviceInstallId(home: string, adopt?: string | null): string {
  const file = deviceInstallIdFile(home);
  const read = () => { try { const v = readFileSync(file, 'utf8').trim(); return INSTALL_ID.test(v) ? v : null; } catch { return null; } };
  const existing = read();
  if (existing) return existing;
  const id = adopt && INSTALL_ID.test(adopt) ? adopt : randomBytes(16).toString('hex');
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try { writeFileSync(file, `${id}\n`, { flag: 'wx', mode: 0o600 }); } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e;
    // the file is there but empty or broken (review r1 ①): replace it whole (tmp + rename) so the id persists — otherwise every
    // call would answer a new random id and every redeem a new seat. Another app racing: whichever rename lands last is read back.
    if (!read()) {
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmp, `${id}\n`, { mode: 0o600 });
      renameSync(tmp, file);
    }
  }
  return read() ?? id;
}

/** Move an app's own seat file into the device file, once: every seat (by grant ⊕ seat) and pending redeem (by code ⊕ relay) merged
 *  — the device file's entry wins a tie — under the seat-file lock, then the old file renamed `<file>.moved-to-device` (kept: nothing
 *  is deleted, so no seat is lost). No old file, or the same file → nothing. */
export async function adoptSeatsInto(from: string, to: string): Promise<{ moved: number }> {
  if (from === to) return { moved: 0 };
  try { statSync(from); } catch { return { moved: 0 }; }
  const old = readState(from, true); // unreadable or corrupt → throws, nothing moved (never treated as empty)
  let moved = 0;
  await updateState(to, (s) => {
    const seatKey = (x: SeatEntry) => `${x.grant}\u0000${x.seat}`;
    const pendingKey = (x: PendingRedeem) => `${x.code}\u0000${x.relay}`;
    const haveSeats = new Set(s.seats.map(seatKey));
    const havePending = new Set(s.pending.map(pendingKey));
    const seats = old.seats.filter((x) => !haveSeats.has(seatKey(x)));
    moved = seats.length;
    return { seats: [...s.seats, ...seats], pending: [...s.pending, ...old.pending.filter((x) => !havePending.has(pendingKey(x)))] };
  });
  renameSync(from, `${from}.moved-to-device`);
  return { moved };
}

const base = (relay: string) => relay.replace(/\/+$/, '');
/** One request · a relay that cannot be reached answers as status 0 with a one-line message (callers never throw). */
async function call(fetchImpl: Fetch, url: string, init: RequestInit): Promise<{ status: number; body: any }> {
  try {
    const res = await fetchImpl(url, { ...init, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    const error: { code: ClientRefusalCode; message: string } = { code: 'unreachable', message: 'Could not reach the person who shared this credit.' };
    return { status: 0, body: { error } };
  }
}

/** The «Accept» screen's content: what this code would give. No seat is taken. */
export async function previewCode(input: string, opts: { relay?: string | null; fetch?: Fetch;
  /** CLASS-CODE-EDGES-1212 — this device's seat file: a full code is not «taken» for a device that already holds one of its seats */
  seatsPath?: string } = {}) {
  const parsed = parseShareInput(input);
  if (!parsed) return clientRefusal('invalid-code', 'Invalid code.');
  const relay = parsed.relay ?? opts.relay;
  if (!relay) return clientRefusal('no-relay', 'Open the shared link, or add the relay address.');
  const r = await call(opts.fetch ?? fetch, `${base(relay)}/v1/grant/preview`, { method: 'POST', body: JSON.stringify({ code: parsed.code }) });
  // CLASS-CODE-EDGES-1212: every seat taken, but one of them is this device's (the same code typed again after a restart) → the
  // offer is this device's own seat; the redeem that follows asks with the kept retry key and the relay hands that seat back
  const held = r.status !== 200 && r.body?.error?.code === 'seats-full' && opts.seatsPath ? heldSeat(opts.seatsPath, parsed.code, relay) : undefined;
  if (held) return { ok: true as const, code: parsed.code, relay: base(held.relay), offer: { from: held.from, jobs: held.jobs, perSeat: held.llm?.limit ?? '', left: '', until: held.until }, offers: undefined, held: true as const };
  if (r.status !== 200) return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? 'Could not reach the credit.') };
  // kind: app (DESKTOP-APPS-FIND-RUN PR2) — an app code is not credit: say where it goes instead of reading an offer it has not.
  if (r.body?.kind === 'app') return clientRefusal('not-credit', 'This code is for an app — add it in Apps.');
  return { ok: true as const, code: parsed.code, relay: base(relay),
    offer: r.body.offer as { from: string; jobs: string[]; perSeat: string; left: string; until: string },
    offers: r.body.offers as { provider: string; jobs: string[]; perSeat: string }[] | undefined, held: false as const };
}

/** Accept: take one seat for this install and keep its token locally. A retry key is written down before asking, so an answer
 *  lost on the way (or a local write that failed) is recovered by asking again with the same code — the same seat comes back. */
export async function redeemCode(input: string, opts: { install: string; name: string; seatsPath: string; relay?: string | null; fetch?: Fetch; now?: () => Date;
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
  try {
    await updateState(opts.seatsPath, (st) => {
      const prior = st.pending.find((p) => p.code === parsed.code && p.relay === base(relay));
      // a seat this device already holds for the code: ask again with its own key → the relay returns that seat (GRANT-REDEEM-IDEMPOTENT-DEVICE)
      const held = st.seats.find((s) => s.code === parsed.code && s.relay === base(relay) && s.redeemKey);
      key = prior?.key ?? held?.redeemKey ?? `egr_${randomBytes(32).toString('base64url')}`;
      return prior ? st : { ...st, pending: [...st.pending, { code: parsed.code, relay: base(relay), key, at }] };
    });
  } catch (e) { return clientRefusal('seat-file', `${(e as Error).message} (${opts.seatsPath})`); }
  const r = await call(opts.fetch ?? fetch, `${base(relay)}/v1/grant/redeem`, { method: 'POST', body: JSON.stringify({ code: parsed.code, install: opts.install, name: opts.name, redeemKey: key, kind: 'credit', ...(opts.want ? { want: opts.want } : {}) }) });
  const dropPending = (st: SeatState) => ({ ...st, pending: st.pending.filter((p) => !(p.code === parsed.code && p.relay === base(relay))) });
  const missing: MissingBenefit[] = Array.isArray(r.body?.missing) ? r.body.missing : [];
  if (r.status !== 200) {
    // a definite «no» clears the retry key · no answer (0) or a server error keeps it for the next try
    if (r.status >= 400 && r.status < 500) await updateState(opts.seatsPath, dropPending).catch(() => {});
    return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: missing.length ? missing.map((item) => `${item.provider}: ${item.message}`).join(' · ') : String(r.body?.error?.message ?? 'Could not redeem.') };
  }
  if (r.body?.kind === 'app' || !r.body?.badge) {
    await updateState(opts.seatsPath, dropPending).catch(() => {});
    return clientRefusal('not-credit', 'This code is for an app — add it in Apps.');
  }
  const bundled = Array.isArray(r.body.seats);
  const llmBody = r.body?.llm && typeof r.body.llm === 'object' && typeof r.body.llm.key === 'string' ? r.body.llm as import('./codex-setup.js').ClassLlmSetup : null;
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
    await Promise.all(entries.map((seat) => call(opts.fetch ?? fetch, `${seat.relay}/v1/grant/release`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` }, body: '{}' })));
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

export async function seatBadge(seat: SeatEntry, fetchImpl: Fetch = fetch, now: () => Date = () => new Date(), codex?: CodexSetupDeps) {
  const r = await call(fetchImpl, `${seat.relay}/v1/grant/me`, { method: 'GET', headers: { authorization: `Bearer ${seat.token}` } });
  if (r.status !== 200) {
    observeSeatEnd(seat, codex, Date.parse(seat.until) <= now().getTime() ? undefined : r);
    return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? '') };
  }
  // CLASS-CODE-EDGES-1212: the relay names the grant's status and this seat's own withdrawal — a withdrawn or ended credit is
  // never shown as money left (the student's key is already off at the provider)
  const b = r.body.badge as { from: string; jobs: string[]; left: string; leftMicros?: number; until: string; status?: string; revoked?: boolean; ended?: 'withdrawn' | 'expired' };
  const ended = b.status === 'revoked' || b.revoked ? 'withdrawn' as const : b.status === 'expired' || b.until && Date.parse(b.until) <= now().getTime() ? 'expired' as const : null;
  if (ended || b.ended) observeSeatEnd(seat, codex);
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

export async function runOnSeat(seat: SeatEntry, job: string, input: Record<string, unknown> | undefined, fetchImpl: Fetch = fetch, codex?: CodexSetupDeps) {
  const r = await call(fetchImpl, `${seat.relay}/v1/grant/run`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` }, body: JSON.stringify({ job, input }) });
  if (r.status !== 200) observeSeatEnd(seat, codex, r);
  if (r.status === 200) return { ok: true as const, ...r.body };
  return {
    ok: false as const, status: r.status, code: String(r.body?.error?.code ?? r.status),
    message: String(r.body?.error?.message ?? ''), left: r.body?.left as string | undefined,
    ...(typeof r.body?.request_id === 'string' ? { requestId: r.body.request_id } : {}),
  };
}

/** GRANT-MESHY-IN-CODEX · ATELIER-MCP-SURFACE-MIN — the seat path of the elanous-studio `gen3d` command: one photo → one GLB file
 *  next to it (outDir), through a seat whose credit allows `job` (image-to-3d · image-to-3d-meshy). The seat token is read from the
 *  seats file and sent only to that seat's relay — never returned, never to another origin. Refusals use the command's named codes. */
export type Gen3dRefusal = 'provider-credit-out' | 'no-credit' | 'seat-ended' | 'engine-unavailable' | 'bad-image';
export type Gen3dSeatResult =
  | { ok: true; glbPath: string; seconds: number; left?: string; job: string }
  | { ok: false; refusal: Gen3dRefusal; message: string; requestId?: string };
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

export async function runGen3dOnSeat(opts: { seatsPath: string; imagePath: string; job: string; outDir: string; stage?: string; fetch?: Fetch; now?: () => number }): Promise<Gen3dSeatResult> {
  const fetchImpl = opts.fetch ?? fetch;
  const now = (opts.now ?? Date.now)();
  let photo: Buffer;
  try { photo = readFileSync(opts.imagePath); } catch { return { ok: false, refusal: 'bad-image', message: `cannot read ${opts.imagePath}` }; }
  const seat = readSeats(opts.seatsPath).find((s) => s?.jobs?.includes(opts.job) && (!s.until || Date.parse(s.until) > now));
  if (!seat) return { ok: false, refusal: 'no-credit', message: `no class seat on this device allows ${opts.job}` };
  const started = Date.now();
  const r = await runOnSeat(seat, opts.job, { image_b64: photo.toString('base64'), ...(opts.stage ? { model: opts.stage } : {}) }, fetchImpl);
  if (!r.ok) {
    const refusal = GEN3D_REFUSAL[r.code] ?? (/photo|image|jpg|png|webp/i.test(r.message) ? 'bad-image' : 'engine-unavailable');
    return { ok: false, refusal, message: r.message || r.code, ...(r.requestId ? { requestId: r.requestId } : {}) };
  }
  const out = (r as { output?: Record<string, unknown> }).output ?? {};
  const name = (opts.imagePath.split(/[\\/]/).pop() ?? 'model').replace(/\.[^.]+$/, '') || 'model';
  const saved = await saveGlb(out.modelUrl, seat, opts.outDir, name, fetchImpl);
  if (!saved.ok) return saved;
  return { ok: true, glbPath: saved.glbPath, seconds: Math.round((Date.now() - started) / 1000), left: (r as { left?: string }).left, job: opts.job };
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
    if (r.status === 404) continue;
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
export type ImageRefusal = 'no-credit' | 'seat-ended' | 'engine-unavailable' | 'bad-prompt';
export type ImageSeatResult = { ok: true; path: string; bytes: number; costUsd?: number; seat?: SeatEntry } | { ok: false; refusal: ImageRefusal; message: string };
const IMAGE_REFUSAL: Record<string, ImageRefusal> = {
  'seat-cap-reached': 'no-credit', 'budget-exhausted': 'no-credit', busy: 'no-credit',
  'unknown-seat': 'seat-ended', 'seat-revoked': 'seat-ended', 'grant-revoked': 'seat-ended', 'grant-expired': 'seat-ended', 'not-yet-open': 'seat-ended',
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
  const r = await call(opts.fetch ?? fetch, `${seat.relay}/llm/openai/v1/images`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` },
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
  const r = await call(fetchImpl, `${seat.relay}/v1/grant/release`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` }, body: '{}' });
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
    if (r.status === 404) continue;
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
