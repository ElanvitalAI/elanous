// kit/compute-grant — the seat holder's side (desktop Settings › Credits · Booth Studio · `eln grant redeem|me|run`).
// Keeps only the seat token (0600 file), never a provider key. GPU source order for a job: own key → a seat → local CPU.
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseShareInput } from './policy.js';

export interface SeatEntry { relay: string; grant: string; seat: string; token: string; from: string; jobs: string[]; until: string; redeemedAt: string }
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
export async function previewCode(input: string, opts: { relay?: string | null; fetch?: Fetch } = {}) {
  const parsed = parseShareInput(input);
  if (!parsed) return { ok: false as const, code: 'invalid-code', message: 'Invalid code.' };
  const relay = parsed.relay ?? opts.relay;
  if (!relay) return { ok: false as const, code: 'no-relay', message: 'Open the shared link, or add the relay address.' };
  const r = await call(opts.fetch ?? fetch, `${base(relay)}/v1/grant/preview`, { method: 'POST', body: JSON.stringify({ code: parsed.code }) });
  if (r.status !== 200) return { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? 'Could not reach the credit.') };
  // kind: app (DESKTOP-APPS-FIND-RUN PR2) — an app code is not credit: say where it goes instead of reading an offer it has not.
  if (r.body?.kind === 'app') return { ok: false as const, code: 'not-credit', message: 'This code is for an app — add it in Apps.' };
  return { ok: true as const, code: parsed.code, relay: base(relay), offer: r.body.offer as { from: string; jobs: string[]; perSeat: string; left: string; until: string } };
}

/** Accept: take one seat for this install and keep its token locally. A retry key is written down before asking, so an answer
 *  lost on the way (or a local write that failed) is recovered by asking again with the same code — the same seat comes back. */
export async function redeemCode(input: string, opts: { install: string; name: string; seatsPath: string; relay?: string | null; fetch?: Fetch; now?: () => Date }) {
  const parsed = parseShareInput(input);
  if (!parsed) return { ok: false as const, code: 'invalid-code', message: 'Invalid code.' };
  const relay = parsed.relay ?? opts.relay;
  if (!relay) return { ok: false as const, code: 'no-relay', message: 'Open the shared link, or add the relay address.' };
  const at = (opts.now?.() ?? new Date()).toISOString();
  let key = '';
  try {
    await updateState(opts.seatsPath, (st) => {
      const prior = st.pending.find((p) => p.code === parsed.code && p.relay === base(relay));
      key = prior?.key ?? `egr_${randomBytes(32).toString('base64url')}`;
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
  const entry: SeatEntry = { relay: base(relay), grant: r.body.grant, seat: r.body.seat, token: r.body.token, from: r.body.badge.from, jobs: r.body.badge.jobs, until: r.body.badge.until, redeemedAt: at };
  try {
    await updateState(opts.seatsPath, (st) => { const d = dropPending(st); return { ...d, seats: [...d.seats.filter((s) => s.grant !== entry.grant), entry] }; });
  } catch (e) {
    return { ok: false as const, code: 'seat-file', message: `${(e as Error).message} — your seat is kept: redeem the same code again on this device (${opts.seatsPath})` };
  }
  return { ok: true as const, seat: entry.seat, badge: r.body.badge as { from: string; left: string; until: string } };
}

export async function seatBadge(seat: SeatEntry, fetchImpl: Fetch = fetch) {
  const r = await call(fetchImpl, `${seat.relay}/v1/grant/me`, { method: 'GET', headers: { authorization: `Bearer ${seat.token}` } });
  return r.status === 200 ? { ok: true as const, badge: r.body.badge } : { ok: false as const, code: String(r.body?.error?.code ?? r.status), message: String(r.body?.error?.message ?? '') };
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
  if (r.body?.kind !== 'app') return { ok: false as const, code: 'not-an-app', message: 'This code is for compute credit — redeem it in Settings › Credits.' };
  return { ok: true as const, code: parsed.code, relay: base(relay), from: String(r.body.from ?? ''), app: r.body.app as unknown };
}
