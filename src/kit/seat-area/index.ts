// kit/seat-area — SEAT-AREA-GUARD (0.3.39 P0 · Claude OP 11-28) — the ONE «may this seat be handed this cell?» reader
// (graphs/policies/seat-roles.yaml · first slice of YAML-SEAT-ROLES). Consumers: `eln seat assign` (the door every push
// path goes through — resource steward RO rows · 행정관 · OP direct · SeatAssign tool), OP's next-action planner, the hand
// steward (hints ⊕ claim-for), the space steward (R1 `fits`), the resource matching table and `eln work next`.
//
// S: 11-28 the hand pool listed MK and UX (coordinators under OP, ladder depth 3) as general hands, so every idle MK/UX pane
//    drew the top stalled P0 whatever it was — 40 assigns to MK in one day, four after the CEO made MK the docs-P0 owner.
// C: «judge hands are kingdom-only» was the only role rule (isJudgeHand); nothing said what a coordinator's area is.
// Q: who is a pool hand, and which cells fit a seat?
// A: seatTakesCell(seat, cell, policy) — pool: false = never handed a cell · areas present = only cells whose id matches
//    `areas.cells` OR whose known paths ALL sit in `areas.paths` (SEAT-AREA-GUARD-ALL-PATHS · one path in = not enough) · a cell with no area signal = general hands only · the seat's own cell always fits. The answer
//    carries the rule it matched («area match: path website/x ~ website/**») so the assignment mail can show it.
// 세 얼굴: 관측 = the rule string in every SEAT-ASSIGN mail ⊕ the `off-area` refusal code ⊕ `liveSeatRoles().error` ·
//          판단 근거 = rules only (globs over declared paths / ids · no LLM) · 수복과 인계 = a refused pair falls through to the
//          next hand (matching table · steward refusals) · an unreadable file = the pre-policy board, the error named.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { parseChecklistTargetPaths } from '../../release-loop/checklist-target-path-hint.js';

export type SeatKind = 'coordinator' | 'hand' | 'judge';
const KINDS: readonly SeatKind[] = ['coordinator', 'hand', 'judge'];
export type SeatModelUse = 'implementation' | 'review' | 'judge' | 'chat';
export const SEAT_MODEL_USES: readonly SeatModelUse[] = ['implementation', 'review', 'judge', 'chat'];

export interface SeatAreas { readonly paths: readonly string[]; readonly cells: readonly string[] }
/** HAND-TAB-ONE-CONTRACT — `scope` (the board the seat pulls from · its ✋ coordinator) is optional; absent = derived
 *  (kit/seat-area/contract.ts · the federation ladder). */
export interface SeatRule { readonly kind: SeatKind; readonly pool: boolean; readonly areas?: SeatAreas; readonly scope?: string;
  /** DSP-DISPATCHER (CEO 11-30 10:1x) — the els workspace the seat's own tab sits in when not its own name (TC → OP). */
  readonly homeWorkspace?: string;
  /** MODEL-PICK-USE-FROM-ROLE (Terra #40656 r2 ② FU) — declared model use from the seat-role ledger (no keyword grounding). */
  readonly use?: SeatModelUse;
  /** WORK-STIMULUS-PULL — optional per-area response thresholds (area → positive number, `*` = default for this seat). */
  readonly thresholds?: Readonly<Record<string, number>>;
  /** WORKSPACE-BY-NEED (대표 12-02 13:3x) — the work folder this seat needs: `worktree` = a lasting hand folder (<hands>/<SEAT>) ·
   *  `none` = no folder, its cwd is never moved. Absent = none: an identity alone (ELANOUS_TRACK) never makes a folder. */
  readonly workspace?: SeatWorkspace }
/** WORKSPACE-BY-NEED — what a seat declares it needs to work in (job kinds declare `none | scratch` in job-kinds.yaml). */
export type SeatWorkspace = 'worktree' | 'none';
export const SEAT_WORKSPACES: readonly SeatWorkspace[] = ['worktree', 'none'];
/** HAND-NAME-GENERAL — how a hand / judge seat is named: `<prefix>-<nn>` (digits wide) · `<prefix>-<n>`. */
export interface SeatNaming { readonly hand: { readonly prefix: string; readonly digits: number }; readonly judge: { readonly prefix: string } }
/** Where hands live: the coordinator whose els workspace every hand tab sits in. */
export interface SeatHands { readonly homeWorkspace: string }
/** REMOTE-HAND-HND-POOL — how a seat reads on the operator screens (display only · the id stays the identity). Templates over
 *  `{seat}` and `{host}`: a general hand here and on another host · any other seat on another host. */
export interface SeatDisplay { readonly hand: { readonly local: string; readonly remote: string }; readonly remoteSeat?: string }
export interface SeatRolesPolicy { readonly fallback: SeatRule; readonly seats: ReadonlyArray<{ readonly key: string; readonly rule: SeatRule }>; readonly naming?: SeatNaming; readonly hands?: SeatHands; readonly display?: SeatDisplay }

/** The board before this policy: every seat a pool hand with no areas (what the code did before seat-roles.yaml). */
export const legacySeatRoles = (): SeatRolesPolicy => ({ fallback: { kind: 'hand', pool: true }, seats: [] });

export const seatRolesPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'seat-roles.yaml');

const globList = (v: unknown, key: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) throw new Error(`seat-roles policy: ${key} must be a list of globs`);
  return (v as string[]).map((x) => x.trim());
};

const SEAT_ID = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const seatField = (v: unknown, key: string): string | undefined => {
  if (v === undefined) return undefined;
  const id = typeof v === 'string' ? v.trim().toUpperCase() : '';
  if (!SEAT_ID.test(id)) throw new Error(`seat-roles policy: ${key} must be a seat id`);
  return id;
};

/** HAND-TAB-ONE-CONTRACT — the optional contract fields of a rule (scope · home_workspace · use · thresholds). */
function contractFields(raw: Record<string, unknown>, key: string): Pick<SeatRule, 'scope' | 'homeWorkspace' | 'use' | 'thresholds' | 'workspace'> {
  const scope = seatField(raw.scope, `${key}.scope`);
  const homeWorkspace = seatField(raw.home_workspace, `${key}.home_workspace`);
  let use: SeatModelUse | undefined;
  if (raw.use !== undefined) {
    if (typeof raw.use !== 'string' || !SEAT_MODEL_USES.includes(raw.use as SeatModelUse)) {
      throw new Error(`seat-roles policy: ${key}.use must be one of ${SEAT_MODEL_USES.join(' · ')}`);
    }
    use = raw.use as SeatModelUse;
  }
  let thresholds: Record<string, number> | undefined;
  if (raw.thresholds !== undefined) {
    if (!raw.thresholds || typeof raw.thresholds !== 'object' || Array.isArray(raw.thresholds)) {
      throw new Error(`seat-roles policy: ${key}.thresholds must be a mapping of area → number > 0`);
    }
    thresholds = {};
    for (const [area, val] of Object.entries(raw.thresholds as Record<string, unknown>)) {
      const k = area.trim().toUpperCase();
      if (!k || typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
        throw new Error(`seat-roles policy: ${key}.thresholds.${area} must be a finite number > 0`);
      }
      thresholds[k] = val;
    }
  }
  if (raw.workspace !== undefined && !SEAT_WORKSPACES.includes(raw.workspace as SeatWorkspace)) {
    throw new Error(`seat-roles policy: ${key}.workspace must be one of ${SEAT_WORKSPACES.join(' · ')}`);
  }
  const workspace = raw.workspace as SeatWorkspace | undefined;
  return { ...(scope ? { scope } : {}), ...(homeWorkspace ? { homeWorkspace } : {}), ...(use ? { use } : {}), ...(thresholds ? { thresholds } : {}),
    ...(workspace ? { workspace } : {}) };
}

function parseRule(v: unknown, key: string): SeatRule {
  if (!v || typeof v !== 'object') throw new Error(`seat-roles policy: ${key} must be a mapping`);
  const raw = v as Record<string, unknown>;
  if (!KINDS.includes(raw.kind as SeatKind)) throw new Error(`seat-roles policy: ${key}.kind must be one of ${KINDS.join(' · ')}`);
  if (typeof raw.pool !== 'boolean') throw new Error(`seat-roles policy: ${key}.pool must be true or false`);
  const contract = contractFields(raw, key);
  if (raw.areas === undefined) return { kind: raw.kind as SeatKind, pool: raw.pool, ...contract };
  if (!raw.areas || typeof raw.areas !== 'object') throw new Error(`seat-roles policy: ${key}.areas must be a mapping`);
  const a = raw.areas as Record<string, unknown>;
  const areas = { paths: globList(a.paths, `${key}.areas.paths`), cells: globList(a.cells, `${key}.areas.cells`) };
  if (!areas.paths.length && !areas.cells.length) throw new Error(`seat-roles policy: ${key}.areas needs paths or cells (drop areas for «any cell»)`);
  return { kind: raw.kind as SeatKind, pool: raw.pool, areas, ...contract };
}

export function parseSeatRoles(text: string): SeatRolesPolicy {
  const raw = parse(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('seat-roles policy: not a mapping');
  if (raw.version !== 1) throw new Error('seat-roles policy: version must be 1');
  const seats = raw.seats ?? {};
  if (typeof seats !== 'object' || Array.isArray(seats)) throw new Error('seat-roles policy: seats must be a mapping');
  return {
    fallback: raw.default === undefined ? legacySeatRoles().fallback : parseRule(raw.default, 'default'),
    seats: Object.entries(seats as Record<string, unknown>).map(([key, rule]) => ({ key: key.trim().toUpperCase(), rule: parseRule(rule, `seats.${key}`) })),
    ...(raw.naming === undefined ? {} : { naming: parseNaming(raw.naming) }),
    ...(raw.hands === undefined ? {} : { hands: { homeWorkspace: seatField((raw.hands as Record<string, unknown> | null)?.home_workspace, 'hands.home_workspace') ?? (() => { throw new Error('seat-roles policy: hands.home_workspace must be a seat id'); })() } }),
    ...(raw.display === undefined ? {} : { display: parseDisplay(raw.display) }),
  };
}

/** A display template: one line ≤ 48 chars with `{seat}` · only `{seat}`/`{host}` placeholders · `{host}` only where `remote`. */
function template(v: unknown, key: string, remote: boolean): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 48 || /[\r\n\t]/u.test(v)) throw new Error(`seat-roles policy: display.${key} must be one short line`);
  const holes = [...v.matchAll(/\{([^}]*)\}/gu)].map((m) => m[1]);
  if (!holes.includes('seat') || holes.some((h) => h !== 'seat' && !(remote && h === 'host'))) throw new Error(`seat-roles policy: display.${key} takes {seat}${remote ? ' and {host}' : ''} only (and needs {seat})`);
  return v;
}

function parseDisplay(v: unknown): SeatDisplay {
  if (!v || typeof v !== 'object') throw new Error('seat-roles policy: display must be a mapping');
  const d = v as Record<string, Record<string, unknown> | undefined>;
  const remoteSeat = (d.seat as Record<string, unknown> | undefined)?.remote;
  return { hand: { local: template(d.hand?.local, 'hand.local', false), remote: template(d.hand?.remote, 'hand.remote', true) },
    ...(remoteSeat === undefined ? {} : { remoteSeat: template(remoteSeat, 'seat.remote', true) }) };
}

function parseNaming(v: unknown): SeatNaming {
  const n = (v ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const word = (x: unknown, key: string): string => {
    if (typeof x !== 'string' || !/^[A-Z][A-Z0-9]*$/u.test(x)) throw new Error(`seat-roles policy: naming.${key} must be an upper-case word`);
    return x;
  };
  const digits = n.hand?.digits;
  if (!Number.isInteger(digits) || (digits as number) < 1) throw new Error('seat-roles policy: naming.hand.digits must be a positive whole number');
  return { hand: { prefix: word(n.hand?.prefix, 'hand.prefix'), digits: digits as number }, judge: { prefix: word(n.judge?.prefix, 'judge.prefix') } };
}

export function loadSeatRoles(path = seatRolesPath()): SeatRolesPolicy {
  if (!existsSync(path)) throw new Error(`seat-roles policy missing: ${path}`);
  return parseSeatRoles(readFileSync(path, 'utf8'));
}

let cached: { policy: SeatRolesPolicy; source: 'yaml' | 'legacy'; error?: string } | undefined;
/** The live read (once per process): the shipped file, else the pre-policy board with the error named. */
export function liveSeatRoles(): { policy: SeatRolesPolicy; source: 'yaml' | 'legacy'; error?: string } {
  if (cached) return cached;
  try { cached = { policy: loadSeatRoles(), source: 'yaml' }; } catch (error) { cached = { policy: legacySeatRoles(), source: 'legacy', error: String(error).slice(0, 200) }; }
  return cached;
}

// ── pure rules ─────────────────────────────────────────────────────────────────────────────────

const escape = (s: string): string => s.replace(/[.+^${}()|[\]\\]/gu, '\\$&');
/** `**` = any depth · `*` = within one segment (for ids: any run) · `?` = one char. `x/**` also matches `x` itself. */
export function globMatch(glob: string, value: string, opts: { segments?: boolean } = {}): boolean {
  const seg = opts.segments !== false;
  const g = glob.trim();
  const v = value.trim().replace(/\/+$/u, '');
  if (!g || !v) return false;
  if (g.endsWith('/**') && v === g.slice(0, -3)) return true;
  const re = g.split('**').map((part) => part.split('*').map((p) => p.split('?').map(escape).join(seg ? '[^/]' : '.')).join(seg ? '[^/]*' : '.*')).join('.*');
  return new RegExp(`^${re}$`, seg ? 'u' : 'iu').test(v);
}

/** The rule of a seat: exact id → the longest matching glob key → the policy default. */
export function seatRuleOf(seat: string, policy: SeatRolesPolicy): { readonly key: string; readonly rule: SeatRule } {
  const id = seat.trim().toUpperCase();
  const exact = policy.seats.find((s) => s.key === id);
  if (exact) return exact;
  const glob = policy.seats.filter((s) => s.key.includes('*') && globMatch(s.key, id, { segments: false })).sort((a, b) => b.key.length - a.key.length)[0];
  return glob ?? { key: 'default', rule: policy.fallback };
}

// Pool eligibility controls assignments. Even a coordinator eligible for assignments never runs as a hand.
export function isSeatCoordinator(seat: string, policy = liveSeatRoles().policy): boolean {
  return seatRuleOf(seat, policy).rule.kind === 'coordinator';
}

/** Pool hand = a seat the planner / stewards / work next may hand cells to (judges: the maker ≠ judge rules decide). */
export const isPoolSeat = (seat: string, policy: SeatRolesPolicy): boolean => seatRuleOf(seat, policy).rule.pool;

/** MODEL-PICK-USE-FROM-ROLE (Terra #40656 r2 ② FU): derive a seat's model use purely from the seat-role ledger fact
 *  (explicit `use` field on the matched rule, else `judge` when `kind: judge`, else `implementation`). No keyword grounding. */
export function seatUseOf(seatRaw: string, policy: SeatRolesPolicy): SeatModelUse {
  const seat = canonicalOr(seatRaw.trim().toUpperCase());
  const { rule } = seatRuleOf(seat, policy);
  if (rule.use) return rule.use;
  return rule.kind === 'judge' ? 'judge' : 'implementation';
}

/** WORKSPACE-BY-NEED: the work folder a seat declares (`workspace` on its matched rule) — absent = none. Pure (no alias lookup — it runs on every spawn). */
export function seatWorkspaceOf(seatRaw: string, policy: SeatRolesPolicy): SeatWorkspace {
  return seatRuleOf(seatRaw.trim().toUpperCase(), policy).rule.workspace ?? 'none';
}

/** Live read of seatWorkspaceOf — an unreadable seat-roles.yaml = none (no folder is made · no cwd is moved · never a stop). */
export function liveSeatWorkspace(seat: string): SeatWorkspace {
  const live = liveSeatRoles();
  if (live.source !== 'yaml') return 'none';
  try { return seatWorkspaceOf(seat, live.policy); } catch { return 'none'; }
}

/** Live seat model use from graphs/policies/seat-roles.yaml (fail-open to implementation when unreadable). */
export function liveSeatUse(seat: string): SeatModelUse {
  try { return seatUseOf(seat, liveSeatRoles().policy); } catch { return 'implementation'; }
}

export interface AreaCell {
  readonly id: string;
  readonly title?: string;
  readonly owner?: string;
  readonly body?: string;
  readonly doneCriterion?: string;
  /** Target paths the caller already parsed (DSP) — merged with what the text declares. */
  readonly paths?: readonly string[];
}

// A repo-relative path token: a top-level segment ⊕ «/» (website/ · release/next.md · src/els/x.ts).
const PATH_TOKEN = /(?:^|[\s`'"(«])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]*)/gu;

/** A free-text token is a repo path only by its shape: a file (`…/x.ts` · `…/0.3.37.md`), a directory (`website/`) or three+
 *  segments, the first with a letter — never `origin/main` · `3/3` · `and/or` (SEAT-AREA-GUARD-ALL-PATHS: every known path
 *  must fit, so prose noise must not count as a path). Labelled «대상 경로:» paths always count. */
export function looksLikeRepoPath(token: string): boolean {
  const segs = token.replace(/\/+$/u, '').split('/').filter(Boolean);
  if (!segs.length || !/[A-Za-z]/u.test(segs[0]!)) return false;
  if (token.endsWith('/')) return true;
  return segs.length >= 3 || (segs.length === 2 && /\.[A-Za-z][A-Za-z0-9]*$/u.test(segs[1]!));
}

/** The cell's area signals: the «대상 경로:» line of title/body ⊕ repo-looking paths in title/body/done-when ⊕ given paths.
 *  A labelled fragment may run on into prose («대상 경로: src/tui/entry.ts — 큐 항목별 …»): its first token is the path. */
export function cellAreaPaths(cell: AreaCell): string[] {
  const out = new Set<string>(cell.paths ?? []);
  for (const text of [cell.title ?? '', cell.body ?? '']) { try { for (const p of parseChecklistTargetPaths(text)) if (p.trim()) out.add(p); } catch { /* no label */ } }
  for (const text of [cell.title ?? '', cell.body ?? '', cell.doneCriterion ?? '']) for (const m of text.matchAll(PATH_TOKEN)) { const t = m[1]!.replace(/[.,;:)»]+$/u, ''); if (looksLikeRepoPath(t)) out.add(t); }
  return [...new Set([...out].map((p) => (p.trim().split(/\s+/u)[0] ?? '').replace(/^`+|`+$/gu, '').replace(/^\.\//u, '').replace(/\/+$/u, '')))].filter((p) => p.length > 1 && !p.includes('..') && !p.startsWith('/') && !/^https?:/iu.test(p));
}

/** A board row as the area rule sees it — labelled target `paths` ⊕ every named repo path (`areaPaths`) — so a door that
 *  carries its cells in a slim shape (DSP) sees what `eln seat assign` sees (SEAT-AREA-GUARD-ALL-PATHS). */
export function areaCellOf(c: { readonly id: string; readonly title?: string; readonly owner?: string; readonly paths?: readonly string[]; readonly areaPaths?: readonly string[] }): AreaCell {
  return { id: c.id, ...(c.title !== undefined ? { title: c.title } : {}), ...(c.owner ? { owner: c.owner } : {}), paths: [...new Set([...(c.paths ?? []), ...(c.areaPaths ?? [])])] };
}

/** ok ⊕ `area` = the seat fits BY ITS AREA (owner · id namespace · path) — preferred over a general hand for the same cell. */
export type AreaFit = { readonly ok: true; readonly rule: string; readonly area: boolean } | { readonly ok: false; readonly code: 'not-pool' | 'off-area' | 'no-area'; readonly reason: string };

/** May `seat` be handed `cell`? The answer names the rule (ok) or why not (refusal). Pure. */
const canonicalOr = (raw: string): string => { if (!raw) return raw; try { return (require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js')).canonicalSeatId(raw); } catch { return raw; } };

export function seatTakesCell(seatRaw: string, cell: AreaCell, policy: SeatRolesPolicy): AreaFit {
  const seat = canonicalOr(seatRaw.trim().toUpperCase());
  const { key, rule } = seatRuleOf(seat, policy);
  const rawOwner = (cell.owner ?? '').trim().split(/[/:\s]/u)[0]?.toUpperCase() ?? '';
  // HAND-NAME-GENERAL — a cell held under the seat's old name (registry alias) is still its own.
  const owner = canonicalOr(rawOwner);
  if (owner && owner === seat) return { ok: true, rule: `owner (${seat} holds ${cell.id})`, area: true };
  if (rule.kind === 'judge') return { ok: true, rule: `judge seat (${key}) — maker ≠ judge rules decide`, area: false };
  if (!rule.pool) return { ok: false, code: 'not-pool', reason: `${seat} is a ${rule.kind} seat outside the hand pool (seat-roles.yaml ${key}: pool false)` };
  if (!rule.areas) return { ok: true, rule: key === 'default' || rule.kind === 'hand' ? 'pool hand (any area)' : `${key} ${rule.kind} (any area)`, area: false };
  const idGlob = rule.areas.cells.find((g) => globMatch(g, cell.id.toUpperCase(), { segments: false }));
  if (idGlob) return { ok: true, rule: `cell ${cell.id} ~ ${idGlob}`, area: true };
  const paths = cellAreaPaths(cell);
  if (!paths.length) return { ok: false, code: 'no-area', reason: `${cell.id} declares no target path and no ${seat} id namespace — general hands only (seat-roles.yaml ${key} areas)` };
  // SEAT-AREA-GUARD-ALL-PATHS (11-29): EVERY known path must sit inside the areas — one docs path in a code cell's body
  // (RELEASE-GRAPH-POSTPUB-SOFTFAILS-0337 · «release/public/내부 문서 `0.3.37`» beside integrations/… code) is not MK's cell.
  const matched = paths.map((p) => ({ p, g: rule.areas!.paths.find((glob) => globMatch(glob, p)) }));
  const outside = matched.filter((m) => !m.g).map((m) => m.p);
  if (!outside.length) {
    const shown = matched.slice(0, 3).map((m) => `${m.p} ~ ${m.g}`).join(' · ');
    return { ok: true, rule: paths.length === 1 ? `path ${shown}` : `all ${paths.length} paths ${shown}${paths.length > 3 ? ' · …' : ''}`, area: true };
  }
  const inside = paths.length - outside.length;
  return { ok: false, code: 'off-area', reason: `${cell.id} paths ${outside.slice(0, 3).join(' · ')}${outside.length > 3 ? ` (+${outside.length - 3})` : ''} are outside ${seat}'s areas${inside ? ` (${inside} of ${paths.length} inside — every path must fit)` : ''} (seat-roles.yaml ${key})` };
}

/** The live predicate (shipped policy, else the pre-policy board where every seat fits). Never throws. */
export function liveSeatFit(): (seat: string, cell: AreaCell) => AreaFit {
  const { policy } = liveSeatRoles();
  return (seat, cell) => { try { return seatTakesCell(seat, cell, policy); } catch { return { ok: true, rule: 'seat-roles unreadable (pre-policy board)', area: false }; } };
}

/**
 * The one pairing rule every pusher shares: for this cell, the first candidate (callers pass them longest-idle first) that
 * fits BY ITS AREA, else the first that fits at all, else -1. A specialist (MK on a docs cell · UX on a surface cell) is
 * not left idle while a general hand takes the only work it may do. `fit` absent = the first candidate (pre-policy).
 */
export function pickByArea<T>(candidates: readonly T[], seatOf: (c: T) => string, fit?: (seat: string) => { readonly ok: boolean; readonly area?: boolean }): number {
  if (!fit) return candidates.length ? 0 : -1;
  let general = -1;
  for (let i = 0; i < candidates.length; i++) {
    let f: { readonly ok: boolean; readonly area?: boolean };
    try { f = fit(seatOf(candidates[i]!)); } catch { f = { ok: true }; }
    if (!f.ok) continue;
    if (f.area) return i;
    if (general < 0) general = i;
  }
  return general;
}

/** HAND-TAB-ONE-CONTRACT ⓐ — the contract's ladder declarations (msg/hand-raise-ladder.ts buildFederationLadder `declared`):
 *  a seat-roles row of kind coordinator, or one whose scope is itself (JUD under JUD*), is a coordinator; a declared scope
 *  naming another seat is the hand's coordinator. A `default` rule declares nothing. */
export function declaredSeatsOf(policy: SeatRolesPolicy): { coordinator(seat: string): boolean; scopeOf(seat: string): string | undefined } {
  return {
    coordinator: (raw) => { const seat = raw.trim().toUpperCase(); const { key, rule } = seatRuleOf(seat, policy); return key !== 'default' && (rule.kind === 'coordinator' || rule.scope === seat); },
    scopeOf: (raw) => { const seat = raw.trim().toUpperCase(); const { key, rule } = seatRuleOf(seat, policy); return key !== 'default' && rule.scope && rule.scope !== seat ? rule.scope : undefined; },
  };
}
