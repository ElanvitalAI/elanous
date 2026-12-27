// LOOP-AGENT-SPACE · LOOP-TAB-PARITY (대표 11-30 08:2x «임시 셸 스크립트가 아닌 방법으로 공식화해서 루프 에이전트 특정 멤버십을 볼 수
// 있는 기능»).
//
// S: COS's activity was a temporary tab in the OP space (seat-state/OP/tools/cos-view.sh — a 30 s `clear` loop over
//    `eln loop agent steward-mail` ⊕ `eln msg list --from COS`). `els ls` listed no loop agent; no space «owned» one.
// C: a loop agent already has every fact a view needs — its agent.yaml (identity · L0 by duty · wake cadence · KPIs), its home
//    <stateRoot>/loop-agents/<id>/ (state · cases · lessons · knowhow) and its mail address (unread to it · sent by it). What was
//    missing: WHERE it belongs (membership) and ONE reader both the view tab and `els ls` share.
// A: agent.yaml `space:` (src/kit/supervisor-index/owners.ts loopMembership — the one membership reader · default = the L0 seat's
//    space) ⊕ this module: collectLoopView (one snapshot: status · liveness · KPI · recent actions · unread · sent · lessons) ·
//    loopElsRows (the `els ls` kind=loop rows) · planLoopViewTabs (the view tabs `els loop open` recorded, reopened after a
//    restart by the loop-tabs reconciler). The numbers (stalled after N cadences · rows) are graphs/policies/loop-view.yaml.
//
// 세 얼굴: 관측 = `eln loop view <agent|address>` (live tab · `--once` · `--json`) ⊕ `els ls` loops[] / 판단 근거 = the tick age vs
//   the agent's own wake cadence × stale_after_cadences («멈춤») · level off = «꺼짐» / 수복과 인계 = a stalled row names its L0 seat
//   (the escalation is the trigger registry's · guardian heartbeat) · an unreadable source is «모름», never a false 0.
import { existsSync, readFileSync, writeFileSync, mkdirSync, realpathSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { kpiLine, loadCard, type AgentCard } from '../card.js';
import { agentHome, fileAgentMemory } from '../memory.js';
import { lintAgentDir, type CompiledAgent } from './agent-yaml.js';
import { listedRow } from './listed.js';
import { findAgent, loopMembership, readAgents, type AgentDecl, type LoopMember } from '../../kit/supervisor-index/owners.js';
import { DEFAULT_ORG, type OrgMap } from '../../org/org-map.js';
import { nextRuns } from '../../domains/next-runs.js';
import type { MsgStore } from '../../msg/msg-store.js';
import type { SeatState } from '../../agent-events/protocol.js';
import type { PaneSeatStatus } from '../../els/seat-status.js';

// ── policy (graphs/policies/loop-view.yaml) ──────────────────────────────────────────────────────────────────────────

export interface LoopViewPolicy {
  readonly staleAfterCadences: number; readonly defaultCadenceMin: number; readonly recentRows: number; readonly mailRows: number;
  readonly lessonRows: number; readonly debounceMs: number; readonly ageRedrawSec: number;
}
const POLICY_FIELDS: ReadonlyArray<readonly [keyof LoopViewPolicy, string]> = [
  ['staleAfterCadences', 'stale_after_cadences'], ['defaultCadenceMin', 'default_cadence_min'], ['recentRows', 'recent_rows'], ['mailRows', 'mail_rows'],
  ['lessonRows', 'lesson_rows'], ['debounceMs', 'debounce_ms'], ['ageRedrawSec', 'age_redraw_sec'],
];

/** Parse the pack; a missing / non-positive number throws naming the field (no silent default). */
export function parseLoopViewPolicy(text: string): LoopViewPolicy {
  const raw = parse(text) as { version?: unknown; view?: Record<string, unknown> } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('loop-view policy: version must be 1');
  const v = raw.view ?? {};
  const out: Record<string, number> = {};
  for (const [key, field] of POLICY_FIELDS) {
    const n = v[field];
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw new Error(`loop-view policy: view.${field} must be a positive number`);
    out[key] = n;
  }
  return out as unknown as LoopViewPolicy;
}
export const loopViewPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'loop-view.yaml');
export function loadLoopViewPolicy(path = loopViewPolicyPath()): LoopViewPolicy {
  if (!existsSync(path)) throw new Error(`loop-view policy missing: ${path}`);
  return parseLoopViewPolicy(readFileSync(path, 'utf8'));
}

// ── mail (unread to the agent · sent by it) ──────────────────────────────────────────────────────────────────────────

export interface LoopMailRow { readonly id: number; readonly at: string; readonly peer: string; readonly kind: string | null; readonly body: string }
export interface LoopMailPort {
  /** Unread (unacked past the cursor) mail to any of `addresses` — count ⊕ the newest `max` rows (null = the ledger is unreadable). */
  unread(addresses: readonly string[], max: number): { count: number; rows: LoopMailRow[] } | null;
  /** The newest `max` mails sent by any of `addresses` (null = unreadable). */
  sent(addresses: readonly string[], max: number): LoopMailRow[] | null;
}

/** The port over a msg store (read-only use: list · one SELECT by sender — no cursor or ack moves). */
export function storeMailPort(store: MsgStore): LoopMailPort {
  const { canonicalMessageAddress, unreadArmsOn } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
  return {
    unread(addresses, max) {
      try {
        const rows: LoopMailRow[] = [];
        let count = 0;
        for (const a of addresses) {
          // the count is the ledger's own unread arms (the same number `els ls` shows a seat) · the rows are the newest unacked
          const arms = unreadArmsOn(store.db, canonicalMessageAddress(a));
          count += (store.db.query(`SELECT COUNT(*) AS count FROM (${arms.sql})`).get(...arms.params) as { count: number }).count;
          if (max <= 0) continue;   // COORD-PROBE-30M: a count-only call lists nothing
          const cursor = store.getCursor(a);
          const got = store.list(a, cursor, 1000);
          rows.push(...got.slice(-max).map(m => ({ id: m.id, at: m.createdAt, peer: m.from, kind: m.kind ?? null, body: m.body })));
        }
        return { count, rows: rows.sort((x, y) => y.id - x.id).slice(0, max) };
      } catch { return null; }
    },
    sent(addresses, max) {
      try {
        if (!addresses.length) return [];
        const marks = addresses.map(() => '?').join(',');
        const rows = store.db.query(`SELECT id, recipient, kind, body, created_at FROM msg_messages WHERE sender IN (${marks}) ORDER BY id DESC LIMIT ?`)
          .all(...addresses, max) as Array<{ id: number; recipient: string; kind: string | null; body: string; created_at: string }>;
        return rows.map(r => ({ id: r.id, at: r.created_at, peer: r.recipient, kind: r.kind, body: r.body }));
      } catch { return null; }
    },
  };
}

// ── snapshot ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** alive = ticked within the stale window · stalled = «멈춤» · never = no tick recorded · off = level off (not expected to tick). */
export type LoopLiveness = 'alive' | 'stalled' | 'never' | 'off';
export interface LoopViewSnapshot {
  readonly id: string; readonly address: string; readonly name: string;
  readonly space: string; readonly spaceDeclared: boolean; readonly l0: string;
  readonly level: string; readonly levelBy: string;
  readonly lastTickAt: string | null; readonly ageMin: number | null; readonly cadenceMin: number; readonly staleAfterMin: number;
  readonly liveness: LoopLiveness; readonly ticks: number;
  /** ELAN-VIEW-UX-1209: agent.yaml `brain:` (grade · route id) and the one-line role (`description:` first line) · absent = unknown. */
  readonly brain?: string | null; readonly role?: string | null;
  readonly kpis: ReadonlyArray<{ readonly line: string; readonly ok: boolean | null }>;
  readonly recent: ReadonlyArray<{ readonly at: string; readonly kind: string; readonly subject: string; readonly why: string }>;
  readonly unread: { readonly count: number; readonly rows: readonly LoopMailRow[] } | null;
  readonly sent: readonly LoopMailRow[] | null;
  readonly lessons: { readonly active: number; readonly candidate: number; readonly rows: ReadonlyArray<{ readonly id: string; readonly status: string; readonly text: string }> };
  /** knowhow items · null = the pack is unreadable («모름», never a false 0) */
  readonly knowhow: number | null;
  /** The agent.yaml lint refusal (first error) — the view still shows the home, never hides the agent. */
  readonly refused: string | null;
  /** Files whose change should redraw the view (agent home · mail bell dir). */
  readonly watch: readonly string[];
}

const minutesBetween = (fromIso: string | null, now: Date): number | null => {
  const t = fromIso ? Date.parse(fromIso) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.round((now.getTime() - t) / 60_000)) : null;
};
const latest = (...isos: Array<string | null | undefined>): string | null =>
  isos.filter((x): x is string => !!x && Number.isFinite(Date.parse(x))).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;

/** The agent's own wake cadence in minutes: max_wait_min · else the cron's interval · else the pack default. */
export function wakeCadenceMin(c: Pick<CompiledAgent, 'wake'> | null, now: Date, fallback: number): number {
  if (c?.wake.maxWaitMin && c.wake.maxWaitMin > 0) return c.wake.maxWaitMin;
  if (c?.wake.cron) {
    try {
      const [a, b] = nextRuns(c.wake.cron, now, 2);
      const d = a && b ? (Date.parse(b) - Date.parse(a)) / 60_000 : NaN;
      if (Number.isFinite(d) && d > 0) return d;
    } catch { /* unreadable cron → fallback */ }
  }
  return fallback;
}

/** Pure judgement: is the agent alive, stalled («멈춤»), never ticked, or off? */
export function loopLiveness(level: string, ageMin: number | null, cadenceMin: number, staleAfterCadences: number): LoopLiveness {
  if (level === 'off') return 'off';
  if (ageMin === null) return 'never';
  return ageMin > cadenceMin * staleAfterCadences ? 'stalled' : 'alive';
}

export function ageLoopView(snapshot: LoopViewSnapshot, now: Date): LoopViewSnapshot {
  const ageMin = minutesBetween(snapshot.lastTickAt, now);
  if (ageMin === snapshot.ageMin) return snapshot;
  return { ...snapshot, ageMin, liveness: loopLiveness(snapshot.level, ageMin, snapshot.staleAfterMin, 1) };
}

export interface CollectInput {
  /** graphs/loop-agents (the agent.yaml tree) — the repo root is its grandparent. */
  readonly cardsRoot: string;
  readonly stateRoot: string;
  readonly target: string;
  readonly now: Date;
  readonly policy: LoopViewPolicy;
  readonly org?: OrgMap;
  readonly mail?: LoopMailPort | null;
  /** The msg store path — its bell dir joins the watch list. */
  readonly msgPath?: string;
  /** COORD-PROBE-30M: the dump reads cases/lessons itself (incremental) — skip the view's whole-file reads of recent cases · lessons · knowhow. */
  readonly light?: boolean;
}

/** Resolve the target (id · address · old address) among the agent.yaml tree, with its membership. */
export function resolveLoopTarget(cardsRoot: string, target: string, org: OrgMap = DEFAULT_ORG): { decl: AgentDecl; member: LoopMember } {
  const agents = readAgents(resolve(cardsRoot, '..', '..'));
  const decl = findAgent(agents, target);
  if (!decl) throw new Error(`no loop agent «${target}» (id · address · old address) — known: ${agents.map(a => a.address === a.id.toUpperCase() ? a.id : `${a.address}(${a.id})`).join(', ') || 'none'}`);
  return { decl, member: loopMembership([decl], org, agents)[0]! };
}

/** One snapshot of one loop agent (read-only: no tick · no ack · no write). */
export function collectLoopView(i: CollectInput): LoopViewSnapshot {
  const org = i.org ?? DEFAULT_ORG;
  const { decl, member } = resolveLoopTarget(i.cardsRoot, i.target, org);
  const lint = lintAgentDir(join(i.cardsRoot, decl.id), { triggersDir: join(i.cardsRoot, '..', 'triggers') });
  return collectResolvedLoopView(i, decl, member, lint);
}

/** Collect a view using the declaration and lint result already loaded by the caller. */
export function collectResolvedLoopView(
  i: Omit<CollectInput, 'target' | 'org'>,
  decl: AgentDecl,
  member: LoopMember,
  lint: ReturnType<typeof lintAgentDir>,
): LoopViewSnapshot {
  const compiled = lint.ok ? lint.compiled : null;
  let card: AgentCard | null = null;
  try { card = loadCard(decl.id, i.cardsRoot); } catch { /* a v3-only agent has no card */ }
  const mem = fileAgentMemory(i.stateRoot, decl.id, member.l0);
  const state = mem.readState();
  const listed = compiled ? listedRow(compiled, i.stateRoot, member.l0, i.now.getTime()) : null;
  const lvl = mem.level();
  const level = lvl.by === 'default' ? card?.startLevel ?? compiled?.levels.start ?? lvl.level : lvl.level;
  const lastTickAt = latest(state.lastTickAt, listed?.lastTickAt);
  const ageMin = minutesBetween(lastTickAt, i.now);
  const cadenceMin = wakeCadenceMin(compiled, i.now, i.policy.defaultCadenceMin);
  const kpis: Array<{ line: string; ok: boolean | null }> = [];
  if (card) kpis.push({ line: kpiLine(card.kpi, state.lastKpi), ok: state.kpiOk });
  for (const r of listed?.kpis ?? []) if (!card || r.name !== card.kpi.name) kpis.push({ line: r.line, ok: r.ok });
  const lessons = i.light ? [] : mem.lessons().filter(l => l.status === 'active' || l.status === 'candidate');
  let knowhow: number | null = null;
  if (!i.light) try { knowhow = mem.knowhow().items.length; } catch { /* unreadable pack → «?» */ }
  const addresses = [...new Set([decl.address, ...(decl.voices ?? [])])];
  return {
    id: decl.id, address: decl.address, name: card?.name ?? compiled?.name ?? decl.id,
    space: member.space, spaceDeclared: member.declared, l0: member.l0,
    level, levelBy: lvl.by === 'default' ? (card ? 'card' : 'agent.yaml') : lvl.by,
    lastTickAt, ageMin, cadenceMin, staleAfterMin: cadenceMin * i.policy.staleAfterCadences,
    liveness: loopLiveness(level, ageMin, cadenceMin, i.policy.staleAfterCadences), ticks: state.ticks,
    brain: compiled?.brain ?? null, role: compiled?.description?.split('\n').map(l => l.trim()).find(Boolean) ?? null,
    kpis,
    recent: i.light ? [] : mem.cases(i.policy.recentRows).reverse().map(c => ({ at: c.at, kind: c.kind, subject: c.subject, why: c.why })),
    unread: i.mail ? i.mail.unread(addresses, i.policy.mailRows) : null,
    sent: i.mail ? i.mail.sent(addresses, i.policy.mailRows) : null,
    lessons: { active: lessons.filter(l => l.status === 'active').length, candidate: lessons.filter(l => l.status === 'candidate').length,
      rows: lessons.slice(-i.policy.lessonRows).reverse().map(l => ({ id: l.id, status: l.status, text: l.text })) },
    knowhow,
    refused: lint.ok ? null : lint.errors[0] ?? 'agent.yaml refused',
    watch: [agentHome(i.stateRoot, decl.id), ...(i.msgPath ? [join(dirname(i.msgPath), 'inbox')] : [])],
  };
}

// ── els ls rows (kind=loop) ──────────────────────────────────────────────────────────────────────────────────────────

/** One loop agent as an `els ls` row under its space: seat-parity status (WORKING/IDLE/STALLED/EXITED) · lastTurn · unread · view tab. */
export interface LoopElsRow {
  readonly kind: 'loop'; readonly agent: string; readonly seat: string; readonly address: string; readonly title: string;
  /** The space name (agent.yaml `space:` or the L0 seat's) · `workspaceId` when `els ls` has that space. */
  readonly workspace: string; readonly workspaceId: string | null; readonly spaceDeclared: boolean; readonly l0: string;
  readonly level: string; readonly state: LoopLiveness;
  /** SEAT-STATE-ENUM parity for `els ls` / `els status-board`: WORKING · IDLE · STALLED · EXITED. */
  readonly status: PaneSeatStatus;
  /** Last turn (tick) summary matching seat rows. */
  readonly lastTurn: { readonly at: string | null; readonly outcome: 'tick' | null; readonly ageMin: number | null };
  readonly lastTickAt: string | null; readonly lastTickAgeMin: number | null;
  readonly unread: number | null;
  /** The open view tab (els address) · null = none open (`els loop open <agent>` opens one). */
  readonly viewTab: string | null;
}

/** Map loop liveness + active tick / unread mail into seat-parity `els ls` state codes (WORKING · IDLE · STALLED · EXITED). */
export function loopSeatState(liveness: LoopLiveness, running: boolean, unread: number | null): SeatState {
  if (liveness === 'off') return 'EXITED';
  if (liveness === 'stalled') return 'STALLED';
  if (liveness === 'alive' && (running || (unread !== null && unread > 0))) return 'WORKING';
  return 'IDLE';
}

export interface ElsListing { readonly workspaces?: ReadonlyArray<{ readonly id?: string; readonly name?: string }>; readonly panes?: ReadonlyArray<ElsPaneLike> }
export interface ElsPaneLike { readonly tab?: string; readonly title?: string; readonly workspace?: string; readonly address?: string; readonly command?: readonly string[]; readonly state?: string; /** People looking at the pane now. */ readonly viewerCount?: number }

/** The agent id a pane runs `… loop view <id>` for · undefined = not a loop view pane. */
export function loopViewPaneAgent(command: readonly string[] | undefined): string | undefined {
  if (!command) return undefined;
  for (let k = 0; k + 2 < command.length; k++) if (command[k] === 'loop' && command[k + 1] === 'view' && command[k + 2] && !command[k + 2]!.startsWith('-')) return command[k + 2];
  return undefined;
}

/** Light per-agent facts for a row (no lint · no msg rows): state.json ⊕ last-tick.json ⊕ level.json ⊕ the unread count. */
export interface LoopElsInput {
  readonly cardsRoot: string; readonly stateRoot: string; readonly now: Date; readonly policy: LoopViewPolicy; readonly org?: OrgMap;
  readonly listing: ElsListing;
  /** Unread count for an address list (null = unknown). */
  readonly unread?: (addresses: readonly string[]) => number | null;
}

const readJson = (p: string): Record<string, unknown> | null => { try { const v = JSON.parse(readFileSync(p, 'utf8')) as unknown; return v && typeof v === 'object' ? v as Record<string, unknown> : null; } catch { return null; } };
// LOOP-VIEW-EPOCH-TICK (대표 12-21 «리드 내용 사라짐»): fleet-lead stamps `at` as epoch ms — read it, or the view says «틱 없음» on a live lead
const isoOf = (v: unknown): string | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v
  : typeof v === 'number' && Number.isFinite(v) && v > 0 ? new Date(v).toISOString() : null);

/** Every declared loop agent as a kind=loop row (sorted by space, then address). Cheap: YAML parse ⊕ three small JSON reads each. */
export function loopElsRows(i: LoopElsInput): LoopElsRow[] {
  const agents = readAgents(resolve(i.cardsRoot, '..', '..'));
  const members = loopMembership(agents, i.org ?? DEFAULT_ORG);
  const views = new Map<string, string>();
  for (const p of i.listing.panes ?? []) { const a = loopViewPaneAgent(p.command); if (a && p.state !== 'exited' && !views.has(a)) views.set(a, p.address ?? p.tab ?? ''); }
  return agents.map((a, k) => {
    const m = members[k]!;
    const home = agentHome(i.stateRoot, a.id);
    const state = readJson(join(home, 'state.json'));
    const tick = readJson(join(home, 'last-tick.json'));
    const lvl = readJson(join(home, 'level.json'));
    const level = typeof lvl?.level === 'string' ? lvl.level : 'live';
    const lastTickAt = latest(isoOf(state?.lastTickAt), isoOf(tick?.at));
    const ageMin = minutesBetween(lastTickAt, i.now);
    let cadence = i.policy.defaultCadenceMin;
    try { cadence = wakeCadenceMin(lintWake(join(i.cardsRoot, a.id, 'agent.yaml')), i.now, i.policy.defaultCadenceMin); } catch { /* default */ }
    const ws = (i.listing.workspaces ?? []).find(w => w.name === m.space) ?? (i.listing.workspaces ?? []).find(w => w.id === m.space);
    const liveness = loopLiveness(level, ageMin, cadence, i.policy.staleAfterCadences);
    const unread = i.unread ? i.unread([...new Set([a.address, ...(a.voices ?? [])])]) : null;
    const running = tick?.running === true;
    const since = lastTickAt ? Date.parse(lastTickAt) : i.now.getTime();
    const status: PaneSeatStatus = { state: loopSeatState(liveness, running, unread), since, source: 'derived' };
    const lastTurn = { at: lastTickAt, outcome: lastTickAt ? 'tick' as const : null, ageMin };
    return { kind: 'loop' as const, agent: a.id, seat: a.address, address: a.address, title: a.address, workspace: ws?.name ?? m.space, workspaceId: ws?.id ?? null,
      spaceDeclared: m.declared, l0: m.l0, level, state: liveness, status, lastTurn, lastTickAt, lastTickAgeMin: ageMin,
      unread, viewTab: views.get(a.id) || null };
  }).sort((x, y) => x.workspace.localeCompare(y.workspace) || x.address.localeCompare(y.address));
}

/** Only the wake block of an agent.yaml (no full lint — `els ls` stays cheap). */
function lintWake(path: string): Pick<CompiledAgent, 'wake'> | null {
  const j = parse(readFileSync(path, 'utf8')) as { wake?: { trigger?: { cron?: unknown; condition?: { max_wait_min?: unknown } } } } | null;
  const t = j?.wake?.trigger;
  if (!t) return null;
  const maxWaitMin = typeof t.condition?.max_wait_min === 'number' ? t.condition.max_wait_min : null;
  const cron = typeof t.cron === 'string' ? t.cron : null;
  return { wake: { registeredAs: null, predicate: null, cron, cooldownMin: 0, maxWaitMin, onMaxWait: 'fire', failure: null } };
}

// ── view tabs (`els loop open` keeps the intent · the loop-tabs reconciler reopens it after a restart) ────────────────────────

/** One view tab to keep: the agent (or organ target) ⊕ the space it goes to — the space is DERIVED at plan time, never stored. */
export interface LoopViewTabDecl { readonly agent: string; readonly ws: string }
export const loopViewTabsPath = (stateRoot: string): string => join(stateRoot, 'els', 'loop-view-tabs.json');

/**
 * RNR-LEDGER-SYNC-TC-SPACE (대표 12-19 07:5x «TC 서브 조율자들이 TC 스페이스 아래에 있어야 하는데 리셋됐다» · 08:3x «중복된 원장은 제거 ·
 * 신호가 엇갈리게 만드는 것을 빼라»): this file used to store `{agent, ws}` — a third membership ledger. Its 12-09 rows (dsp · brd ·
 * bottleneck-doctor = OP · train-manager · run-doctor · gate-desk = SUP) were reopened at every rail and els start while liaison-map
 * and agent.yaml said TC. It is now an authority-free cache of WHICH views are open: the agents only. A `ws` an older install wrote
 * is read past and dropped on the next write. Where a view goes = `placeLoopViewTabs` (the membership derived from liaison-map up).
 */
export function readLoopViewTabs(stateRoot: string): string[] {
  const j = readJson(loopViewTabsPath(stateRoot));
  const rows = Array.isArray(j?.tabs) ? j!.tabs as unknown[] : [];
  return [...new Set(rows.flatMap(r => (r && typeof r === 'object' && typeof (r as { agent?: unknown }).agent === 'string' ? [(r as { agent: string }).agent] : [])))];
}

/** Keep (open) or forget (close) one view — one row per agent, no space. Atomic write. */
export function writeLoopViewTab(stateRoot: string, change: { agent: string; open: boolean }): string[] {
  const next = readLoopViewTabs(stateRoot).filter(a => a !== change.agent);
  if (change.open) next.push(change.agent);
  const p = loopViewTabsPath(stateRoot);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ version: 2, tabs: next.map(agent => ({ agent })) }, null, 1)}\n`);
  renameSync(tmp, p);
  return next;
}

/** The kept views placed in their derived spaces (`spaceOf` = membership · organ-view space) · an agent with no space is skipped. */
export function placeLoopViewTabs(agents: readonly string[], spaceOf: (agent: string) => string | null | undefined): LoopViewTabDecl[] {
  return agents.flatMap(agent => { const ws = spaceOf(agent); return ws ? [{ agent, ws }] : []; });
}

/** The `…/bin/elanous.mjs` a loop view pane runs · undefined = the command names no install (a bare `eln loop view`). */
export function loopViewPaneBin(command: readonly string[] | undefined): string | undefined {
  return command?.find(part => /(?:^|\/)bin\/elanous\.mjs$/u.test(part));
}

/** Do two `…/bin/elanous.mjs` paths run the same build? (`current` is a link to one `versions/<build>`.) */
function sameBuild(a: string, b: string): boolean {
  if (a === b) return true;
  try { return realpathSync(a) === realpathSync(b); } catch { return false; }
}

/**
 * Pure: which recorded view tabs to (re)open and which view tabs to close — ONE live `loop view <id>` pane per agent, in its space,
 * on the current install (LOOP-VIEW-NO-GARBAGE · 대표 12-04 09:53 «기존 가비지가 남는 것은 구조 문제»):
 *  - a pane in another space is moved (close there · open here);
 *  - a second pane of the same agent in its space is closed (the first one on the current install is kept);
 *  - with `currentBin`, a pane whose command runs another install's `bin/elanous.mjs` is stale (an older rail) — closed, and a
 *    fresh one is opened when no current pane is left. A command naming no install is never judged stale.
 * Unknown agents (agent.yaml gone) are skipped, never opened.
 */
export function planLoopViewTabs(decls: readonly LoopViewTabDecl[], listing: ElsListing, known: ReadonlyMap<string, string>, opts: { readonly currentBin?: string } = {}): { open: Array<{ agent: string; ws: string; title: string }>; close: Array<{ tab: string; agent: string }> } {
  const open: Array<{ agent: string; ws: string; title: string }> = []; const close: Array<{ tab: string; agent: string }> = [];
  const wsName = (id: string | undefined): string | undefined => (listing.workspaces ?? []).find(w => w.id === id)?.name;
  // LOOP-TABS-KEEP-LIVE-TABS (12-25): `current/…` and `versions/<build>/…` can name one build, so the build decides, not the spelling.
  const stale = (p: ElsPaneLike): boolean => {
    if (!opts.currentBin) return false;
    const bin = loopViewPaneBin(p.command);
    return bin !== undefined && !sameBuild(bin, opts.currentBin);
  };
  const closing = new Set<string>();
  const closeTab = (p: ElsPaneLike, agent: string): void => { if (p.tab && !p.viewerCount && !closing.has(p.tab)) { closing.add(p.tab); close.push({ tab: p.tab, agent }); } };
  for (const d of decls) {
    const title = known.get(d.agent);
    if (!title) continue;
    const mine = (listing.panes ?? []).filter(p => loopViewPaneAgent(p.command) === d.agent);
    // ELS-RESTART-NO-DEAD-TABS (12-06 15:15): a view whose holder died stays as an «exited» tab; reopening beside it left a dead
    // duplicate per agent. An exited view tab is garbage — closed in the same pass that opens the live one.
    for (const p of mine) if (p.state === 'exited') closeTab(p, d.agent);
    const panes = mine.filter(p => p.state !== 'exited');
    const here = panes.filter(p => p.workspace === d.ws || wsName(/^(?:[^:]+:)?([^/]+)\//u.exec(p.address ?? '')?.[1]) === d.ws);
    // A tab somebody is looking at stays as it is and nothing opens beside it; a later pass moves it once they leave.
    const keep = panes.find(p => p.viewerCount) ?? here.find(p => !stale(p));
    for (const p of panes) if (p !== keep) closeTab(p, d.agent);
    if (!keep) open.push({ agent: d.agent, ws: d.ws, title });
  }
  return { open, close };
}

/** The one live view pane `planLoopViewTabs` keeps for an agent in its space (for focus) · undefined = none. */
export function keptLoopViewPane<P extends ElsPaneLike>(agent: string, ws: string, listing: { readonly workspaces?: ElsListing['workspaces']; readonly panes?: readonly P[] }, currentBin?: string): P | undefined {
  const wsName = (id: string | undefined): string | undefined => (listing.workspaces ?? []).find(w => w.id === id)?.name;
  return (listing.panes ?? []).find(p => p.state !== 'exited' && loopViewPaneAgent(p.command) === agent
    && (p.workspace === ws || wsName(/^(?:[^:]+:)?([^/]+)\//u.exec(p.address ?? '')?.[1]) === ws)
    && (!currentBin || sameBuild(loopViewPaneBin(p.command) ?? currentBin, currentBin)));
}
