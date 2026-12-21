// kit/mail-door · reader registry — «does a body read this address, and if not, who owns its mail?» (MAIL-READER-REGISTRY-ONE · CEO 12-12 15:4x).
//
// S: 24h 12-11→12 — 1,019 mails went to 13 addresses nobody reads (LAND-GRAPH · CEO · CLAUDE-OP · ORCHESTRATOR · GRAPH-TRIGGER …),
//    100 % unread. The incident ladder's eln_op rung and the steward's decision exceptions were among them.
// C: «who reads this address» had four canons (liaison-map answerable · fed-analyst not_dormant · HAND_CEO_COPY_TO ·
//    WAIT_HQ_COPY_TO) plus hand-routes dormant.routes, which only the sender entrances applied. Automatic doors (86 %) passed
//    the store with no verdict at all.
// A: ONE registry built from three data sources — graphs/policies/mail-readers.yaml `no_reader` ⊕ liaison-map actors with
//    `answerable: false` (owner = `up`) ⊕ hand-routes.yaml `dormant.routes` (a live probe wins) — read by MsgStore.post() for
//    every door and by the literal sites (fed-analyst · ✋ ladder copy · wait contract · incident eln_op rung).
//    The verdict is pure: pass · forward (a turn's mail, ✋, P0+, crown → a real mail to the owner) · hold (machine mail → the
//    owner's held-ledger row ⊕ one owner digest line). Nothing is refused, nothing is lost.
// 세 얼굴: 관측 = msg_reader_held rows ⊕ the owner digest line ⊕ debug.log('msg','msg.reader.*') · 판단 근거 = the registry row
// (source · why) · 수복과 인계 = the owner reads the digest; a revived seat (probe: true row) gets its mail directly again.
import { organId } from '../../loop-agent/organ-id.js';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const MAIL_READERS_FILE = join(import.meta.dir, '../../../graphs/policies/mail-readers.yaml');
/** Ref on mail a reader-less machine address sends: where an answer to it goes. */
export const REPLY_OWNER_REF = 'reply-owner:';
/** Ref on an owner digest line: the address whose held mail it folds. */
export const READER_DIGEST_REF = 'reader-digest:';

export type ReaderSource = 'policy' | 'liaison' | 'dormant' | 'deputy';
export interface ReaderRow {
  readonly address: string;
  readonly owner: string;
  readonly why: string;
  readonly source: ReaderSource;
  /** A seat address: a live tab / session (the wake resolver) means it reads its mail again. */
  readonly probe: boolean;
}
export interface ReaderRegistry {
  readonly rows: ReadonlyMap<string, ReaderRow>;
  /** Liaison actors that answer (answerable true | budget) — the known readers. */
  readonly readers: ReadonlySet<string>;
  /** Liaison actors of kind loop / service — a mail they send is machine mail. */
  readonly machineActors: ReadonlySet<string>;
  readonly digestWindowMs: number;
  /** Body prefixes that mark urgent mail (policy `urgent_body_prefixes` · the first characters only). */
  readonly urgentBodyPrefixes: readonly string[];
  readonly problems: readonly string[];
}

export interface ReaderPost {
  readonly from: string;
  readonly to: string;
  /** Only its first characters are read, against the policy's urgent prefixes. */
  readonly body?: string | null;
  /** The automatic door that posted it (undefined = a turn). */
  readonly door?: string | null;
  readonly priority?: number | null;
  readonly crownDirective?: string | null;
  readonly refs?: readonly string[] | null;
  /** A first-class mail by the first-class lane policy (graphs/policies/first-class-decision-lane.yaml · computed by the store). */
  readonly urgent?: boolean;
}
export type ReaderVerdict =
  | { readonly action: 'pass' }
  | { readonly action: 'forward'; readonly to: string; readonly row: ReaderRow; readonly why: 'turn' | 'signal' }
  | { readonly action: 'hold'; readonly owner: string; readonly row: ReaderRow; readonly digest: boolean };

const up = (v: unknown): string => (typeof v === 'string' ? organId(v) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const ADDRESS = /^[A-Z][A-Z0-9._-]{0,63}$/u;

function mailRouteWindowMs(): number {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('../mail-route/policy.js') as typeof import('../mail-route/policy.js')).readMailRoutePolicy().windowMs;
}

export interface ReaderSources {
  /** graphs/policies/mail-readers.yaml (parsed). */
  readonly policy: unknown;
  /** liaison-map actors: address → { answerable, up, kind }. */
  readonly actors: ReadonlyMap<string, { readonly answerable: boolean | 'budget'; readonly up: string | null; readonly kind: string; readonly deputy?: string | null }>;
  /** hand-routes.yaml dormant.routes. */
  readonly dormantRoutes: Readonly<Record<string, string>>;
}

/** Pure: the registry from its three sources. Precedence = policy row ⊕ dormant route ⊕ liaison answerable:false (first wins). */
export function readerRegistryFrom(s: ReaderSources): ReaderRegistry {
  const problems: string[] = [];
  const p = obj(s.policy);
  if (s.policy !== null && s.policy !== undefined && p.schema !== 'mail-readers/1') problems.push('schema must be mail-readers/1');
  const windowMin = obj(p.digest).window_min;
  // A table without its own window folds on the mail-route policy window (kit/mail-route/policy · the OP digest's) — no number here.
  const digestWindowMs = typeof windowMin === 'number' && windowMin > 0 ? windowMin * 60_000 : mailRouteWindowMs();
  const rows = new Map<string, ReaderRow>();
  for (const [key, value] of Object.entries(obj(p.no_reader))) {
    const address = up(key); const r = obj(value); const owner = up(r.owner);
    const why = typeof r.why === 'string' ? r.why.trim() : '';
    if (!ADDRESS.test(address) || !ADDRESS.test(owner) || owner === address || !why) { problems.push(`no_reader.${key}: needs owner (another address) and why`); continue; }
    rows.set(address, { address, owner, why, source: 'policy', probe: r.probe === true });
  }
  for (const [from, to] of Object.entries(s.dormantRoutes)) {
    const address = up(from); const owner = up(to);
    if (rows.has(address) || !ADDRESS.test(address) || !ADDRESS.test(owner) || owner === address) continue;
    rows.set(address, { address, owner, why: `hand-routes dormant.routes ${address} → ${owner}`, source: 'dormant', probe: true });
  }
  // TC-ORG-REPARENT (대표 12-17 «TC 몸 무응답이면 COS 로 상향 흘림» · TC-SUPER-ELAN §4.9 R1): an address listed in `deputy_when_silent`
  // is read by its own body while that body lives (probe: true — the store's probe asks the loop body's last tick) · silent →
  // its liaison-map `deputy` owns the mail (forward / hold ⊕ digest). Who = liaison-map deputy (one source) · which = this list.
  const silentList = Array.isArray(p.deputy_when_silent) ? p.deputy_when_silent.map(up).filter(Boolean) : [];
  for (const address of silentList) {
    const deputy = up(s.actors.get(address)?.deputy ?? '');
    if (!s.actors.has(address)) { if (s.actors.size > 0) problems.push(`deputy_when_silent.${address}: not a liaison-map actor`); continue; }
    if (!deputy || deputy === address || !ADDRESS.test(deputy)) { problems.push(`deputy_when_silent.${address}: liaison-map declares no deputy (another address)`); continue; }
    if (rows.has(address)) continue;
    rows.set(address, { address, owner: deputy, why: `liaison-map deputy ${deputy} — ${address} 몸이 응답 없을 때만(살아 있으면 직접 배달 · deputy_when_silent)`, source: 'deputy', probe: true });
  }
  const readers = new Set<string>();
  const machineActors = new Set<string>();
  for (const [address, a] of s.actors) {
    if (a.kind === 'loop' || a.kind === 'service') machineActors.add(address);
    if (a.answerable === false) {
      if (!rows.has(address) && a.up && a.up !== address) rows.set(address, { address, owner: a.up, why: `liaison-map answerable false → up ${a.up}`, source: 'liaison', probe: false });
    } else if (!rows.has(address)) readers.add(address);
  }
  for (const row of rows.values()) if (row.source === 'policy' && s.actors.size > 0 && !s.actors.has(row.owner)) problems.push(`no_reader.${row.address}: owner ${row.owner} is not a liaison-map actor`);
  const urgentBodyPrefixes = Array.isArray(p.urgent_body_prefixes) ? p.urgent_body_prefixes.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : [];
  return { rows, readers, machineActors, digestWindowMs, urgentBodyPrefixes, problems };
}

/** The owner a reader-less address's mail reaches — follows owner rows (an owner without a reader) to the first reader. */
export function ownerOf(reg: ReaderRegistry, address: string, isLive?: (address: string) => boolean): string | null {
  let cur = up(address);
  const seen = new Set<string>();
  let row = reg.rows.get(cur);
  if (!row || (row.probe && isLive?.(cur) === true)) return null;
  while (row && !seen.has(cur)) {
    seen.add(cur);
    cur = row.owner;
    row = reg.rows.get(cur);
    if (row && row.probe && isLive?.(cur) === true) break;
  }
  return seen.has(cur) ? null : cur;
}

/** The address a sender should name instead of `address` (itself when a body reads it). For the literal sites. */
export function deliverableAddress(address: string, reg: ReaderRegistry = readReaderRegistry(), isLive?: (address: string) => boolean): string {
  return ownerOf(reg, address, isLive) ?? up(address);
}

/**
 * The address a copy / climb to `address` really goes to, sent by `from`: the registry owner — and when that owner IS the sender
 * (OP silent → its own CEO-lane copy), the HQ next rung (hand-routes.yaml `hqNext` · COS). For the ✋ ladder · wait contract copies.
 */
export function copyAddressFor(address: string, from: string, reg: ReaderRegistry = readReaderRegistry()): string {
  const to = deliverableAddress(address, reg);
  if (to !== up(from)) return to;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const next = (require('../mail-route/hand-routes.js') as typeof import('../mail-route/hand-routes.js')).readHandRoutes().hqNext;
    return next && next !== to ? next : to;
  } catch { return to; }
}

/** «Does a body read this address?» — false only for a registry row (a live probe on a seat row says yes). */
export function readsMail(reg: ReaderRegistry, address: string, isLive?: (address: string) => boolean): boolean {
  return ownerOf(reg, address, isLive) === null;
}

const isHandMail = (refs: readonly string[]): boolean => refs.some((r) => r.startsWith('block:')) && refs.some((r) => r.startsWith('reason:'));

/** A machine sender: an automatic door posted it · a loop/service actor · a reader-less machine address (LAND-GRAPH …). */
export function isMachinePost(reg: ReaderRegistry, p: Pick<ReaderPost, 'from' | 'door'>): boolean {
  const from = up(p.from);
  const row = reg.rows.get(from);
  return Boolean(p.door) || reg.machineActors.has(from) || (row !== undefined && !row.probe && row.source !== 'liaison');
}

/** Pure: what the store does with one post. ALL · group: · a body that reads the address → pass. */
export function readerVerdict(reg: ReaderRegistry, p: ReaderPost, isLive?: (address: string) => boolean): ReaderVerdict {
  const to = up(p.to);
  if (!to || to === 'ALL' || to.startsWith('GROUP:') || to.startsWith('@')) return { action: 'pass' };
  const owner = ownerOf(reg, to, isLive);
  if (owner === null) return { action: 'pass' };
  const row = reg.rows.get(to)!;
  const refs = p.refs ?? [];
  // urgent = the one first-class canon (kit/first-class-lane) ⊕ crown ⊕ P0+ ⊕ ✋ — structured fields only, never the body
  const lead = (p.body ?? '').trimStart();
  const signal = p.urgent === true || Boolean(p.crownDirective?.trim()) || (p.priority ?? 0) >= 1 || isHandMail(refs)
    || reg.urgentBodyPrefixes.some((x) => lead.startsWith(x));
  if (signal) return { action: 'forward', to: owner, row, why: 'signal' };
  if (!isMachinePost(reg, p)) return { action: 'forward', to: owner, row, why: 'turn' };
  // Even the owner's own mail to its reader-less alias gets the digest line (observed · handed over · nothing silent).
  return { action: 'hold', owner, row, digest: true };
}

/** The digest line a held mail folds into (one per owner · address · window). */
export function readerDigestBody(row: ReaderRow, sample: { from: string; body: string }): string {
  const first = sample.body.replace(/\s+/gu, ' ').slice(0, 140);
  return `[읽는 몸 없음 · ${row.address} → 주인 ${row.owner}] ${row.address} 앞 기계 우편을 주인 원장에 보관했다(우편 행 아님 · 유실 0) — 첫 줄: ${sample.from}: ${first} · 전체 = eln msg held --owner ${row.owner} · 근거: ${row.why}`;
}

// ── live loader (cached by file mtimes · fail-open: an unreadable source is an empty one) ─────────────────────────────

const mtime = (file: string): number | null => { try { return statSync(file).mtimeMs; } catch { return null; } };
let cache: { stamp: string; reg: ReaderRegistry } | null = null;

/** The registry in force: mail-readers.yaml ⊕ liaison-map ⊕ hand-routes dormant.routes. Never throws. */
export function readReaderRegistry(policyFile: string = MAIL_READERS_FILE): ReaderRegistry {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const liaison = require('../liaison/index.js') as typeof import('../liaison/index.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const routes = require('../mail-route/hand-routes.js') as typeof import('../mail-route/hand-routes.js');
  const stamp = [policyFile, liaison.LIAISON_MAP_PATH, routes.BUILTIN_HAND_ROUTES_FILE, routes.handRoutesOverrideFile()].map((f) => `${f}@${mtime(f)}`).join('|');
  if (cache && cache.stamp === stamp) return cache.reg;
  let policy: unknown = null;
  try { policy = parseYaml(readFileSync(policyFile, 'utf8')); } catch { policy = null; }
  const map = liaison.loadLiaisonMap();
  const actors = new Map<string, { answerable: boolean | 'budget'; up: string | null; kind: string; deputy: string | null }>();
  for (const [k, a] of map?.actors ?? []) actors.set(k, { answerable: a.answerable, up: a.up, kind: a.kind, deputy: a.deputy ?? null });
  let dormantRoutes: Readonly<Record<string, string>> = {};
  try { dormantRoutes = routes.readHandRoutes().dormant.routes; } catch { dormantRoutes = {}; }
  const reg = readerRegistryFrom({ policy, actors, dormantRoutes });
  cache = { stamp, reg };
  return reg;
}
export function resetReaderRegistryCacheForTest(): void { cache = null; }
