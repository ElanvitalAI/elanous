// OP-ELAN-VIEW (crown 12-09 12:1x «OP 엘란이 스페이스에서 안 보인다 · 엘란 TUI 개선을 OP 엘란도 혜택 입나»).
//
// S: OP is an organ (graphs/loop-agents/_organs/op/organ.yaml — captain COS ⊕ bottleneck doctor ⊕ org sensor ⊕ run doctor, plus
//    the landing auditor and CEO tick triggers writing <state>/elan/organs/op/*.jsonl), not one loop agent. `eln loop view OP` said
//    «no loop agent OP» and no els space showed the OP Elan, so the elan tab redesign (ELAN-VIEW-UX-1209) did not reach it.
// C: every member already writes its own ledger; missing was ONE reader that folds those ledgers into the same tab shape —
//    header card · KPI chips · «지금 가장 중요한 것» · one folded timeline · talk panel · member strip.
// A: graphs/policies/organ-view.yaml (which ledgers make an organ's view · the KPI chips · the captain) ⊕ this module:
//    collectOrganView (one read-only snapshot) · organHistoryEntries (the merged timeline as the history entries the loop tab draws)
//    · organElsRows (the `els ls` organs[] rows · kind=organ). The screen is tui/widgets/scenes/loop-agent-view.ts organHeader.
//
// 세 얼굴: 관측 = `eln loop view OP` (live tab · `--once` · `--json`) ⊕ `els loop open OP` ⊕ `els ls` organs[] / 판단 근거 = each
//   member's newest row against its own fresh_min (feed) or the organ's members_fresh_min (resident) · KPI against the feed's own
//   target / 수복과 인계 = «지금 가장 중요한 것» names the doctor's open episode owner and deadline · a member whose file is not in
//   the tree is grey «아직 착지 전» (its cell named) · an unreadable ledger is «모름», never a false 0.
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { hqSeatPath } from '../../hq/seats.js';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { historyStamp, type HistoryEntry, type HistoryKind, type HistoryTone } from './loop-history.js';

// ── policy (graphs/policies/organ-view.yaml) ─────────────────────────────────────────────────────────────────────────

export type FeedKind = 'cos-intake' | 'doctor-observations' | 'landing-audit' | 'ceo-ticks' | 'none';
const FEED_KINDS: readonly FeedKind[] = ['cos-intake', 'doctor-observations', 'landing-audit', 'ceo-ticks', 'none'];
export interface OrganFeed {
  readonly id: string; readonly label: string; readonly agent: string | null; readonly trigger: string | null; readonly kind: FeedKind;
  readonly log: string | null; readonly state: string | null; readonly freshMin: number; readonly landedBy: string; readonly cell: string | null;
}
export interface OrganKpi {
  readonly name: string; readonly label: string; readonly feed: string | null; readonly metric: string | null; readonly targetMetric: string | null;
  readonly source: 'feed' | 'unread' | 'open_episodes'; readonly atLeast: number | null; readonly atMost: number | null;
}
export interface OrganViewDecl {
  readonly id: string; readonly aliases: readonly string[]; readonly title: string; readonly seatRole: string; readonly space: string;
  readonly captain: string; readonly blockerFeed: string | null; readonly kpis: readonly OrganKpi[]; readonly feeds: readonly OrganFeed[];
  readonly timelineRows: number;
  /** OP-ELAN-VIEW-FU: the seat folder whose git branch the header shows (policy git_seat → hqSeatPath) · null = none. */
  readonly gitCwd: string | null;
  /** Mail peers of the organ's conversation (others fold into «기관 활동»). */
  readonly talkPeers: readonly string[];
  /** The els reconciler opens the organ tab when missing. */
  readonly autoOpen: boolean;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Parse the pack; a missing field throws naming it (no silent default). */
export function parseOrganViewPolicy(text: string): OrganViewDecl[] {
  const raw = parse(text) as { version?: unknown; organs?: Record<string, Record<string, unknown>> } | null;
  if (!raw || raw.version !== 1 || !raw.organs || typeof raw.organs !== 'object') throw new Error('organ-view policy: version must be 1 with organs:');
  return Object.entries(raw.organs).map(([id, o]) => {
    const need = (k: string): string => { const v = str(o[k]); if (!v) throw new Error(`organ-view policy: organs.${id}.${k} missing`); return v; };
    const feeds = (Array.isArray(o.feeds) ? o.feeds : []).map((f: Record<string, unknown>, k: number): OrganFeed => {
      const kind = str(f.kind) as FeedKind | null;
      if (!kind || !FEED_KINDS.includes(kind)) throw new Error(`organ-view policy: organs.${id}.feeds[${k}].kind must be one of ${FEED_KINDS.join(' · ')}`);
      const fresh = num(f.fresh_min);
      if (!fresh || fresh <= 0) throw new Error(`organ-view policy: organs.${id}.feeds[${k}].fresh_min must be a positive number`);
      const landedBy = str(f.landed_by);
      if (!landedBy) throw new Error(`organ-view policy: organs.${id}.feeds[${k}].landed_by missing`);
      return { id: str(f.id) ?? `feed${k}`, label: str(f.label) ?? str(f.id) ?? `feed${k}`, agent: str(f.agent), trigger: str(f.trigger), kind,
        log: str(f.log), state: str(f.state), freshMin: fresh, landedBy, cell: str(f.cell) };
    });
    const kpis = (Array.isArray(o.kpis) ? o.kpis : []).map((k: Record<string, unknown>): OrganKpi => {
      const source = (str(k.source) ?? 'feed') as OrganKpi['source'];
      if (!['feed', 'unread', 'open_episodes'].includes(source)) throw new Error(`organ-view policy: organs.${id}.kpis.${String(k.name)}.source unknown`);
      return { name: str(k.name) ?? 'kpi', label: str(k.label) ?? str(k.name) ?? 'kpi', feed: str(k.feed), metric: str(k.metric), targetMetric: str(k.target_metric),
        source, atLeast: num(k.at_least), atMost: num(k.at_most) };
    });
    const rows = num(o.timeline_rows);
    if (!rows || rows <= 0) throw new Error(`organ-view policy: organs.${id}.timeline_rows must be a positive number`);
    return { id, aliases: (Array.isArray(o.aliases) ? o.aliases : []).map(String), title: need('title'), seatRole: need('seat_role'), space: need('space'),
      captain: need('captain'), blockerFeed: str(o.blocker_feed), kpis, feeds, timelineRows: rows,
      gitCwd: str(o.git_seat) ? hqSeatPath(str(o.git_seat)!) : null,
      talkPeers: (Array.isArray(o.talk_peers) ? o.talk_peers : []).map(String), autoOpen: o.auto_open === true };
  });
}
export const organViewPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'organ-view.yaml');
export function loadOrganViewPolicy(path = organViewPolicyPath()): OrganViewDecl[] {
  if (!existsSync(path)) throw new Error(`organ-view policy missing: ${path}`);
  return parseOrganViewPolicy(readFileSync(path, 'utf8'));
}
/** The organ a view target names (an alias, case-insensitive · or `<id>-organ`) · null = not an organ (a loop agent target). */
export function findOrganView(decls: readonly OrganViewDecl[], target: string): OrganViewDecl | null {
  const t = target.trim().toLowerCase();
  return decls.find(d => d.id === t || `${d.id}-organ` === t || d.aliases.some(a => a.toLowerCase() === t)) ?? null;
}
/** The pane id a view tab runs (`loop view <id>-organ`) — distinct from every loop agent id. */
export const organViewTarget = (d: Pick<OrganViewDecl, 'id'>): string => `${d.id}-organ`;
/** The left-list tab title — the organ's simple name («OP» · crown 12-09 14:3x). The tab is found by its command, not its title. */
export const organTabTitle = (d: Pick<OrganViewDecl, 'title'>): string => d.title;

/** OP-ELAN-VIEW-FU: the git branch ⊕ dirty mark of a folder (read from git · null = not a repo / no git / timeout). */
export interface GitMark { readonly branch: string; readonly dirty: boolean }
export type GitReader = (cwd: string) => GitMark | null;
const GIT_TTL_MS = 60_000; // not-policy: a read cache (git status on a seat folder with big untracked dirs takes seconds)
const gitCache = new Map<string, { at: number; mark: GitMark | null }>();
export const readGitMark: GitReader = (cwd) => {
  const hit = gitCache.get(cwd);
  if (hit && Date.now() - hit.at < GIT_TTL_MS) return hit.mark;
  let mark: GitMark | null = null;
  if (existsSync(cwd)) {
    const git = (args: string[]): string | null => {
      const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 8_000 }); // not-policy: a read bound
      return r.status === 0 ? String(r.stdout ?? '') : null;
    };
    const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])?.trim();
    if (branch) {
      // dirty = any change git status shows (tracked ⊕ untracked — the «*» the old seat tab drew)
      const status = git(['status', '--porcelain', '--untracked-files=normal']);
      mark = { branch: branch === 'HEAD' ? `HEAD ${git(['rev-parse', '--short', 'HEAD'])?.trim() ?? ''}`.trim() : branch, dirty: !!status?.trim() };
    }
  }
  gitCache.set(cwd, { at: Date.now(), mark });
  return mark;
};
/** «OP * master» (dirty) · «OP master» (clean) · «OP» (no git). */
export const gitLabel = (name: string, g: GitMark | null): string => (g ? `${name}${g.dirty ? ' *' : ''} ${g.branch}` : name);

// ── organ.yaml members ───────────────────────────────────────────────────────────────────────────────────────────────

export interface OrganMemberDecl { readonly role: string; readonly agent: string; readonly label: string }
/** The resident members of graphs/loop-agents/_organs/<id>/organ.yaml (task members are not ticking things) ⊕ members_fresh_min. */
export function readOrganMembers(repo: string, id: string): { members: OrganMemberDecl[]; freshMin: number | null; path: string } {
  const path = join(repo, 'graphs', 'loop-agents', '_organs', id, 'organ.yaml');
  const j = parse(readFileSync(path, 'utf8')) as { members?: Array<Record<string, unknown>>; members_fresh_min?: unknown; policies?: Record<string, unknown> } | null;
  const members = (j?.members ?? []).filter(m => m.kind === 'resident' && str(m.agent))
    .map(m => ({ role: str(m.role) ?? 'member', agent: str(m.agent)!, label: str(m.label) ?? str(m.agent)! }));
  const ref = j?.members_fresh_min;
  const fresh = typeof ref === 'string' && ref.startsWith('$policies.') ? num(j?.policies?.[ref.slice('$policies.'.length)]) : num(ref);
  return { members, freshMin: fresh, path };
}

// ── ledgers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const TAIL_BYTES = 512 * 1024; // not-policy: read bound of one ledger tail
/** The newest JSON rows of a .jsonl (null = no file / unreadable). */
export function readJsonlTail(path: string, maxRows: number): Array<Record<string, unknown>> | null {
  let fd: number;
  try { fd = openSync(path, 'r'); } catch { return null; }
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift();
    const out: Array<Record<string, unknown>> = [];
    for (const l of lines.slice(-maxRows * 2)) { if (!l.trim()) continue; try { const v = JSON.parse(l) as unknown; if (v && typeof v === 'object') out.push(v as Record<string, unknown>); } catch { /* torn line */ } }
    return out.slice(-maxRows);
  } catch { return null; } finally { closeSync(fd); }
}
const readJson = (p: string): Record<string, unknown> | null => { try { const v = JSON.parse(readFileSync(p, 'utf8')) as unknown; return v && typeof v === 'object' ? v as Record<string, unknown> : null; } catch { return null; } };
/** A row's time as ISO (`at` ISO string or epoch ms) · null = none. */
export const rowAt = (r: Record<string, unknown>): string | null => {
  const a = r.at;
  if (typeof a === 'number' && Number.isFinite(a)) return new Date(a).toISOString();
  return typeof a === 'string' && Number.isFinite(Date.parse(a)) ? new Date(Date.parse(a)).toISOString() : null;
};
const one = (t: unknown): string => (typeof t === 'string' ? t : '').split('\n').map(l => l.trim()).find(Boolean)?.replace(/\s+/gu, ' ') ?? '';
const short = (t: string, n: number): string => (Array.from(t).length > n ? `${Array.from(t).slice(0, n - 1).join('')}…` : t);

/** One ledger row as a timeline fact: text · tone · the fold key (same key in one 30-minute window folds into «×n»). */
interface Fact { readonly at: string; readonly text: string; readonly tone: HistoryTone; readonly fold: string; readonly detail: readonly string[] }
const KIND_ICON: Readonly<Record<FeedKind, HistoryKind>> = { 'cos-intake': 'mail-in', 'doctor-observations': 'case', 'landing-audit': 'exec', 'ceo-ticks': 'tick', none: 'state' };

export const FEED_READERS: Readonly<Record<Exclude<FeedKind, 'none'>, (r: Record<string, unknown>, label: string) => Omit<Fact, 'at'>>> = {
  'cos-intake': (r, label) => {
    const decision = str(r.decision) ?? '?'; const owner = str(r.owner);
    return { text: `${label} 접수 · ${decision}${owner ? ` → ${owner}` : ''} · ${short(one(r.body), 70)}`, tone: r.wake === true ? 'warn' : 'plain',
      fold: `${decision}|${owner ?? ''}|${str(r.source) ?? ''}|${str(r.reason) ?? ''}`, detail: [`      근거 ${str(r.reason) ?? '-'} · ${str(r.source) ?? '-'} · ${str(r.grade) ?? '-'}`] };
  },
  'doctor-observations': (r, label) => {
    const outcome = str(r.outcome) ?? '?'; const cause = str(r.cause);
    const m = (r.metrics && typeof r.metrics === 'object' ? r.metrics : {}) as Record<string, unknown>;
    const lands = num(m.lands_per_hour); const greens = num(m.greens_per_hour);
    return { text: `${label} · ${outcome}${cause ? ` · ${cause}${num(m[cause]) !== null ? ` ${num(m[cause])}` : ''}` : ''}${lands !== null || greens !== null ? ` · 착지 ${lands ?? '?'}/h 초록 ${greens ?? '?'}/h` : ''}`,
      tone: outcome === 'prescribed' ? 'warn' : outcome === 'ongoing' ? 'warn' : outcome === 'failed' ? 'error' : outcome === 'verified' || outcome === 'clear' ? 'ok' : 'plain',
      fold: `${outcome}|${cause ?? ''}`, detail: [] };
  },
  'landing-audit': (r, label) => {
    const first = (r.first && typeof r.first === 'object' ? r.first : {}) as Record<string, unknown>;
    const acts = Array.isArray(r.acts) ? r.acts as Array<Record<string, unknown>> : [];
    const bad = acts.filter(a => a.rc !== 0 && a.rc !== null && a.rc !== undefined);
    return { text: `${label} · 거절 ${num(r.total) ?? '?'}/${num(r.window_min) ?? '?'}분 · 1위 ${str(first.class) ?? '-'} ${num(first.count) ?? ''} → ${str(first.owner) ?? '-'}${acts.length ? ` · 수리 ${acts.length}${bad.length ? ` (실패 ${bad.length})` : ''}` : ''}`,
      tone: bad.length ? 'error' : (num(r.total) ?? 0) > 0 ? 'warn' : 'ok', fold: `${str(first.class) ?? ''}|${bad.length ? 'bad' : 'ok'}`,
      detail: bad.slice(0, 2).map(a => `      ✕ ${str(a.act) ?? ''} #${num(a.pr) ?? ''} rc ${String(a.rc)} · ${short(one(a.out), 80)}`) };
  },
  'ceo-ticks': (r, label) => {
    const heal = (r.heal && typeof r.heal === 'object' ? r.heal : null) as Record<string, unknown> | null;
    const rc = r.rc;
    return { text: `${label} · ${heal ? `고침 ${str(heal.key) ?? '?'} (${str(heal.door) ?? '?'})${rc !== undefined ? ` rc ${String(rc)}` : ''}` : '고칠 것 없음'}`,
      tone: heal && rc !== 0 && rc !== undefined && rc !== null ? 'error' : heal ? 'warn' : 'ok', fold: heal ? `heal|${str(heal.key) ?? ''}` : 'quiet', detail: [] };
  },
};

/**
 * Pure: the members' rows (each feed's newest rows) → history entries, oldest first. Rows of one feed with the same fold key inside one
 * 30-minute window (KST) collapse into the newest with «×n» · ctrl+o shows each folded row. The caller's foldHistory draws the windows.
 */
export function organHistoryEntries(feeds: ReadonlyArray<{ feed: Pick<OrganFeed, 'id' | 'label' | 'kind'>; rows: ReadonlyArray<Record<string, unknown>> }>, maxRows: number, timeZone?: string): HistoryEntry[] {
  const facts: Array<Fact & { feed: string; kind: FeedKind }> = [];
  for (const { feed, rows } of feeds) {
    if (feed.kind === 'none') continue;
    const read = FEED_READERS[feed.kind];
    for (const r of rows) { const at = rowAt(r); if (at) facts.push({ at, feed: feed.id, kind: feed.kind, ...read(r, feed.label) }); }
  }
  facts.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const win = (iso: string): string => historyStamp(iso, timeZone).replace(/:(\d\d)$/u, (_m, mm: string) => (Number(mm) < 30 ? ':00' : ':30'));
  const groups = new Map<string, Array<(typeof facts)[number]>>();
  for (const f of facts) { const k = `${f.feed}|${win(f.at)}|${f.fold}`; groups.set(k, [...(groups.get(k) ?? []), f]); }
  const out: HistoryEntry[] = [];
  for (const f of facts) {
    const run = groups.get(`${f.feed}|${win(f.at)}|${f.fold}`)!;
    if (run[run.length - 1] !== f) continue;
    const many = run.length > 1;
    out.push({ key: `${f.feed}:${run[0]!.at}`, at: f.at, tone: f.tone, kind: KIND_ICON[f.kind], status: f.fold, subject: f.feed,
      lines: [`${historyStamp(f.at, timeZone)} ${f.text}${many ? ` ×${run.length} (${historyStamp(run[0]!.at, timeZone).slice(6)}부터)` : ''}`, ...f.detail,
        ...(many ? run.slice(0, -1).map(r => `      ${historyStamp(r.at, timeZone).slice(6)} ${r.text}`) : [])] });
  }
  return out.slice(-maxRows);
}

// ── snapshot ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** alive · stalled («멈춤») · never (no row yet) · unlanded (its file is not in the tree — «아직 착지 전»). */
export type OrganMemberState = 'alive' | 'stalled' | 'never' | 'unlanded';
export interface OrganMemberChip {
  readonly id: string; readonly label: string; readonly ref: string; readonly state: OrganMemberState;
  readonly lastAt: string | null; readonly ageMin: number | null; readonly freshMin: number; readonly cell: string | null;
}
export interface OrganViewSnapshot {
  readonly id: string; readonly target: string; readonly title: string; readonly seatRole: string; readonly space: string;
  readonly captain: { readonly agent: string; readonly label: string };
  readonly definedBy: string;
  readonly state: 'alive' | 'stalled' | 'never';
  readonly members: readonly OrganMemberChip[];
  readonly kpis: ReadonlyArray<{ readonly line: string; readonly ok: boolean | null }>;
  /** «지금 가장 중요한 것» — the doctor's open frontmost red stage · null = none open. */
  readonly blocker: string | null;
  readonly entries: readonly HistoryEntry[];
  /** OP-ELAN-VIEW-FU: the seat folder's git branch ⊕ dirty (null = none / unreadable). */
  readonly git: GitMark | null;
  /** Mail peers of the organ's conversation. */
  readonly talkPeers: readonly string[];
  /** Files/dirs whose change should redraw (each feed's ledger dir · resident homes). */
  readonly watch: readonly string[];
}

export interface CollectOrganInput {
  readonly repo: string; readonly stateRoot: string; readonly now: Date; readonly decl: OrganViewDecl;
  /** Unread mail to the addresses (null = the ledger is unreadable → «모름»). */
  readonly unread?: ((addresses: readonly string[]) => number | null) | null;
  /** Mail addresses whose unread count is the «미답» chip (default: the organ's id in capitals ⊕ the captain label). */
  readonly unreadAddresses?: readonly string[];
  readonly timeZone?: string;
  /** The git reader (sims inject one) · default readGitMark. */
  readonly git?: GitReader;
}

const ageOf = (iso: string | null, now: Date): number | null => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? Math.max(0, Math.round((now.getTime() - t) / 60_000)) : null; };
const memberState = (landed: boolean, age: number | null, fresh: number): OrganMemberState => (!landed ? 'unlanded' : age === null ? 'never' : age > fresh ? 'stalled' : 'alive');
const hhmm = (iso: string): string => historyStamp(iso, 'Asia/Seoul').slice(6);
const CLOSED = new Set(['closed', 'verified', 'resolved', 'done']);

/** One snapshot of one organ (read-only: no tick · no ack · no write). */
export function collectOrganView(i: CollectOrganInput): OrganViewSnapshot {
  const d = i.decl;
  const organ = readOrganMembers(i.repo, d.id);
  const residentFresh = organ.freshMin ?? 30; // not-policy: the organ.yaml members_fresh_min is the number; 30 only when it names none
  const feeds = d.feeds.map(f => {
    const landed = existsSync(join(i.repo, f.landedBy));
    const rows = f.log ? readJsonlTail(join(i.stateRoot, f.log), d.timelineRows) : null;
    return { feed: f, landed, rows: rows ?? [] };
  });
  const members: OrganMemberChip[] = [];
  const seenAgents = new Set<string>();
  // the organ.yaml order first (captain at the head), each joined with its feed when one names the same agent
  for (const m of organ.members) {
    const f = feeds.find(x => x.feed.agent === m.agent);
    seenAgents.add(m.agent);
    const tick = readJson(join(i.stateRoot, 'loop-agents', m.agent, 'last-tick.json'));
    const st = readJson(join(i.stateRoot, 'loop-agents', m.agent, 'state.json'));
    const fromFeed = f?.rows.length ? rowAt(f.rows[f.rows.length - 1]!) : null;
    const lastAt = [str(tick?.at), str(st?.lastTickAt), fromFeed].filter((x): x is string => !!x && Number.isFinite(Date.parse(x)))
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
    const landed = existsSync(join(i.repo, 'graphs', 'loop-agents', m.agent, 'agent.yaml'));
    const fresh = f?.feed.freshMin ?? residentFresh;
    const age = ageOf(lastAt, i.now);
    members.push({ id: f?.feed.id ?? m.agent, label: f?.feed.label ?? m.label, ref: `resident:${m.agent}`, state: memberState(landed, age, fresh), lastAt, ageMin: age, freshMin: fresh, cell: f?.feed.cell ?? null });
  }
  for (const f of feeds) {
    if (f.feed.agent && seenAgents.has(f.feed.agent)) continue;
    const lastAt = f.rows.length ? rowAt(f.rows[f.rows.length - 1]!) : null;
    const age = ageOf(lastAt, i.now);
    members.push({ id: f.feed.id, label: f.feed.label, ref: f.feed.trigger ? `trigger:${f.feed.trigger}` : `resident:${f.feed.agent ?? f.feed.id}`,
      state: memberState(f.landed, age, f.feed.freshMin), lastAt, ageMin: age, freshMin: f.feed.freshMin, cell: f.feed.cell });
  }
  // «지금 가장 중요한 것» = the blocker feed's open episode (the doctor's frontmost red stage · newest opened first)
  const bf = feeds.find(f => f.feed.id === d.blockerFeed);
  const bstate = bf?.feed.state ? readJson(join(i.stateRoot, bf.feed.state)) : null;
  const episodes = (Array.isArray(bstate?.episodes) ? bstate!.episodes as Array<Record<string, unknown>> : []).filter(e => !CLOSED.has(str(e.state) ?? ''));
  const ep = episodes.sort((a, b) => (num(b.opened) ?? 0) - (num(a.opened) ?? 0))[0] ?? null;
  const lastObs = bf?.rows.length ? bf.rows[bf.rows.length - 1]! : null;
  const metrics = (lastObs?.metrics && typeof lastObs.metrics === 'object' ? lastObs.metrics : {}) as Record<string, unknown>;
  let blocker: string | null = null;
  if (ep) {
    const metric = str(ep.metric);
    const due = str(ep.due_at);
    const over = due && Date.parse(due) < i.now.getTime();
    const exhausted = ep.exhausted_requested === true;
    const ageMin = exhausted && num(ep.opened) !== null ? Math.max(0, Math.round((i.now.getTime() - num(ep.opened)!) / 60_000)) : null;
    blocker = `✕ 가장 앞 빨강 = ${str(ep.stage) ?? '?'} · ${metric ?? '?'}${metric && num(metrics[metric]) !== null ? ` ${num(metrics[metric])}` : ''} · 주인 ${str(ep.owner) ?? '?'} · 처방 ${one(ep.action) || '?'}${due ? ` · 기한 ${hhmm(due)}${over ? ' 지남' : ''}` : ''}${num(ep.failures) ? ` · 실패 ${num(ep.failures)}` : ''}${str(ep.verify) ? ` · 확인 ${str(ep.verify)}` : ''}${ageMin !== null ? ` · 사다리 소진 ${ageMin}분` : ''}`;
  }
  // KPI chips (violated first is the renderer's · here: one line each with its own target)
  const feedLast = (id: string | null): Record<string, unknown> | null => {
    const f = feeds.find(x => x.feed.id === id);
    const r = f?.rows.length ? f.rows[f.rows.length - 1]! : null;
    return r?.metrics && typeof r.metrics === 'object' ? r.metrics as Record<string, unknown> : null;
  };
  const unreadAddrs = i.unreadAddresses ?? [d.id.toUpperCase()];
  const kpis = d.kpis.map(k => {
    let value: number | null = null; let from = '';
    if (k.source === 'feed') { const m = feedLast(k.feed); value = m && k.metric ? num(m[k.metric]) : null; from = k.feed ?? ''; }
    else if (k.source === 'unread') { value = i.unread ? i.unread(unreadAddrs) : null; from = `우편 ${unreadAddrs.join('·')}`; }
    else { value = bf?.feed.state ? (bstate ? episodes.length : null) : null; from = `${bf?.feed.label ?? '?'} 처방`; }
    const m = feedLast(k.feed);
    const least = k.targetMetric && m && num(m[k.targetMetric]) !== null ? num(m[k.targetMetric]) : k.atLeast;
    const ok = value === null ? null : least !== null ? value >= least : k.atMost !== null ? value <= k.atMost : null;
    const target = least !== null ? `≥${least}` : k.atMost !== null ? (k.atMost === 0 ? '=0' : `≤${k.atMost}`) : '';
    return { line: `${k.label} ${value ?? '?'}${target ? ` (목표 ${target})` : ''} (from: ${from})`, ok };
  });
  const captainChip = members.find(m => m.ref === `resident:${d.captain}`);
  const state: OrganViewSnapshot['state'] = !captainChip || captainChip.state === 'never' || captainChip.state === 'unlanded' ? 'never' : captainChip.state === 'stalled' ? 'stalled' : 'alive';
  const watch = [...new Set(feeds.flatMap(f => (f.feed.log ? [join(i.stateRoot, f.feed.log, '..')] : [])).concat(organ.members.map(m => join(i.stateRoot, 'loop-agents', m.agent))))];
  return {
    id: d.id, target: organViewTarget(d), title: d.title, seatRole: d.seatRole, space: d.space,
    captain: { agent: d.captain, label: captainChip?.label ?? d.captain }, definedBy: `graphs/loop-agents/_organs/${d.id}/organ.yaml`,
    state, members, kpis, blocker,
    git: d.gitCwd ? (i.git ?? readGitMark)(d.gitCwd) : null, talkPeers: d.talkPeers,
    entries: organHistoryEntries(feeds.filter(f => f.landed).map(f => ({ feed: f.feed, rows: f.rows })), d.timelineRows, i.timeZone),
    watch,
  };
}

// ── els ls rows (kind=organ) ─────────────────────────────────────────────────────────────────────────────────────────

export interface OrganElsRow {
  readonly kind: 'organ'; readonly organ: string; readonly target: string; readonly title: string;
  readonly workspace: string; readonly workspaceId: string | null; readonly state: OrganViewSnapshot['state'];
  readonly members: { readonly alive: number; readonly total: number; readonly unlanded: number };
  readonly viewTab: string | null;
}
/** Every declared organ view as an `els ls` organs[] row (its view tab when one is open). */
export function organElsRows(i: { repo: string; stateRoot: string; now: Date; decls: readonly OrganViewDecl[];
  listing: { readonly workspaces?: ReadonlyArray<{ readonly id?: string; readonly name?: string }>; readonly panes?: ReadonlyArray<{ readonly command?: readonly string[]; readonly state?: string; readonly address?: string; readonly tab?: string }> } }): OrganElsRow[] {
  return i.decls.map(d => {
    const s = collectOrganView({ repo: i.repo, stateRoot: i.stateRoot, now: i.now, decl: d, git: () => null });
    const ws = (i.listing.workspaces ?? []).find(w => w.name === d.space) ?? (i.listing.workspaces ?? []).find(w => w.id === d.space);
    const target = organViewTarget(d);
    const pane = (i.listing.panes ?? []).find(p => p.state !== 'exited' && (p.command ?? []).some((c, k, all) => c === 'view' && all[k - 1] === 'loop' && all[k + 1] === target));
    return { kind: 'organ' as const, organ: d.id, target, title: organTabTitle(d), workspace: ws?.name ?? d.space, workspaceId: ws?.id ?? null, state: s.state,
      members: { alive: s.members.filter(m => m.state === 'alive').length, total: s.members.length, unlanded: s.members.filter(m => m.state === 'unlanded').length },
      viewTab: pane ? pane.address ?? pane.tab ?? null : null };
  });
}
