// SIDETAB-LOOP-AGENTS-UNDER-SPACE (대표 11-26 07:3x · 07:5x «루프 에이전트 = 탭 · 실제 상호작용이 탭 안에 라이브로»): REL and RES
// were absorbed into loop-agent graph triggers owned by OP. Every live trigger is listed by one read-only els tab «↻ loops (N)»
// in the space graphs/policies/loop-tabs.yaml declares (loop-tabs reconciler · `eln loop trigger tabs` · LOOP-TABS-IN-SUP);
// Enter opens `eln loop trigger watch <id>`: a header (id · stage · owner · next fire · last result) over a timeline of fires.
//
// Three faces: observe = the trigger registry fire log, re-read only when the registry file changes (mtime) · judge = the
// glyph (exception = red ✕) · repair/hand-off = the tab shows the error line and the card it raised.
import { stageLabel } from '../org/stage-label.js';
import { clipCells, fitCells } from './attach-view.js';
import { nextRuns } from '../domains/schedule-state.js';
import { DEFAULT_ORG } from '../org/org-map.js';
import type { FireRow } from '../loops/trigger-registry.js';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { filterLabel, listPageRows, positionLabel, settle, visibleItems, type ListState } from './list-scroll.js';

export interface LoopAgent {
  readonly id: string;
  /** The declared owner seat (REL · RES · OP · TC …). */
  readonly owner: string;
  readonly stage: string;
  readonly lastStatus: string | null;
  readonly lastAt: string | null;
  readonly cron?: string;
  readonly timeZone?: string;
  readonly error?: string | null;
  /** OUTCOME-DONE-ALARMS: the latest outcome reading (graph_trigger_outcomes) — bad = zero/stale outcome. */
  readonly outcome?: { readonly summary: string; readonly bad: boolean };
}

export type LoopTone = 'ok' | 'idle' | 'error';
export const LOOP_MARK = '↻';
export const LOOP_GLYPH: Readonly<Record<LoopTone, string>> = { ok: '●', idle: '○', error: '✕' };

/** Green = running or done · red = exception · grey = never fired, stale-skipped, memo-skipped, retry wait, retired. */
export function loopTone(agent: Pick<LoopAgent, 'lastStatus' | 'stage' | 'outcome'>): LoopTone {
  // A retired (absorbed) loop is grey even when its last fire was an exception — it will never fire again (LOOP-AUDIT-APPLY).
  if (agent.stage === 'retired') return 'idle';
  if (agent.lastStatus === 'exception') return 'error';
  // OUTCOME-DONE-ALARMS: «done» with a zero/stale outcome is red too.
  if (agent.outcome?.bad) return 'error';
  return agent.lastStatus === 'running' || agent.lastStatus === 'dispatched' || agent.lastStatus === 'done' ? 'ok' : 'idle';
}

/**
 * The seat a trigger is shown under. A steward seat whose every default duty now sits with another seat (REL's
 * release-supervision → OP, RES's resource-supervision → OP) was absorbed: its triggers live under that seat.
 */
export function loopHomeSeat(owner: string, duties: Readonly<Record<string, string>>, defaults: Readonly<Record<string, string>> = DEFAULT_ORG.duties): string {
  const seat = owner.trim().toUpperCase();
  const own = Object.keys(defaults).filter((duty) => defaults[duty]!.toUpperCase() === seat);
  if (own.length === 0) return seat;
  const holders = new Set(own.map((duty) => (duties[duty] ?? defaults[duty]!).toUpperCase()));
  if (holders.has(seat) || holders.size !== 1) return seat;
  return [...holders][0]!;
}

/** Group triggers by home seat (UPPERCASE) — the key the side list matches against its space names. */
export function loopsBySeat(agents: readonly LoopAgent[], duties: Readonly<Record<string, string>>, defaults?: Readonly<Record<string, string>>): Map<string, LoopAgent[]> {
  const out = new Map<string, LoopAgent[]>();
  for (const agent of agents) {
    if (agent.stage === 'retired') continue;
    const seat = loopHomeSeat(agent.owner, duties, defaults);
    out.set(seat, [...(out.get(seat) ?? []), agent]);
  }
  return out;
}

const ago = (iso: string | null, now: number): string => {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return '—';
  const min = Math.max(0, Math.round((now - at) / 60_000));
  return min < 60 ? `${min}m` : min < 48 * 60 ? `${Math.round(min / 60)}h` : `${Math.round(min / 1440)}d`;
};
const hhmm = (iso: string, timeZone?: string): string =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, ...(timeZone ? { timeZone } : {}) }).format(new Date(iso));

/** «next 07:45» for a cron trigger, «on cond» for a condition trigger. */
export function loopNext(agent: LoopAgent, now: number): string {
  if (!agent.cron) return 'on cond';
  const next = nextRuns(agent.cron, new Date(now), 1, agent.timeZone ? { timeZone: agent.timeZone } : undefined)[0];
  return next ? `next ${hhmm(next, agent.timeZone)}` : '';
}

/**
 * The loop-tabs reconciler's plan (대표 11-26 11:1x «OP 스페이스에 루프 탭이 너무 많다» · LOOP-TABS-IN-SUP 11-29 · CEO 12-01 «트리거와 루프는
 * 구분»): the space graphs/policies/loop-tabs.yaml declares holds TWO read-only list tabs — «↻ loops (N)» (N = loop agents,
 * agent.yaml) and, after it at the end of the space, «⏱ triggers (M)» (M = live triggers and schedules). A list tab already there with
 * the right count stays (open 0 · close 0); list tabs in any other space, a stale count, a duplicate, and the per-loop tabs «↻ <id>»
 * it opened before close. When the loops tab reopens, the triggers tab reopens after it so it stays last.
 */
export interface LoopTabPane { readonly tab: string; readonly title: string; readonly workspace: string; /** els address `els:<wsId>/<tab>/<pane>` (the space id). */ readonly address?: string; /** els pane state — an `exited` list tab is dead: closed and reopened. */ readonly state?: string }
export type LoopListKind = 'loops' | 'triggers';
/** `ws` = where `els new --ws` opens it (the space id) · `space` = the `loop trigger loops|triggers <space>` argument (the declared value). */
export interface LoopTabsPlan {
  open: { ws: string; kind: LoopListKind; count: number; space: string }[];
  close: { tab: string; id: string }[];
  /** LOOP-TABS-RENAME-NOT-REOPEN: when an existing list tab in the target space only has a stale count, rename it in place so its tab id never changes. */
  rename?: { tab: string; kind: LoopListKind; count: number; title: string }[];
}
/** The declared space resolved in `els ls` (id ⊕ name) and the policy value the list tab is opened with. */
export interface LoopTabsTarget { readonly id: string; readonly name: string; readonly declared: string }
export interface LoopTabCounts { readonly loops: number; readonly triggers: number }

const wsIdOf = (pane: LoopTabPane): string | undefined => /^els:([^/]+)\//u.exec(pane.address ?? '')?.[1];

/** `renew` = kept tabs to close and open again (LIST-TABS-REST-UNSEEN: an older version nobody ever used). */
export function planLoopTabs(counts: LoopTabCounts, panes: readonly LoopTabPane[], target: LoopTabsTarget, renew: ReadonlySet<string> = new Set()): LoopTabsPlan {
  const close: { tab: string; id: string }[] = [];
  const rename: { tab: string; kind: LoopListKind; count: number; title: string }[] = [];
  const closing = new Set<string>();
  const drop = (tab: string, id: string): void => { if (!closing.has(tab)) { closing.add(tab); close.push({ tab, id }); } };
  const kept: Partial<Record<LoopListKind, { tab: string; count: number }>> = {};

  for (const pane of panes) {
    const id = isLoopTabTitle(pane.title);
    if (id) { drop(pane.tab, id); continue; }
    const loops = loopsListCount(pane.title);
    const triggers = triggersListCount(pane.title);
    // A bare «⏱ triggers» (an older title with no count) is a stale triggers list tab, not a stranger.
    const bareTriggers = triggers === undefined && /^⏱ triggers$/u.test(pane.title.replace(/\s*\[[^\]]*\]\s*$/u, '').trim());
    const kind: LoopListKind | undefined = loops !== undefined ? 'loops' : triggers !== undefined || bareTriggers ? 'triggers' : undefined;
    if (!kind) continue;
    // ELS-RESTART-NO-DEAD-TABS (12-06 15:15): an exited list tab is dead — closed, and the kind reopens below.
    if (pane.state === 'exited') { drop(pane.tab, kind); continue; }
    const count = (kind === 'loops' ? loops : triggers) ?? -1;
    const wsId = wsIdOf(pane);
    const inTarget = wsId !== undefined ? wsId === target.id : pane.workspace === target.name;
    if (inTarget && counts[kind] > 0) {
      const prev = kept[kind];
      if (!prev) {
        kept[kind] = { tab: pane.tab, count };
      } else if (prev.count !== counts[kind] && count === counts[kind]) {
        // Prefer keeping an exact-count tab over an earlier stale duplicate in the same space.
        drop(prev.tab, kind);
        kept[kind] = { tab: pane.tab, count };
      } else {
        drop(pane.tab, kind);
      }
    } else {
      drop(pane.tab, kind);
    }
  }

  // the triggers tab stays after the loops tab: only when the loops tab is truly missing and opened fresh does triggers reopen after it
  // (a renewed loops tab leaves a triggers tab that somebody used where it is).
  const missing = !kept.loops;
  for (const kind of ['loops', 'triggers'] as const) if (kept[kind] && renew.has(kept[kind]!.tab)) { drop(kept[kind]!.tab, kind); delete kept[kind]; }
  if (missing && counts.loops > 0 && kept.triggers) { drop(kept.triggers.tab, 'triggers'); delete kept.triggers; }

  for (const kind of ['loops', 'triggers'] as const) {
    const k = kept[kind];
    if (k && k.count !== counts[kind]) {
      const title = kind === 'loops' ? loopsListTitle(counts[kind]) : triggersListTitle(counts[kind]);
      rename.push({ tab: k.tab, kind, count: counts[kind], title });
    }
  }

  const open = (['loops', 'triggers'] as const).filter((kind) => !kept[kind] && counts[kind] > 0).map((kind) => ({ ws: target.id, kind, count: counts[kind], space: target.declared }));
  return { open, close, ...(rename.length ? { rename } : {}) };
}

// ── LOOP-TABS-IN-SUP policy (graphs/policies/loop-tabs.yaml) ─────────────────────────────────────────────────────

export const loopTabsPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'loop-tabs.yaml');

/** The declared loop-tab space (id or name). A malformed pack throws, naming the field — no silent default. */
export interface LoopTabsPolicy { readonly space: string; /** One reconcile pass starts no further tab change after this long. Absent = no limit. */ readonly passBudgetMs?: number }
export function parseLoopTabsPolicy(text: string): LoopTabsPolicy {
  const raw = parse(text) as { version?: unknown; tabs?: { space?: unknown; pass_budget_sec?: unknown } } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('loop-tabs policy: version must be 1');
  const space = typeof raw.tabs?.space === 'string' ? raw.tabs.space.trim() : '';
  if (!space) throw new Error('loop-tabs policy: tabs.space must name an els space (its id or name)');
  const sec = raw.tabs?.pass_budget_sec;
  if (sec !== undefined && !(typeof sec === 'number' && Number.isFinite(sec) && sec > 0)) throw new Error('loop-tabs policy: tabs.pass_budget_sec must be a positive number');
  return { space, ...(typeof sec === 'number' ? { passBudgetMs: sec * 1000 } : {}) };
}

export function loadLoopTabsPolicy(path = loopTabsPolicyPath()): LoopTabsPolicy {
  if (!existsSync(path)) throw new Error(`loop-tabs policy missing: ${path}`);
  return parseLoopTabsPolicy(readFileSync(path, 'utf8'));
}

/** The declared space in `els ls` workspaces: by id first, then by name. Missing = a named error (no tab is changed). */
export function loopTabsTarget(declared: string, workspaces: readonly { readonly id?: string; readonly name?: string }[]): LoopTabsTarget {
  const hit = workspaces.find((ws) => ws.id === declared) ?? workspaces.find((ws) => ws.name === declared);
  if (!hit?.id || !hit.name) throw new Error(`loop-tabs policy space «${declared}» is not an els space (graphs/policies/loop-tabs.yaml tabs.space) — no loop tab changed`);
  return { id: hit.id, name: hit.name, declared };
}

/** Is `space` (the `loop trigger loops <space>` argument) the declared loop-tab space? Then its list shows every live loop. */
export function isDeclaredLoopTabSpace(space: string, declared: string | undefined): boolean {
  return !!declared && space.trim().toUpperCase() === declared.trim().toUpperCase();
}

export const loopTabTitle = (id: string): string => `${LOOP_MARK} ${id}`;
/** OP-ELAN-VIEW: an organ view tab heads its space's group in the left list. Its title is the organ's plain name («OP» · crown
 * 12-09 14:3x), so the tab is known by its command (`… loop view <id>-organ`); the old «★ …» title still counts until renamed. */
export const ORGAN_TAB_MARK = '★';
export const isOrganTabTitle = (title: string): boolean => title.startsWith(`${ORGAN_TAB_MARK} `);
export function isOrganViewCommand(command: readonly string[] | undefined): boolean {
  if (!command) return false;
  for (let k = 0; k + 2 < command.length; k++) if (command[k] === 'loop' && command[k + 1] === 'view' && /-organ$/u.test(command[k + 2] ?? '')) return true;
  return false;
}
export const isOrganTabRow = (row: { readonly title: string; readonly command?: readonly string[] }): boolean => isOrganViewCommand(row.command) || isOrganTabTitle(row.title);
/** The one list tab of a space: «↻ loops (N)». */
export const loopsListTitle = (count: number): string => `${LOOP_MARK} loops (${count})`;
const stripBadge = (title: string): string => title.replace(/\s*\[[^\]]*\]\s*$/, '').trim();
/** N of a list tab title «↻ loops (N)» (a trailing «[build …]» badge is ignored), else undefined. */
export const loopsListCount = (title: string): number | undefined => {
  const hit = /^↻ loops \((\d+)\)$/.exec(stripBadge(title));
  return hit ? Number(hit[1]) : undefined;
};
/** The trigger id of a per-loop tab title «↻ <id>» (a trailing «[build …]» badge the server adds is ignored), else undefined. The list tab is not a per-loop tab. */
export const isLoopTabTitle = (title: string): string | undefined => title.startsWith(`${LOOP_MARK} `) && loopsListCount(title) === undefined ? stripBadge(title.slice(LOOP_MARK.length + 1)) || undefined : undefined;

const RED = '\u001b[31m', GREEN = '\u001b[32m', DIM = '\u001b[2m', OFF = '\u001b[0m';
const toneColour: Readonly<Record<LoopTone, string>> = { ok: GREEN, idle: DIM, error: RED };
const clock = (iso: string | null, timeZone?: string): string => iso && Number.isFinite(Date.parse(iso)) ? hhmm(iso, timeZone) : '--:--';

/**
 * The loop tab's screen (each line at most `width` cells, CJK-safe): a header, then the newest fires first, each one
 * «● 07:44 done · run r-12 · checked 07:46» with its error / card on the line under it.
 */
/** One graph node step of a fire's run (from graph-runs/<graph>/<runId>.json `nodes`). */
export interface LoopRunNode { readonly nodeId: string; readonly ok?: boolean; readonly exit?: number; readonly seconds?: number; readonly output?: string; readonly running?: boolean }

/** The node steps of a run state file's JSON (unreadable = none); the node it is on now shows as running. */
export function runNodesOf(runJson: string): LoopRunNode[] {
  try {
    const run = JSON.parse(runJson) as { status?: unknown; path?: unknown; nodes?: unknown };
    const nodes = Array.isArray(run.nodes) ? run.nodes as Record<string, unknown>[] : [];
    const out: LoopRunNode[] = nodes.filter((node) => typeof node.nodeId === 'string').map((node) => ({ nodeId: String(node.nodeId),
      ...(typeof node.ok === 'boolean' ? { ok: node.ok } : {}), ...(typeof node.exit === 'number' ? { exit: node.exit } : {}),
      ...(typeof node.seconds === 'number' ? { seconds: node.seconds } : {}), ...(typeof node.output === 'string' ? { output: node.output } : {}) }));
    const path = Array.isArray(run.path) ? run.path.filter((one): one is string => typeof one === 'string') : [];
    const at = path[path.length - 1];
    if (run.status === 'running' && at && !out.some((node) => node.nodeId === at)) out.push({ nodeId: at, running: true });
    return out;
  } catch { return []; }
}

/** «outcome=turn · delivered=inbox» — the scalar fields of a node's JSON output (outcome first), or its first line. */
export function nodeOutputSummary(output: string | undefined): string {
  if (!output) return '';
  try {
    const value = JSON.parse(output) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
        .sort(([a], [b]) => (a === 'outcome' ? -1 : b === 'outcome' ? 1 : 0));
      return entries.map(([k, v]) => `${k}=${String(v).replace(/\s+/g, ' ')}`).join(' · ');
    }
  } catch { /* plain text */ }
  return output.split('\n').find((line) => line.trim())?.trim() ?? '';
}

/** The fires that get their node steps drawn (the newest few — older ones stay one line each). */
export const LOOP_STEP_FIRES = 3;

export function loopTabLines(agent: LoopAgent, fires: readonly FireRow[], now: number, width: number, colour = true, runs: ReadonlyMap<string, readonly LoopRunNode[]> = new Map()): string[] {
  const fit = (text: string): string => clipCells(text, Math.max(1, width));
  const paint = (tone: LoopTone, text: string): string => colour ? `${toneColour[tone]}${text}${OFF}` : text;
  const tone = loopTone(agent);
  const out = [
    paint(tone, fit(`${LOOP_GLYPH[tone]} ${loopTabTitle(agent.id)} · ${agent.stage} · owner ${agent.owner}`)),
    fit(`  trigger ${agent.cron ?? 'condition'} · ${loopNext(agent, now) || 'next —'} · last ${agent.lastStatus ?? '—'} ${ago(agent.lastAt, now)}`),
    fit('  read-only · typing is ignored'),
    fit('─'.repeat(Math.max(1, width))),
  ];
  if (fires.length === 0) out.push(fit('  (no fires yet)'));
  for (const fire of fires) {
    const t = loopTone({ lastStatus: fire.status, stage: fire.stage });
    const parts = [fire.status, ...(fire.attempt > 1 ? [`attempt ${fire.attempt}`] : []), ...(fire.runId ? [`run ${fire.runId}`] : []), ...(fire.checkAt ? [`check ${clock(fire.checkAt, agent.timeZone)}`] : []), ...(fire.nextRetryAt ? [`retry ${clock(fire.nextRetryAt, agent.timeZone)}`] : [])];
    out.push(paint(t, fit(`${LOOP_GLYPH[t]} ${clock(fire.dispatchedAt ?? fire.window, agent.timeZone)} ${parts.join(' · ')}`)));
    const steps = fire.runId && fires.indexOf(fire) < LOOP_STEP_FIRES ? runs.get(fire.runId) ?? [] : [];
    steps.forEach((node, at) => {
      const branch = at === steps.length - 1 && !fire.error && !fire.card ? '└' : '├';
      const mark = node.running ? '…' : node.ok === false ? '✕' : '✓';
      const what = [node.nodeId, ...(node.running ? ['running'] : []), ...(node.ok === false && node.exit !== undefined ? [`exit ${node.exit}`] : []), ...(node.seconds !== undefined ? [`${node.seconds.toFixed(1)}s`] : [])].join(' ');
      const summary = nodeOutputSummary(node.output);
      out.push(paint(node.ok === false ? 'error' : node.running ? 'ok' : 'idle', fit(`    ${branch} ${mark} ${what}${summary ? ` · ${summary}` : ''}`)));
    });
    if (fire.status === 'memo-skipped' && fire.reason) out.push(paint(t, fit(`    ${fire.reason}`)));
    if (fire.error) out.push(paint('error', fit(`    ✕ ${fire.error}`)));
    if (fire.card) out.push(fit(`    ✉ card ${fire.card}`));
  }
  return out;
}

// ── Side list heartbeat rows (대표 11-26 08:0x pick: «↻ pulse      ▁▃▁▅▁▇ 3m») ──────────────────────────────────────────

const SHORT: Readonly<Record<string, string>> = {
  'board-steward': 'board', 'res-burst-lease': 'res-lease', 'res-ready-pool': 'res-pool', 'space-advisor-tc': 'advisor',
};
/** The short side-list name (대표 11-26): pulse · bulletin · board · retro · idle-triage · release-rocket · res-lease · res-pool · advisor … */
export const loopShortName = (id: string): string => SHORT[id] ?? id.replace(/^op-/, '');

/** One loop's side-list facts: fires per 10-minute bucket over the last hour (oldest first), last fire, tone, firing now. */
export interface LoopFacts { readonly buckets: readonly number[]; readonly lastAt: string | null; readonly tone: LoopTone; readonly firing: boolean; /** Home seat (UPPERCASE) — the space whose «↻ loops (N)» tab lists it. */ readonly seat?: string }
export const SPARK_CELLS = 6;
const SPARK = '▁▂▃▄▅▆▇';

/** Bucket fire instants (ms) into SPARK_CELLS × 10 min ending at `now`. */
export function fireBuckets(fireAtMs: readonly number[], now: number): number[] {
  const out = Array.from({ length: SPARK_CELLS }, () => 0);
  for (const at of fireAtMs) {
    const back = Math.floor((now - at) / 600_000);
    if (back >= 0 && back < SPARK_CELLS) out[SPARK_CELLS - 1 - back]!++;
  }
  return out;
}
export function sparkline(buckets: readonly number[]): string {
  const top = Math.max(1, ...buckets);
  return buckets.map((n) => SPARK[n === 0 ? 0 : Math.max(1, Math.round((n / top) * (SPARK.length - 1)))]!).join('');
}

const RED_ON = '\u001b[31m', RED_OFF = '\u001b[39m';
/** SIDETAB-POLISH-1126 (대표 11-26 «하트비트 막대 없이»): the dot that marks a loop in exception — red when coloured. */
export const LOOP_ERROR_DOT = '●';
/**
 * One loop row of the side list, exactly `width` display cells: «  ↻ pulse            3m» — the name and the time since the
 * last fire («now» while firing, «—» never fired). No heartbeat bars. A loop in exception leads with a red dot instead of «↻».
 * The name gives way first.
 */
export function heartbeatRow(id: string, facts: LoopFacts | undefined, now: number, width: number, colour = true): string {
  const error = facts?.tone === 'error';
  const right = facts?.firing ? 'now' : ago(facts?.lastAt ?? null, now);
  const lead = error ? `  ${LOOP_ERROR_DOT} ` : `  ${LOOP_MARK} `;
  const tail = ` ${right.padStart(3)}`;
  const room = width - Bun.stringWidth(lead) - Bun.stringWidth(tail);
  const name = stageLabel(id, loopShortName(id));
  if (room < 1) return fitCells(`${lead}${name}`, width);
  const shown = Bun.stringWidth(name) <= room ? name : `${clipCells(name, Math.max(0, room - 1))}…`;
  const gap = ' '.repeat(room - Bun.stringWidth(shown));
  if (!colour || !error) return `${lead}${shown}${gap}${tail}`;
  return `  ${RED_ON}${LOOP_ERROR_DOT}${RED_OFF} ${shown}${gap}${tail}`;
}

/** The «↻ loops» sub-header under a space's seats (⌄ open · › folded). */
export const loopsSubHead = (count: number, folded: boolean, errors = 0): string => ` ${folded ? '›' : '⌄'} ${LOOP_MARK} loops ${count}${errors ? ` ✖${errors}` : ''}`;
/** 대표 11-26: a group of more than three loops starts folded (its counts stay on the header); three or fewer stay open. */
export const loopsFoldedByDefault = (count: number): boolean => count > 3;
export const loopFoldKey = (ws: string): string => `loops:${ws}`;

export interface LoopFactsSource { readonly facts: () => ReadonlyMap<string, LoopFacts> }
/**
 * The side list's cached registry read: one read-only SELECT pair per ≥10 s, skipped when the registry file did not change
 * (mtime). Memory only between reads; a missing or locked registry = the last snapshot (or none), never a throw.
 */
export function createLoopFactsSource(registryPath: string, opts: { readonly ttlMs?: number; readonly now?: () => number; readonly duties?: () => Readonly<Record<string, string>> } = {}): LoopFactsSource {
  const duties = opts.duties ?? ((): Readonly<Record<string, string>> => {
    try { return (require('../org/org-map.js') as typeof import('../org/org-map.js')).loadOrgMap().org.duties; } catch { return DEFAULT_ORG.duties; }
  });
  const ttl = Math.max(10_000, opts.ttlMs ?? 10_000);
  const now = opts.now ?? Date.now;
  let at = -Infinity, stamp = '';
  let snapshot: ReadonlyMap<string, LoopFacts> = new Map();
  return {
    facts: () => {
      const t = now();
      if (t - at < ttl) return snapshot;
      at = t;
      try {
        const { statSync } = require('node:fs') as typeof import('node:fs');
        const next = [registryPath, `${registryPath}-wal`].map((one) => { try { return String(statSync(one).mtimeMs); } catch { return '-'; } }).join('|') + `|${Math.floor(t / 60_000)}`;
        if (next === stamp) return snapshot;
        stamp = next;
        const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
        const db = new Database(registryPath, { readonly: true });
        try {
          const since = new Date(t - SPARK_CELLS * 600_000).toISOString();
          const fires = db.query('SELECT graph_id, window, dispatched_at FROM graph_trigger_fires WHERE window >= ?').all(since) as { graph_id: string; window: string; dispatched_at: string | null }[];
          const rows = db.query(`SELECT r.graph_id AS graph_id, r.stage AS stage, r.decl_json AS decl_json,
              (SELECT status FROM graph_trigger_fires f WHERE f.graph_id = r.graph_id ORDER BY window DESC LIMIT 1) AS last_status,
              (SELECT updated_at FROM graph_trigger_fires f WHERE f.graph_id = r.graph_id ORDER BY window DESC LIMIT 1) AS last_at
            FROM graph_trigger_registry r`).all() as { graph_id: string; stage: string; decl_json: string | null; last_status: string | null; last_at: string | null }[];
          const out = new Map<string, LoopFacts>();
          const held = duties();
          const ownerOf = (decl: string | null): string | undefined => { try { const owner = (JSON.parse(decl ?? '') as { owner?: unknown }).owner; return typeof owner === 'string' && owner.trim() ? owner : undefined; } catch { return undefined; } };
          for (const row of rows) {
            const mine = fires.filter((fire) => fire.graph_id === row.graph_id).map((fire) => Date.parse(fire.dispatched_at ?? fire.window)).filter(Number.isFinite);
            const owner = ownerOf(row.decl_json);
            out.set(row.graph_id, { buckets: fireBuckets(mine, t), lastAt: row.last_at, tone: loopTone({ stage: row.stage, lastStatus: row.last_status }), firing: row.last_status === 'running' || row.last_status === 'dispatched',
              ...(owner && row.stage !== 'retired' ? { seat: loopHomeSeat(owner, held) } : {}) });
          }
          snapshot = out;
        } finally { db.close(); }
      } catch { /* keep the last snapshot */ }
      return snapshot;
    },
  };
}

/**
 * SIDETAB-LOOP-AGENTS-FU (red dot): a loop tab's pane state follows its trigger — exception = failed (red in the side list,
 * the tab row and tile mode), firing = working, otherwise idle. The space's «↻ loops (N)» tab is red when ANY loop of that
 * space is in exception, working when one is firing. Every other pane is untouched.
 */
export function withLoopStates<T extends { readonly title: string; readonly state: string; readonly workspace?: string }>(rows: readonly T[], facts: ReadonlyMap<string, LoopFacts> | undefined): T[] {
  if (!facts || facts.size === 0) return [...rows];
  return rows.map((row) => {
    if (row.state === 'exited') return row;
    if (triggersListCount(row.title) !== undefined) {
      const all = [...facts.values()].filter((fact) => fact.seat !== undefined);
      return { ...row, state: all.some((fact) => fact.tone === 'error') ? 'failed' : all.some((fact) => fact.firing) ? 'working' : 'idle' };
    }
    if (loopsListCount(row.title) !== undefined) {
      const seat = row.workspace?.toUpperCase();
      const mine = seat ? [...facts.values()].filter((fact) => fact.seat === seat) : [];
      if (mine.length === 0) return row;
      return { ...row, state: mine.some((fact) => fact.tone === 'error') ? 'failed' : mine.some((fact) => fact.firing) ? 'working' : 'idle' };
    }
    const id = isLoopTabTitle(row.title);
    const fact = id ? facts.get(id) : undefined;
    if (!fact) return row;
    return { ...row, state: fact.tone === 'error' ? 'failed' : fact.firing ? 'working' : 'idle' };
  });
}


// ── The two list tabs of the declared space (CEO 12-01 17:4x «cron 으로 된 것도 루프 에이전트인가요?» · «트리거와 루프는 구분») ──
// «↻ loops (N)» = loop agents only (graphs/loop-agents/*/agent.yaml — `eln loop trigger loops <space>`) · «⏱ triggers (M)» = every
// live trigger and schedule (graph triggers ⊕ the crontab lines ported to triggers — `eln loop trigger triggers <space>`).
// Both scroll, page and filter (src/els/list-scroll.ts); rows needing attention (exception · retry wait · stalled) come first.

/** One row of the trigger tab: the trigger, its last fire, and its fire instants (ms) for the heartbeat. */
export interface LoopListEntry { readonly agent: LoopAgent; readonly fireAtMs: readonly number[]; /** The newest fire's error / card (exception rows show them). */ readonly last?: { readonly error: string | null; readonly card: string | null }; readonly supervisor?: string }

/** One row of the loop-agent tab (an agent.yaml loop agent · `els ls` kind=loop facts ⊕ its own wake trigger). */
export interface LoopAgentListEntry {
  readonly id: string; readonly address: string; readonly state: 'alive' | 'stalled' | 'never' | 'off'; readonly level: string;
  readonly lastTickAt: string | null; readonly unread: number | null;
  /** The agent's wake trigger (`<id>-agent` shim) — its last result; an exception there is the agent's exception. */
  readonly wake?: { readonly id: string; readonly status: string | null; readonly error: string | null };
}

/** The counts both tabs print on their second line: «loop agents 12 · triggers 118 (67 from cron) · exceptions 1». */
export interface LoopListTotals { readonly loopAgents: number; readonly triggers: number; readonly fromCron: number; readonly exceptions: number }
export const loopListTotalsLine = (t: LoopListTotals): string => `loop agents ${t.loopAgents} · triggers ${t.triggers} (${t.fromCron} from cron) · exceptions ${t.exceptions}`;

/** A trigger the crontab port made (src/loops/host-schedule-migrate.ts names them `cron-<slug>-<4 hex>`). */
export const isPortedFromCron = (id: string): boolean => /^cron-.+-[0-9a-f]{4}$/u.test(id);
/** A fire status that needs a look: the trigger is in exception or waiting to retry after a failure. */
export const needsAttention = (status: string | null | undefined): boolean => status === 'exception' || status === 'retry-wait';

export const LOOP_TRIGGERS_MARK = '⏱';
/** The trigger list tab: «⏱ triggers (M)». */
export const triggersListTitle = (count: number): string => `${LOOP_TRIGGERS_MARK} triggers (${count})`;
/** M of a trigger list tab title (a trailing «[build …]» badge is ignored), else undefined. */
export const triggersListCount = (title: string): number | undefined => {
  const hit = /^⏱ triggers \((\d+)\)$/u.exec(stripBadge(title));
  return hit ? Number(hit[1]) : undefined;
};

interface ListRowText { readonly id: string; readonly text: string; readonly tone: LoopTone; readonly attention: boolean; readonly haystack: string }
export interface ListScreen { readonly lines: string[]; /** Visible row ids in screen order (all pages) — the cursor indexes it. */ readonly ids: string[]; readonly state: ListState }

const firstLine = (text: string | null | undefined): string => (text ?? '').split('\n').find((line) => line.trim())?.trim() ?? '';

function listScreen(o: { readonly head: string; readonly headTone: LoopTone; readonly totals: string; readonly rows: readonly ListRowText[]; readonly empty: string;
  readonly state: ListState; readonly width: number; readonly height: number; readonly colour: boolean }): ListScreen {
  const fit = (text: string): string => clipCells(text, Math.max(1, o.width));
  const paint = (tone: LoopTone, text: string): string => o.colour ? `${toneColour[tone]}${text}${OFF}` : text;
  const visible = visibleItems(o.rows, o.state);
  const pageRows = listPageRows(o.height);
  const state = settle(o.state, visible.length, pageRows);
  const narrowed = filterLabel(state);
  const position = `${positionLabel(state.top, pageRows, visible.length)}${narrowed ? ` · ${narrowed}` : ''}`;
  const lines = [
    paint(o.headTone, fit(o.head)),
    fit(`  ${o.totals}`),
    fit(`  ${position} · read-only · ↑↓ PgUp/PgDn g/G wheel · n/p page · / search · e exceptions · a all · Enter open`),
    fit('─'.repeat(Math.max(1, o.width))),
  ];
  if (visible.length === 0) lines.push(fit(`  ${o.rows.length === 0 ? o.empty : '(nothing matches — a = all)'}`));
  visible.slice(state.top, state.top + pageRows).forEach((row, k) => {
    const text = fit(`${state.top + k === state.cursor ? '›' : ' '} ● ${row.text}`);
    // only the dot carries the tone (red = exception); the cursor «›» marks the selected row
    lines.push(o.colour ? text.replace('●', `${toneColour[row.tone]}●${OFF}`) : text);
  });
  return { lines, ids: visible.map((row) => row.id), state };
}

/** `text` in exactly `cells` cells: padded, or clipped with «…» when longer (a long cron-port id keeps the columns aligned). */
const padCells = (text: string, cells: number): string => {
  const shown = Bun.stringWidth(text) <= cells ? text : `${clipCells(text, Math.max(0, cells - 1))}…`;
  return shown + ' '.repeat(Math.max(0, cells - Bun.stringWidth(shown)));
};

/**
 * The «⏱ triggers (M)» screen: header, the totals line, the scroll position, then one line per trigger
 * «● cron-backup-1a2b  ▁▃▁▅▁▇  3m · done · cron · next 07:45 · owner OP · loop guardian · from cron» — exception and retry-wait first,
 * an exception row ends with its error's first line and the card it raised.
 */
export function triggersListLines(space: string, entries: readonly LoopListEntry[], totals: LoopListTotals, state: ListState, now: number, width: number, height: number, colour = true): ListScreen {
  const tones = entries.map((entry) => loopTone(entry.agent));
  const errors = tones.filter((tone) => tone === 'error').length;
  const nameCells = Math.min(28, Math.max(0, ...entries.map((entry) => Bun.stringWidth(entry.agent.id))));
  const rows = entries.map((entry, at): ListRowText => {
    const { agent } = entry;
    const kind = agent.cron ? 'cron' : 'condition';
    const tail = [ago(agent.lastAt, now).padStart(3), agent.lastStatus ?? 'never fired', ...(agent.outcome ? [`${agent.outcome.bad ? '⚠ ' : ''}${agent.outcome.summary}`] : []),
      ...(agent.stage !== 'live' ? [agent.stage] : []), kind, loopNext(agent, now) || 'next —', `owner ${agent.owner}`, ...(entry.supervisor ? [`loop ${entry.supervisor}`] : []),
      ...(isPortedFromCron(agent.id) ? ['from cron'] : []),
      ...(needsAttention(agent.lastStatus) && firstLine(entry.last?.error) ? [`✕ ${firstLine(entry.last?.error)}`] : []),
      ...(needsAttention(agent.lastStatus) && entry.last?.card ? [`✉ ${entry.last.card}`] : [])].join(' · ');
    const text = `${padCells(agent.id, nameCells)} ${sparkline(fireBuckets(entry.fireAtMs, now))} ${tail}`;
    return { id: agent.id, text, tone: tones[at]!, attention: needsAttention(agent.lastStatus) || tones[at] === 'error', haystack: `${agent.id} ${agent.owner} ${entry.supervisor ?? ''} ${kind} ${agent.lastStatus ?? ''}` };
  });
  const headTone: LoopTone = errors ? 'error' : tones.includes('ok') ? 'ok' : 'idle';
  return listScreen({ head: `● ${triggersListTitle(entries.length)} · ${space.toUpperCase()}${errors ? ` · ${errors} in exception` : ''}`, headTone, totals: loopListTotalsLine(totals),
    rows, empty: '(no triggers)', state, width, height, colour });
}

/** Green = alive · red = stalled or its wake trigger in exception · grey = never ticked or off. */
export function loopAgentTone(entry: Pick<LoopAgentListEntry, 'state' | 'wake'>): LoopTone {
  if (entry.state === 'stalled' || needsAttention(entry.wake?.status)) return 'error';
  return entry.state === 'alive' ? 'ok' : 'idle';
}

/**
 * The «↻ loops (N)» screen — loop agents only: header, the totals line, the scroll position, then one line per agent
 * «● DSP            dsp · alive · tick 3m · unread 2 · wake done» — stalled agents and agents whose wake trigger is in exception first.
 */
export function loopAgentsListLines(space: string, entries: readonly LoopAgentListEntry[], totals: LoopListTotals, state: ListState, now: number, width: number, height: number, colour = true): ListScreen {
  const tones = entries.map(loopAgentTone);
  const bad = tones.filter((tone) => tone === 'error').length;
  const nameCells = Math.min(24, Math.max(0, ...entries.map((entry) => Bun.stringWidth(stageLabel(entry.address)))));
  const rows = entries.map((entry, at): ListRowText => {
    const tail = [entry.id, entry.state, `tick ${entry.lastTickAt ? ago(entry.lastTickAt, now) : '—'}`, ...(entry.level !== 'live' ? [`level ${entry.level}`] : []),
      ...(entry.unread ? [`unread ${entry.unread}`] : []), ...(entry.wake ? [`wake ${entry.wake.status ?? 'never fired'}`] : []),
      ...(needsAttention(entry.wake?.status) && firstLine(entry.wake?.error) ? [`✕ ${firstLine(entry.wake?.error)}`] : [])].join(' · ');
    return { id: entry.id, text: `${padCells(stageLabel(entry.address), nameCells)} ${tail}`, tone: tones[at]!, attention: tones[at] === 'error', haystack: `${entry.id} ${entry.address} ${entry.state}` };
  });
  const headTone: LoopTone = bad ? 'error' : tones.includes('ok') ? 'ok' : 'idle';
  return listScreen({ head: `● ${loopsListTitle(entries.length)} · ${space.toUpperCase()}${bad ? ` · ${bad} need a look` : ''}`, headTone, totals: loopListTotalsLine(totals),
    rows, empty: '(no loop agents)', state, width, height, colour });
}
