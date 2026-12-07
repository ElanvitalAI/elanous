import { readFileSync as readFileSyncFs, statSync } from 'node:fs';
import { join } from 'node:path';
import { isOrgAuthority, type OrgAuthority } from '../org/org-contract.js';

export const registryFileRead: { read: (path: string) => string } = {
  read: path => readFileSyncFs(path, 'utf8'),
};

export function readRegistryFile(path: string): string {
  return registryFileRead.read(path);
}

export type SeatRegistryWake = 'herdr' | 'pty-inject' | 'els' | 'tmux' | 'none';
export type SeatRegistryReplyBody = 'agent' | 'none' | 'rules';
/** Which agent body runs in the seat's pane (OP 11-17 21:5x). `eln` seats watch their own inbox (#38164) when opted in. */
export type SeatAgentRuntime = 'eln' | 'claude-code' | 'codex';
export const SEAT_AGENT_RUNTIMES: readonly SeatAgentRuntime[] = ['eln', 'claude-code', 'codex'];

export interface SeatRegistryEntry {
  readonly address: string;
  readonly host: string;
  readonly target?: string;
  readonly wake: SeatRegistryWake;
  readonly replyBody: SeatRegistryReplyBody;
  /** Human panes must opt in explicitly. This flag is the single registry source for that choice. */
  readonly optIn: boolean;
  readonly authority?: OrgAuthority;
  /** Optional: the agent body in the pane. Absent = not declared (old files stay valid). */
  readonly runtime?: SeatAgentRuntime;
  /** HAND-NAME-GENERAL — the seat's old names (renamed rows). Mail · cell owners · live panes under an old name resolve here. */
  readonly aliases?: readonly string[];
}

export interface SeatRegistry { readonly version: 1; readonly seats: readonly SeatRegistryEntry[] }
export type SeatRegistryRead =
  | { readonly status: 'absent' }
  | { readonly status: 'invalid'; readonly reason: string }
  | { readonly status: 'ready'; readonly registry: SeatRegistry };

const ADDRESS = /^[A-Z][A-Z0-9_-]{0,63}$/;
const HOST = /^(?:local|[A-Za-z0-9][A-Za-z0-9.-]{0,252})$/;
const TARGET = /^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$/;
const ELS_TARGET = /^els:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TMUX_TARGET = /^seat-[A-Z][A-Z0-9_-]{0,63}$/;

function seatAuthority(value: unknown, index: number): { authority?: OrgAuthority } {
  if (value === undefined) return {};
  if (!isOrgAuthority(value)) throw new Error(`seats[${index}].authority must be coordinator, super, supervisor or hand`);
  return { authority: value };
}

function parseRegistry(raw: unknown): SeatRegistry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('expected an object');
  const row = raw as Record<string, unknown>;
  if (row.version !== 1 || !Array.isArray(row.seats)) throw new Error('expected version 1 and seats array');
  const seen = new Set<string>();
  const seats = row.seats.map((value, index): SeatRegistryEntry => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`seats[${index}] must be an object`);
    const entry = value as Record<string, unknown>;
    const address = typeof entry.address === 'string' ? entry.address.trim().toUpperCase() : '';
    const host = typeof entry.host === 'string' ? entry.host.trim() : '';
    const target = typeof entry.target === 'string' ? entry.target.trim() : undefined;
    if (!ADDRESS.test(address)) throw new Error(`seats[${index}].address is invalid`);
    if (seen.has(address)) throw new Error(`duplicate address ${address}`);
    seen.add(address);
    if (!HOST.test(host)) throw new Error(`seats[${index}].host is invalid`);
    if (entry.wake !== 'herdr' && entry.wake !== 'pty-inject' && entry.wake !== 'els' && entry.wake !== 'tmux' && entry.wake !== 'none') throw new Error(`seats[${index}].wake is invalid`);
    if (entry.replyBody !== 'agent' && entry.replyBody !== 'none' && entry.replyBody !== 'rules') throw new Error(`seats[${index}].replyBody is invalid`);
    if (typeof entry.optIn !== 'boolean') throw new Error(`seats[${index}].optIn must be boolean`);
    if (entry.wake !== 'none' && (!target || !(entry.wake === 'els' ? ELS_TARGET.test(target) : entry.wake === 'tmux' ? target === `seat-${address}` && TMUX_TARGET.test(target) : TARGET.test(target)))) throw new Error(`seats[${index}].target is invalid for its wake kind`);
    if (entry.wake === 'pty-inject' && host !== 'local') throw new Error(`seats[${index}]: pty-inject requires host=local`);
    if (entry.wake === 'none' && target !== undefined && !TARGET.test(target) && !ELS_TARGET.test(target)) throw new Error(`seats[${index}].target is invalid`);
    if (host === 'unknown' && (entry.wake !== 'none' || target !== undefined || entry.optIn !== false)) throw new Error('unknown host cannot bind a wake target');
    if (entry.runtime !== undefined && !SEAT_AGENT_RUNTIMES.includes(entry.runtime as SeatAgentRuntime)) throw new Error(`seats[${index}].runtime must be eln, claude-code or codex`);
    let aliases: string[] | undefined;
    if (entry.aliases !== undefined) {
      if (!Array.isArray(entry.aliases) || entry.aliases.some((a) => typeof a !== 'string' || !ADDRESS.test(a.trim().toUpperCase()) || a.trim().toUpperCase() === address)) throw new Error(`seats[${index}].aliases must be other seat ids`);
      aliases = (entry.aliases as string[]).map((a) => a.trim().toUpperCase());
    }
    return { address, host, ...(target ? { target } : {}), wake: entry.wake, replyBody: entry.replyBody, optIn: entry.optIn,
      ...(entry.runtime === undefined ? {} : { runtime: entry.runtime as SeatAgentRuntime }), ...(aliases?.length ? { aliases } : {}), ...seatAuthority(entry.authority, index) };
  });
  // One name, one seat: an alias is never another row's address nor another row's alias.
  const owner = new Map<string, string>();
  for (const row of seats) for (const a of row.aliases ?? []) {
    if (seen.has(a)) throw new Error(`alias ${a} of ${row.address} is a seat address`);
    if (owner.has(a)) throw new Error(`alias ${a} belongs to ${owner.get(a)} and ${row.address}`);
    owner.set(a, row.address);
  }
  return { version: 1, seats };
}

/** HAND-NAME-GENERAL — old name → current seat, from the registry rows' `aliases`. Pure. */
export function aliasMapOf(rows: readonly SeatRegistryEntry[]): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const row of rows) for (const a of row.aliases ?? []) out.set(a, row.address);
  return out;
}

let aliasMemo: { path: string; mtimeMs: number; map: ReadonlyMap<string, string> } | undefined;
/** The registry's alias map, re-read when the file changes · absent / invalid / unreadable = no aliases. */
export function registryAliasMap(path: string): ReadonlyMap<string, string> {
  let mtimeMs: number;
  try { mtimeMs = statSync(path).mtimeMs; } catch { return new Map(); }
  if (aliasMemo && aliasMemo.path === path && aliasMemo.mtimeMs === mtimeMs) return aliasMemo.map;
  const read = readSeatRegistry(path);
  const map = read.status === 'ready' ? aliasMapOf(read.registry.seats) : new Map<string, string>();
  aliasMemo = { path, mtimeMs, map };
  return map;
}

export function readSeatRegistry(path: string, contents?: string): SeatRegistryRead {
  if (contents === undefined) {
    try { contents = readRegistryFile(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'absent' };
      return { status: 'invalid', reason: error instanceof Error ? error.message : String(error) };
    }
  }
  try { return { status: 'ready', registry: parseRegistry(JSON.parse(contents)) }; }
  catch (error) { return { status: 'invalid', reason: error instanceof Error ? error.message : String(error) }; }
}

export function seatRegistryPath(seatStateRoot: string): string {
  return join(seatStateRoot, 'seat-registry.json');
}

export function seatRegistryEntry(registry: SeatRegistry, address: string): SeatRegistryEntry | undefined {
  const key = address.trim().toUpperCase();
  return registry.seats.find(entry => entry.address === key);
}

// ── SEAT-INBOX B1-B — registry v2 view (protocol §2) ─────────────────────────
// v1 files stay valid. v2 names how a seat is delivered to, not how it is woken.
// Agent seats cannot declare delivery=none (the old wake=none dead address).

export type SeatRegistryRuntime = 'eln' | 'external-cli' | 'human';
export type SeatRegistryDelivery = 'queue' | 'adapter' | 'parked' | 'none';

export interface SeatRegistryEntryV2 {
  readonly address: string;
  readonly host: string;
  readonly runtime: SeatRegistryRuntime;
  readonly delivery: SeatRegistryDelivery;
  readonly session?: string;
  readonly replyBody: SeatRegistryReplyBody;
  readonly optIn: boolean;
  readonly authority?: OrgAuthority;
}

export interface SeatRegistryV2 { readonly version: 2; readonly seats: readonly SeatRegistryEntryV2[] }

const SESSION = /^[A-Za-z0-9_.:-]{1,128}$/;

function runtimeOf(value: unknown, index: number): SeatRegistryRuntime {
  if (value === 'eln' || value === 'external-cli' || value === 'human') return value;
  throw new Error(`seats[${index}].runtime is invalid`);
}

function deliveryOf(value: unknown, index: number): SeatRegistryDelivery {
  if (value === 'queue' || value === 'adapter' || value === 'parked' || value === 'none') return value;
  throw new Error(`seats[${index}].delivery is invalid`);
}

/** v1 wake column → v2 delivery. wake=none on an eln seat is queue, not a dead address.
 *  herdr/pty-inject inject, so they are adapter and keep the pane target as session.
 *  Any other wake (including a future no-inject value) stays eln/queue and must not invent an adapter session. */
export function normalizeSeatRegistryV1Entry(entry: SeatRegistryEntry): SeatRegistryEntryV2 {
  if (entry.wake === 'herdr' || entry.wake === 'pty-inject' || entry.wake === 'els' || entry.wake === 'tmux') {
    return {
      // A declared eln body keeps its pane as the adapter session (the 60s fallback knocks there) but is runtime eln.
      address: entry.address, host: entry.host, runtime: entry.runtime === 'eln' ? 'eln' : 'external-cli', delivery: 'adapter',
      ...(entry.target ? { session: entry.target } : {}), replyBody: entry.replyBody, optIn: entry.optIn, ...(entry.authority ? { authority: entry.authority } : {}),
    };
  }
  return { address: entry.address, host: entry.host, runtime: 'eln', delivery: 'queue', replyBody: entry.replyBody, optIn: entry.optIn, ...(entry.authority ? { authority: entry.authority } : {}) };
}

function parseV2Seat(value: unknown, index: number, seen: Set<string>): SeatRegistryEntryV2 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`seats[${index}] must be an object`);
  const entry = value as Record<string, unknown>;
  const address = typeof entry.address === 'string' ? entry.address.trim().toUpperCase() : '';
  const host = typeof entry.host === 'string' ? entry.host.trim() : '';
  if ('session' in entry && entry.session !== undefined && typeof entry.session !== 'string') {
    throw new Error(`seats[${index}].session must be a string`);
  }
  const session = typeof entry.session === 'string' ? entry.session.trim() : undefined;
  if (!ADDRESS.test(address)) throw new Error(`seats[${index}].address is invalid`);
  if (seen.has(address)) throw new Error(`duplicate address ${address}`);
  seen.add(address);
  if (!HOST.test(host) && host !== 'unknown') throw new Error(`seats[${index}].host is invalid`);
  const runtime = runtimeOf(entry.runtime, index);
  const delivery = deliveryOf(entry.delivery, index);
  if (entry.replyBody !== 'agent' && entry.replyBody !== 'none' && entry.replyBody !== 'rules') throw new Error(`seats[${index}].replyBody is invalid`);
  if (typeof entry.optIn !== 'boolean') throw new Error(`seats[${index}].optIn must be boolean`);
  if (session !== undefined && !SESSION.test(session) && !TARGET.test(session) && !ELS_TARGET.test(session)) throw new Error(`seats[${index}].session is invalid`);
  // Agent seats have no delivery=none. parked is only for a human reader.
  if (runtime !== 'human' && delivery === 'none') throw new Error(`seats[${index}]: agent seat cannot use delivery=none`);
  if (delivery === 'parked' && runtime !== 'human') throw new Error(`seats[${index}]: parked delivery requires runtime=human`);
  if (delivery === 'adapter' && !session) throw new Error(`seats[${index}].session is required for adapter delivery`);
  // queue is no-inject for an agent seat. Only adapter (needs a session) and parked/none (human) are special.
  if (runtime === 'eln' && delivery !== 'queue' && delivery !== 'adapter') throw new Error(`seats[${index}]: eln requires delivery=queue or adapter`);
  return {
    address, host, runtime, delivery, ...(session ? { session } : {}), replyBody: entry.replyBody, optIn: entry.optIn, ...seatAuthority(entry.authority, index),
  };
}

function parseRegistryV2(raw: Record<string, unknown>): SeatRegistryV2 {
  if (!Array.isArray(raw.seats)) throw new Error('expected version 2 and seats array');
  const seen = new Set<string>();
  return { version: 2, seats: raw.seats.map((value, index) => parseV2Seat(value, index, seen)) };
}

/** Read v1 or v2 and always return the v2 delivery view. v1 wake=none becomes eln/queue. */
export function readSeatRegistryV2(path: string, contents?: string):
  | { readonly status: 'absent' }
  | { readonly status: 'invalid'; readonly reason: string }
  | { readonly status: 'ready'; readonly registry: SeatRegistryV2 } {
  if (contents === undefined) {
    try { contents = readRegistryFile(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'absent' };
      return { status: 'invalid', reason: error instanceof Error ? error.message : String(error) };
    }
  }
  try {
    const raw = JSON.parse(contents) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('expected an object');
    const row = raw as Record<string, unknown>;
    if (row.version === 1) {
      const v1 = parseRegistry(raw);
      return { status: 'ready', registry: { version: 2, seats: v1.seats.map(normalizeSeatRegistryV1Entry) } };
    }
    if (row.version === 2) return { status: 'ready', registry: parseRegistryV2(row) };
    throw new Error('expected version 1 or 2 and seats array');
  } catch (error) {
    return { status: 'invalid', reason: error instanceof Error ? error.message : String(error) };
  }
}

export function seatRegistryV2Entry(registry: SeatRegistryV2, address: string): SeatRegistryEntryV2 | undefined {
  const key = address.trim().toUpperCase();
  return registry.seats.find(entry => entry.address === key);
}

// ── HAND-TAB-ONE-CONTRACT 3/3 ⓑ — the registry follows the live els panes ─────────────────────────────
// S (11-29 measured): 0 of 30 els rows pointed at a live pane, 8 rows said runtime eln while the pane ran codex, ADMIN had
//    no row — nothing wrote seat-registry.json when a tab opened or closed (only the manual `eln msg address register`).
// A: one pure rule — the live els list (seat ⊕ address ⊕ kind) is the truth for local els / none rows, and for local herdr
//    rows of a seat that now has an els pane. Remote (tmux · remote host) rows are never touched.
//    · a live pane, row absent → added (wake els · opt-in only when `els seat` just opened it)
//    · a live pane, row elsewhere → rebound to the live pane (els → els keeps the seat's opt-in · other → off unless opened)
//    · a live pane whose kind names a runtime (eln · codex · claude) the row disagrees with → runtime follows the pane
//    · no live pane, local els row → unbound (wake none — an eln body still reads its own queue)
//    · a seat with two live panes → left as is (ambiguous)

export interface LiveSeatPane { readonly seat: string; readonly address: string; readonly kind?: string }
export interface SeatBindingChange {
  readonly seat: string;
  readonly change: 'added' | 'rebound' | 'unbound' | 'runtime' | 'ambiguous';
  readonly from?: string;
  readonly to?: string;
}

const LOCAL_ELS_ADDRESS = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const RUNTIME_OF_KIND: Readonly<Record<string, SeatAgentRuntime>> = { eln: 'eln', codex: 'codex', claude: 'claude-code', 'claude-code': 'claude-code' };

/** Pure: the registry rows after the live els panes are applied, and what changed. `opened` = seats `els seat`/`els up` just opened. */
export function reconcileElsBindings(rows: readonly SeatRegistryEntry[], live: readonly LiveSeatPane[], opened: ReadonlySet<string> = new Set()): { readonly seats: SeatRegistryEntry[]; readonly changes: SeatBindingChange[] } {
  const panes = new Map<string, LiveSeatPane[]>();
  // Only a local els address (ws/tab/pane) binds — a host-prefixed (federated) address is another host's pane.
  // HAND-NAME-GENERAL: a live tab still under its old name binds to the renamed row (the old name retires when that tab closes).
  const aliases = aliasMapOf(rows);
  for (const p of live) { const raw = p.seat.trim().toUpperCase(); const s = aliases.get(raw) ?? raw; if (s && LOCAL_ELS_ADDRESS.test(p.address)) panes.set(s, [...(panes.get(s) ?? []), p]); }
  const changes: SeatBindingChange[] = [];
  const out: SeatRegistryEntry[] = [];
  const seen = new Set<string>();
  const runtimeOf = (p: LiveSeatPane): SeatAgentRuntime | undefined => (p.kind ? RUNTIME_OF_KIND[p.kind] : undefined);
  for (const row of rows) {
    seen.add(row.address);
    const mine = panes.get(row.address) ?? [];
    const localEls = row.host === 'local' && (row.wake === 'els' || row.wake === 'none');
    const localHerdr = row.host === 'local' && row.wake === 'herdr';
    if (mine.length > 1) { changes.push({ seat: row.address, change: 'ambiguous' }); out.push(row); continue; }
    if (mine.length === 1 && (localEls || localHerdr || (row.host === 'unknown' && row.wake === 'none'))) {
      const pane = mine[0]!;
      const target = `els:${pane.address}`;
      let next: SeatRegistryEntry = row;
      if (row.wake !== 'els' || row.target !== target || row.host !== 'local') {
        const optIn = opened.has(row.address) ? true : row.wake === 'els' ? row.optIn : false;
        next = { ...row, host: 'local', target, wake: 'els', optIn };
        changes.push({ seat: row.address, change: 'rebound', ...(row.target ? { from: row.target } : {}), to: target });
      } else if (opened.has(row.address) && !row.optIn) next = { ...row, optIn: true };
      const runtime = runtimeOf(pane);
      if (runtime && runtime !== next.runtime) { changes.push({ seat: row.address, change: 'runtime', ...(next.runtime ? { from: next.runtime } : {}), to: runtime }); next = { ...next, runtime }; }
      out.push(next);
      continue;
    }
    if (mine.length === 0 && row.host === 'local' && row.wake === 'els') {
      const { target: _t, ...rest } = row;
      out.push({ ...rest, wake: 'none', optIn: false });
      changes.push({ seat: row.address, change: 'unbound', ...(row.target ? { from: row.target } : {}) });
      continue;
    }
    out.push(row);
  }
  for (const [seat, mine] of panes) {
    if (seen.has(seat) || !ADDRESS.test(seat)) continue;
    if (mine.length > 1) { changes.push({ seat, change: 'ambiguous' }); continue; }
    const pane = mine[0]!;
    const runtime = runtimeOf(pane);
    out.push({ address: seat, host: 'local', target: `els:${pane.address}`, wake: 'els', replyBody: 'agent', optIn: opened.has(seat), ...(runtime ? { runtime } : {}) });
    changes.push({ seat, change: 'added', to: `els:${pane.address}` });
  }
  return { seats: out.sort((a, b) => a.address.localeCompare(b.address)), changes };
}
