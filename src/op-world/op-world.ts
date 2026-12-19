// COACH-CONTEXT-AUTO-INJECT — the OP world model («WORLD» block) (CEO 11-26 01:1x).
// S: eln OP did not know the current release board, the new org (11-25), or what the Claude OP coach did outside it.
//    The coach patched this by hand-writing seat-state/OP/WORLD-NOW.md.
// C: a hand-written page goes stale within the hour and nothing put it into the OP turn.
// Q: what does every OP turn need to know about the world, computed from facts, in ≤40 lines?
// A: `collectWorldFacts` reads the existing fact sources (current-version resolver · release checklist · release graph
//    last tick · org map or federation.yaml roles · git log origin/main · ✋ ladder · coach ledger); `renderWorldBlock`
//    is pure and prints «unknown» for any missing fact. The block rides the volatile tail of each seat turn for the
//    opted-in seats (default OP · `ELANOUS_WORLD_SEATS=OP,TC` widens it), and `eln op world --write` (run by the pulse)
//    regenerates WORLD-NOW.md from the same facts.
// Faces: observe = `op-world` debug rows (facts missing · chars) · judge = the block itself · heal = every reader fails
//    open to «unknown»; the block never throws into a turn.
import { isOpPoolOwner } from './op-pool.js';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { coachCursorPath, coachDelta, coachLedgerPath, readCoachActions, readCoachCursor, writeCoachCursor, type CoachDelta } from './coach-ledger.js';

export const WORLD_MAX_LINES = 64;
export const WORLD_TARGET = { landedPerH: 10, greenPerH: 10 } as const;

export interface WorldFacts {
  release: { version: string; source: string; cutAt: string | null; publishAt: string | null; published: boolean } | null;
  board: { total: number; green: number; yellow: number; owners: Array<[string, number]>; opPool: number } | null;
  graph: { mode: string | null; hardStop: string | null; done: boolean } | null;
  org: { source: string; lines: string[] } | null;
  rate: { landed1h: number | null; green1h: number | null } | null;
  handsOpen: number | null;
  coach: CoachDelta | null;
  /** OP-WORLD-LENS — the world card lines (world-lens.ts · cached) · absent = not collected. */
  lens?: string[] | null;
  /** MAIL-DEAD-ADDRESS-GUARD ② — «X waits on a party that cannot answer» (fed snapshot latest.json) · absent = not read. */
  waitingMissing?: string[] | null;
  /** WORK-BLOCK-CLOCK ③ — «open blocks N: TC 143 · …» (fed snapshot latest.json openBlocks) · absent = not read. */
  openBlocks?: string | null;
  /** OP-TURN-STATE-FIRST — the saved snapshot's top-blocker line ⊕ KPI line (the same lines all five overview tools print). */
  top?: string[] | null;
  /** LIAISON-MAP (C) — the shared situation line ⊕ the weakest KPI-tree stage (kit/liaison · <snapshots>/situation.json) — the same
   *  two lines every coordinator · loop agent · OP turn carries · absent / '' = not read. */
  situation?: string | null;
  /** RECIPE-BOOK — up to three recipe lines for the live signals (top blocker · anomalies · throughput verdict) · absent = not read. */
  recipes?: string[] | null;
  /** DIR-WORLD-UNMEASURED — situation.json's own clock ⊕ the KPI targets it carries ⊕ the stale bound (op-world.yaml
   *  top_blocker.snapshot_stale_min — the same bound the top-blocker line uses) · absent = not read. */
  situationMeta?: { at: string | null; targets: { landedPerH: number; greenPerH: number } | null; staleMin: number } | null;
}

const UNKNOWN = 'unknown';

/** «HH:MM» when on the same local day as `now`, else «MM-DD HH:MM» (local = UTC + tzOffsetMin). */
export function worldTime(iso: string | null | undefined, now: Date, tzOffsetMin: number): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms)) return UNKNOWN;
  const d = new Date(ms + tzOffsetMin * 60_000);
  const n = new Date(now.getTime() + tzOffsetMin * 60_000);
  const p = (x: number) => String(x).padStart(2, '0');
  const hm = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  const same = d.getUTCFullYear() === n.getUTCFullYear() && d.getUTCMonth() === n.getUTCMonth() && d.getUTCDate() === n.getUTCDate();
  return same ? hm : `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${hm}`;
}

const one = (s: string, max: number) => { const t = s.replace(/\s+/gu, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

/** Pure: the WORLD block (≤ WORLD_MAX_LINES lines). Missing facts print «unknown». */
export function renderWorldBlock(f: WorldFacts, now: Date, tzOffsetMin: number = -now.getTimezoneOffset()): string {
  const t = (iso: string | null | undefined) => worldTime(iso, now, tzOffsetMin);
  const lines: string[] = [`## WORLD — computed from facts at ${t(now.toISOString())} (not hand-written · re-read sources before acting)`];
  // OP-TURN-STATE-FIRST — first: the ONE ranked blocker (AUTO = a door already handles it · OP = this turn's first action).
  // DIR-WORLD-UNMEASURED — an unread or old situation is said out loud (a blank reads as «nothing wrong»; an old line reads as now).
  if (f.situation === null) lines.push('- 📊 상황: 미측정 (situation.json 읽기 실패 — eln fed snapshot · 빈칸을 «0»·«이상 없음»으로 읽지 마라)');
  else if (f.situation) {
    const m = f.situationMeta;
    const ageMin = m?.at ? (now.getTime() - Date.parse(m.at)) / 60_000 : NaN;
    if (!m || !Number.isFinite(m.staleMin) || !Number.isFinite(ageMin)) {
      // The age could not be judged (meta unread · policy unreadable · no clock) — say so; never present it as current.
      lines.push('- ⚠ 상황 나이 미측정 — 낡음 판정 불가 · 아래 📊 줄이 지금 값이라고 가정하지 마라 · eln fed snapshot 으로 다시 읽어라');
    } else if (ageMin > m.staleMin) {
      lines.push(`- ⚠ 상황 낡음: ${Math.round(ageMin)}분 전 값(기준 ≤${m.staleMin}분) — 아래 📊 줄은 지금이 아니다 · eln fed snapshot 으로 다시 읽어라`);
    }
    lines.push(...f.situation.split('\n').map(l => `- 📊 ${l}`));
  }
  // DIR-WORLD-UNMEASURED — sources that were read and failed, in one line (absent = not read on this path).
  const unmeasured = ([['waiting-on-missing', f.waitingMissing], ['open blocks', f.openBlocks], ['recipes', f.recipes], ['world card', f.lens]] as Array<[string, unknown]>)
    .filter(([, v]) => v === null).map(([k]) => k);
  if (unmeasured.length) lines.push(`- ⚠ 미측정 원천: ${unmeasured.join(' · ')} — 읽기 실패(빈칸 ≠ 없음 · eln fed snapshot · eln op world 로 재확인)`);
  if (f.top && f.top.length) lines.push(...f.top.map(l => `- ${l.trimStart()}`));
  else if (f.top === null) lines.push('- 🎯 Top blocker: unknown (no saved fed snapshot — eln fed snapshot)');
  // RECIPE-BOOK — the recipes for the signals now ride right under the top blocker (graphs/recipes · eln recipe show <id>).
  if (f.recipes && f.recipes.length) lines.push(...f.recipes);
  // WORK-BLOCK-CLOCK ③ — first: cells an open `work block` keeps off the pool, by awaited seat (supply OP owns).
  if (f.openBlocks) lines.push(`- ⛔ ${f.openBlocks} — an unanswered block opens a case (awaited coordinator), climbs to OP, then is released to the pool (graphs/policies/work-pull.yaml block.clock)`);
  // MAIL-DEAD-ADDRESS-GUARD ② — first: seats waiting on a party nobody answers for (the traffic mismatch OP owns).
  if (f.waitingMissing && f.waitingMissing.length) {
    lines.push(`- ⚠ waiting-on-missing-party ${f.waitingMissing.length}: a seat waits on someone who cannot answer — route it to the answering party (case owner = its coordinator · 30m → OP)`);
    for (const w of f.waitingMissing.slice(0, 3)) lines.push(`  ${one(w, 200)}`);
    if (f.waitingMissing.length > 3) lines.push(`  … ${f.waitingMissing.length - 3} more — eln fed snapshot --anomalies`);
  }
  // Release
  if (f.release) {
    const r = f.release;
    const stale: string[] = [];
    if (r.published) stale.push('already published');
    else if (r.publishAt && Date.parse(r.publishAt) < now.getTime()) stale.push('publish time passed');
    lines.push(`- Release: ${r.version} (from ${r.source}) · cut ${t(r.cutAt)} · publish ${t(r.publishAt)}${stale.length ? ` · ⚠ STALE: ${stale.join(', ')} — check the next plan` : ''}`);
  } else lines.push(`- Release: ${UNKNOWN}`);
  // Board
  if (f.board) {
    const b = f.board;
    const owners = b.owners.slice(0, 6).map(([o, n]) => `${o} ${n}`).join(' · ') || 'none';
    lines.push(`- Board: ${b.green} green / ${b.yellow} yellow / ${b.total} total · open owners: ${owners}`);
    if (b.opPool > 0) lines.push(`  OP pool: ${b.opPool} open cell(s) · pull eligibility depends on work-next rules`);
  } else lines.push(`- Board: ${UNKNOWN}`);
  // Graph
  if (f.graph) lines.push(`- Release graph: mode ${f.graph.mode ?? UNKNOWN} · ${f.graph.hardStop ? `HARD STOP: ${one(f.graph.hardStop, 100)}` : f.graph.done ? 'finished' : 'running/open'}`);
  else lines.push(`- Release graph: ${UNKNOWN}`);
  // Rate
  const rate = (v: number | null | undefined, target: number) => (v === null || v === undefined ? `${UNKNOWN}/${target}` : `${v}/${target}${v < target ? ' ↓' : ''}`);
  // DIR-WORLD-UNMEASURED — the target is the one the situation carries (throughput-targets · world ledger); the code constant is
  // only a labelled fallback (12-19: the block printed «target 10/10» under a situation line saying 50/30).
  const tg = f.situationMeta?.targets ?? null;
  const target = tg ?? WORLD_TARGET;
  lines.push(`- Last 1h: landed ${rate(f.rate?.landed1h, target.landedPerH)} · green ${rate(f.rate?.green1h, target.greenPerH)} (target ${target.landedPerH}/${target.greenPerH}${tg ? '' : ' · 정본 목표 미측정 — 코드 기본값'})`);
  lines.push(`- ✋ open: ${f.handsOpen ?? UNKNOWN}`);
  // Org
  if (f.org && f.org.lines.length) {
    lines.push(`- Org (${f.org.source}):`);
    for (const l of f.org.lines.slice(0, 6)) lines.push(`  ${one(l, 160)}`);
  } else lines.push(`- Org: ${UNKNOWN}`);
  // Coach
  if (!f.coach) lines.push(`- Coach actions: ${UNKNOWN}`);
  else if (!f.coach.total) lines.push('- Coach actions: none recorded');
  else {
    const c = f.coach;
    lines.push(`- Coach actions (outside eln OP): ${c.fresh} new since your last turn · latest ${c.shown.length} of ${c.total}${c.freshOmitted ? ` · ${c.freshOmitted} more new not shown (eln coach list)` : ''}`);
    for (const a of c.shown) {
      lines.push(`  ${a.fresh ? 'NEW ' : ''}${t(a.at)} ${a.by}: ${one(a.what, 140)}${a.why ? ` — why: ${one(a.why, 80)}` : ''}${a.next ? ` — next: ${one(a.next, 80)}` : ''}`);
    }
  }
  // OP-WORLD-LENS — the ledger-driven card rides after the coach lines (its own line cap stays inside the block cap).
  if (f.lens && f.lens.length) lines.push(...f.lens);
  if (f.board?.opPool) lines.push(`  OP owns ${f.board.opPool} open cell(s). Eligible hands can claim work with eln work next, subject to work-next rules.`);
  return lines.slice(0, WORLD_MAX_LINES).join('\n');
}

// ── live fact readers (each fails open to null) ───────────────────────────────────────────────

export interface WorldDeps {
  now?: Date;
  hqRoot?: string;
  instanceRoot?: string;
  ledgerRoot?: string;
  repoRoot?: string;
  seat?: string;
  /** Advance the seat's coach cursor after reading (a turn did see the delta). */
  advanceCursor?: boolean;
  /** Include the OP world card (cached · world-lens.ts). Default: only for the live roots (no explicit instanceRoot). */
  withLens?: boolean;
  coachCap?: number;
  /** LIAISON-MAP (C) — where situation.json lives (default: the fed snapshots dir, for the live roots only). */
  situationDir?: string;
}

const req = <T>(p: string): T => require(p) as T;
const seatOf = (owner: string | undefined) => (owner ?? '').split(/[/:\s]/u)[0]?.toUpperCase() ?? '';

function readRelease(hqRoot: string, ledgerRoot: string | undefined): WorldFacts['release'] {
  try {
    const { resolveCurrentVersion } = req<typeof import('../ops-dashboard/current-version.js')>('../ops-dashboard/current-version.js');
    const c = resolveCurrentVersion({ hqRoot, ...(ledgerRoot ? { ledgerRoot } : {}) });
    return { version: c.version, source: c.source, cutAt: c.schedule?.cutAt ?? null, publishAt: c.schedule?.publishAt ?? null, published: c.published };
  } catch { return null; }
}

export function boardOf(items: ReadonlyArray<{ status: string; owner?: string; updatedAt?: string }>, now: Date): { board: NonNullable<WorldFacts['board']>; green1h: number } {
  const owners = new Map<string, number>();
  let green = 0; let yellow = 0; let opPool = 0; let green1h = 0;
  for (const i of items) {
    if (i.status === 'green' || i.status === 'done') {
      green++;
      if (i.status === 'green' && i.updatedAt && now.getTime() - Date.parse(i.updatedAt) <= 3_600_000) green1h++;
      continue;
    }
    if (i.status === 'yellow') yellow++;
    const s = seatOf(i.owner) || '(none)';
    owners.set(s, (owners.get(s) ?? 0) + 1);
    if (isOpPoolOwner(i.owner)) opPool++;
  }
  return { board: { total: items.length, green, yellow, owners: [...owners].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])), opPool }, green1h };
}

function readBoard(version: string, ledgerRoot: string | undefined, now: Date): { board: WorldFacts['board']; green1h: number | null } {
  try {
    const { listChecklist } = req<typeof import('../release-loop/checklist.js')>('../release-loop/checklist.js');
    const items = listChecklist(version, ledgerRoot).items;
    const r = boardOf(items, now);
    return { board: r.board, green1h: r.green1h };
  } catch { return { board: null, green1h: null }; }
}

function readGraph(instanceRoot: string, version: string | null): WorldFacts['graph'] {
  try {
    const p = join(instanceRoot, 'release-graph', 'last-tick.json');
    if (!existsSync(p)) return null;
    const tick = JSON.parse(readFileSync(p, 'utf8')) as { runs?: Array<{ version?: string; mode?: string; done?: boolean; hardStop?: { reason?: string } | string | null }> };
    const runs = tick.runs ?? [];
    const run = runs.find(r => r.version === version) ?? runs.find(r => version !== null && String(r.version ?? '').startsWith(version)) ?? null;
    if (!run) return null;
    const hs = run.hardStop;
    return { mode: run.mode ?? null, hardStop: hs ? (typeof hs === 'string' ? hs : hs.reason ?? 'yes') : null, done: !!run.done };
  } catch { return null; }
}

export function orgLinesFromMap(org: { seats?: Record<string, { role?: string }>; spaces?: Record<string, { leader?: string; advisor?: string; steward?: string }> }): string[] {
  const seats = Object.entries(org.seats ?? {}).map(([s, v]) => `${s}=${v.role ?? '?'}`).join(' · ');
  const spaces = Object.entries(org.spaces ?? {}).map(([n, v]) => `${n}:${v.leader ?? '?'}${v.advisor ? `+${v.advisor}` : ''}${v.steward ? `/${v.steward}` : ''}`).join(' · ');
  return [seats ? `seats: ${seats}` : '', spaces ? `spaces: ${spaces}` : ''].filter(Boolean);
}

function readOrg(hqRoot: string): WorldFacts['org'] {
  // `eln org show` (#40179) when installed; the module path stays a runtime string so this file builds without it.
  try {
    const modPath = '../org/org-map.js';
    const mod = req<{ loadOrgMap?: (d: { cwd?: string }) => { org: Parameters<typeof orgLinesFromMap>[0] } }>(modPath);
    if (typeof mod.loadOrgMap === 'function') {
      const lines = orgLinesFromMap(mod.loadOrgMap({ cwd: hqRoot }).org);
      if (lines.length) return { source: 'eln org show', lines };
    }
  } catch { /* not installed */ }
  try {
    const { loadDeclaredSeatRoles } = req<typeof import('../msg/hand-raise-ladder.js')>('../msg/hand-raise-ladder.js');
    const roles = loadDeclaredSeatRoles({ cwd: hqRoot });
    const entries = Object.entries(roles);
    if (entries.length) return { source: 'federation.yaml roles', lines: [`seats: ${entries.map(([s, r]) => `${s}=${r}`).join(' · ')}`] };
  } catch { /* fall through to the raw read */ }
  // A declaration the strict parser rejects still names its seats — read the raw YAML seat roles.
  try {
    const p = join(hqRoot, '.elanous', 'federation.yaml');
    if (!existsSync(p)) return null;
    const { parse } = req<typeof import('yaml')>('yaml');
    const raw = parse(readFileSync(p, 'utf8')) as { seats?: Record<string, { role?: unknown }>; hq?: { coordinator?: unknown } };
    const byRole = new Map<string, string[]>();
    for (const [id, v] of Object.entries(raw?.seats ?? {})) {
      const role = typeof v?.role === 'string' ? v.role : '?';
      byRole.set(role, [...(byRole.get(role) ?? []), id]);
    }
    if (!byRole.size) return null;
    const lines = [...byRole].sort((a, b) => a[1].length - b[1].length)
      .map(([role, ids]) => (ids.length > 8 ? `${role}: ${ids.length} seats` : `${role}: ${ids.join(', ')}`)).slice(0, 6);
    return { source: 'federation.yaml roles (raw)', lines };
  } catch { return null; }
}

/** Lands in the last hour — first-parent main «(#N)» through `gitLandFacts`, the same source as `eln fed kpi` (a bulletin
 *  read «main 착지 0» from another window while 7 had landed · 11-27). null = no git dir. */
function readLanded1h(gitDir: string, now: Date): number | null {
  try {
    if (!existsSync(gitDir)) return null;
    const { gitLandFacts } = req<typeof import('../fed-state/kpi.js')>('../fed-state/kpi.js');
    return new Set(gitLandFacts(new Date(now.getTime() - 3_600_000), now, gitDir).map(f => f.ref)).size;
  } catch { return null; }
}

function gitDirOf(repoRoot: string | undefined, hqRoot: string): string {
  if (repoRoot) return existsSync(join(repoRoot, '.git')) ? join(repoRoot, '.git') : repoRoot;
  return process.env.ELANOUS_FED_GIT_DIR || join(hqRoot, 'repo.git');
}

function readHandsOpen(now: Date): number | null {
  try {
    const { openMsgStoreReadOnly, defaultMsgStorePath } = req<typeof import('../msg/msg-store.js')>('../msg/msg-store.js');
    const { openHands } = req<typeof import('../msg/hand-raise-ladder.js')>('../msg/hand-raise-ladder.js');
    const path = defaultMsgStorePath();
    if (!existsSync(path)) return null;
    const store = openMsgStoreReadOnly(path);
    try { return openHands(store, { now: now.getTime() }).length; } finally { store.close(); }
  } catch { return null; }
}

function defaultInstanceRoot(): string | null {
  try { return req<typeof import('../instance/resolve.js')>('../instance/resolve.js').effectiveInstanceRoot(); } catch { return null; }
}
function defaultLedgerRoot(): string | undefined {
  try { return req<typeof import('../instance/resolve.js')>('../instance/resolve.js').releaseLedgerRoot(); } catch { return undefined; }
}
export function defaultHqRoot(): string { return join(homedir(), 'elanous-hq'); }

/** Reads the coach delta for a seat; advances the cursor when asked. */
export function readCoach(instanceRoot: string | null, seat: string, advance: boolean, cap = 5): CoachDelta | null {
  if (!instanceRoot) return null;
  try {
    const rows = readCoachActions(coachLedgerPath(instanceRoot));
    const cursorPath = coachCursorPath(instanceRoot, seat);
    const delta = coachDelta(rows, readCoachCursor(cursorPath), cap);
    const last = rows[rows.length - 1];
    if (advance && last) writeCoachCursor(cursorPath, { lastId: last.id, lastAt: last.at });
    return delta;
  } catch { return null; }
}

/** WORK-BLOCK-CLOCK ③ — the open-block line of the last saved fed snapshot (null = unreadable · none open = null). */
function readOpenBlocks(): string | null {
  try {
    const { snapshotDir } = req<typeof import('../fed-observe/fed-observe-cli.js')>('../fed-observe/fed-observe-cli.js');
    const { openBlocksLine } = req<typeof import('../fed-state/block-clock.js')>('../fed-state/block-clock.js');
    const snap = JSON.parse(readFileSync(join(snapshotDir(), 'latest.json'), 'utf8')) as { openBlocks?: import('../fed-state/block-clock.js').OpenBlockCounts | null };
    // '' = read, a valid zero · null = unreadable or the field missing/null (DIR-WORLD-UNMEASURED: the two must not look alike).
    return openBlocksFact(snap.openBlocks, openBlocksLine);
  } catch { return null; }
}

/** DIR-WORLD-UNMEASURED — the open-block fact: null = unmeasured (missing · null · total not a non-negative integer) ·
 *  '' = a valid zero · else the line. Pure (r1 musts: missing/null/negative must never read as «none open»). */
export function openBlocksFact<T extends { total?: unknown }>(ob: T | null | undefined, line: (o: T) => string): string | null {
  if (!ob || typeof ob.total !== 'number' || !Number.isInteger(ob.total) || ob.total < 0) return null;
  return ob.total === 0 ? '' : line(ob);
}

/** The waiting-on-missing-party anomalies of the last saved fed snapshot (null = unreadable). */
/** OP-TURN-STATE-FIRST — the saved snapshot's top-blocker lines (null = unreadable · [] = the snapshot carries none). */
function readTop(now: Date): string[] | null {
  try {
    const { savedTopBlockerLines } = req<typeof import('../fed-observe/fed-observe-cli.js')>('../fed-observe/fed-observe-cli.js');
    const lines = savedTopBlockerLines({ now });
    return lines.length ? lines : null;
  } catch { return null; }
}

/** LIAISON-MAP (C) — the shared situation lines (kit/liaison situationBlock) · null = unreadable. */
export function readSituation(dir?: string): string | null {
  try {
    const k = req<typeof import('../kit/liaison/index.js')>('../kit/liaison/index.js');
    const d = dir ?? req<typeof import('../fed-observe/fed-observe-cli.js')>('../fed-observe/fed-observe-cli.js').snapshotDir();
    return k.situationBlock(d, undefined, { recipe: false }) || null;
  } catch { return null; }
}

/** DIR-WORLD-UNMEASURED — situation.json's clock ⊕ targets ⊕ the stale bound (null = situation.json unreadable). */
export function readSituationMeta(dir?: string, policyText?: string): NonNullable<WorldFacts['situationMeta']> | null {
  try {
    const d = dir ?? req<typeof import('../fed-observe/fed-observe-cli.js')>('../fed-observe/fed-observe-cli.js').snapshotDir();
    const s = JSON.parse(readFileSync(join(d, 'situation.json'), 'utf8')) as { at?: unknown; targets?: { lands_per_hour?: unknown; greens_per_hour?: unknown } };
    const { parseTopBlockerPolicy } = req<typeof import('../kit/top-blocker/index.js')>('../kit/top-blocker/index.js');
    let text = policyText;
    if (text === undefined) { try { text = readFileSync(req<typeof import('./world-lens.js')>('./world-lens.js').lensPolicyPath(), 'utf8'); } catch { text = ''; } }
    const staleMin = parseTopBlockerPolicy(text).snapshotStaleMin;
    const l = s.targets?.lands_per_hour; const g = s.targets?.greens_per_hour;
    const targets = typeof l === 'number' && typeof g === 'number' ? { landedPerH: l, greenPerH: g } : null;
    return { at: typeof s.at === 'string' ? s.at : null, targets, staleMin };
  } catch { return null; }
}

/** RECIPE-BOOK — the live signals (saved fed snapshot top kind ⊕ anomaly rules ⊕ the pulse's last throughput verdict) → recipe lines. */
function readRecipes(instanceRoot: string | null): string[] | null {
  try {
    const { snapshotDir } = req<typeof import('../fed-observe/fed-observe-cli.js')>('../fed-observe/fed-observe-cli.js');
    const { recipeContextLines, snapshotSignals } = req<typeof import('../kit/recipe-book/index.js')>('../kit/recipe-book/index.js');
    // RECIPE-REACH — one snapshot reader for every door (kit/recipe-book snapshotSignals).
    const live = snapshotSignals(snapshotDir());
    if (instanceRoot) {
      try {
        const text = readFileSync(join(instanceRoot, 'loops', 'throughput-controller.jsonl'), 'utf8');
        const last = text.slice(-65_536 /* not-policy: tail bytes of the verdict ledger */).trim().split('\n').reverse().flatMap(l => { try { return [JSON.parse(l) as { verdict?: string; lever?: string }]; } catch { return []; } }).find(r => typeof r.verdict === 'string');
        if (last?.verdict) live.push({ source: 'pulse', value: last.verdict });
        if (last?.lever) live.push({ source: 'pulse', value: last.lever });
      } catch { /* no verdict ledger */ }
    }
    return live.length ? recipeContextLines(live) : [];
  } catch { return null; }
}

function readWaitingMissing(): string[] | null {
  try {
    const { snapshotDir } = req<typeof import('../fed-observe/fed-observe-cli.js')>('../fed-observe/fed-observe-cli.js');
    const snap = JSON.parse(readFileSync(join(snapshotDir(), 'latest.json'), 'utf8')) as { anomalies?: Array<{ rule?: string; why?: string }> };
    return (snap.anomalies ?? []).filter(a => a.rule === 'waiting-on-missing-party' && typeof a.why === 'string').map(a => a.why as string);
  } catch { return null; }
}

export function collectWorldFacts(deps: WorldDeps = {}): WorldFacts {
  const now = deps.now ?? new Date();
  const hqRoot = deps.hqRoot ?? defaultHqRoot();
  const instanceRoot = deps.instanceRoot ?? defaultInstanceRoot();
  const ledgerRoot = deps.ledgerRoot ?? defaultLedgerRoot();
  const release = readRelease(hqRoot, ledgerRoot);
  const { board, green1h } = release ? readBoard(release.version, ledgerRoot, now) : { board: null, green1h: null };
  const landed1h = readLanded1h(gitDirOf(deps.repoRoot, hqRoot), now);
  let lens: string[] | null | undefined;
  if (deps.withLens ?? deps.instanceRoot === undefined) {
    try { lens = req<typeof import('./world-lens.js')>('./world-lens.js').lensLinesForTurn(instanceRoot, deps.seat ?? 'OP', now, deps.advanceCursor ?? false); }
    catch { lens = null; }
  }
  return {
    release, board,
    graph: instanceRoot ? readGraph(instanceRoot, release?.version ?? null) : null,
    org: readOrg(hqRoot),
    rate: landed1h === null && green1h === null ? null : { landed1h, green1h },
    handsOpen: readHandsOpen(now),
    ...(deps.instanceRoot === undefined && deps.hqRoot === undefined ? { waitingMissing: readWaitingMissing(), openBlocks: readOpenBlocks(), top: readTop(now), recipes: readRecipes(instanceRoot) } : {}),
    ...(deps.situationDir !== undefined || (deps.instanceRoot === undefined && deps.hqRoot === undefined) ? { situation: readSituation(deps.situationDir), situationMeta: readSituationMeta(deps.situationDir) } : {}),
    coach: readCoach(instanceRoot, deps.seat ?? 'OP', deps.advanceCursor ?? false, deps.coachCap ?? 5),
    ...(lens !== undefined ? { lens } : {}),
  };
}

// ── seat opt-in + turn injection ─────────────────────────────────────────────────────────────

/** Seats that get WORLD on every turn. Default OP only; `ELANOUS_WORLD_SEATS=OP,TC` opts others in (`none` = off). */
export function worldSeats(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = env.ELANOUS_WORLD_SEATS?.trim();
  if (raw === undefined || raw === '') return new Set(['OP']);
  if (raw.toLowerCase() === 'none') return new Set();
  return new Set(raw.split(',').map(s => s.trim().toUpperCase()).filter(Boolean));
}

let cache: { seat: string; at: number; facts: WorldFacts } | null = null;
const CACHE_MS = 60_000;

/** The volatile WORLD block for this seat's turn ('' when the seat is not opted in). Never throws. */
export function worldBlockForSeatTurn(seat: string, deps: WorldDeps & { env?: NodeJS.ProcessEnv } = {}): string {
  try {
    if (!worldSeats(deps.env).has(seat.toUpperCase())) return '';
    const now = deps.now ?? new Date();
    let facts: WorldFacts;
    if (cache && cache.seat === seat && now.getTime() - cache.at < CACHE_MS) {
      // Facts stay cached for a minute; the coach delta is always fresh (it is the cheap, fast-moving part).
      facts = { ...cache.facts, coach: readCoach(deps.instanceRoot ?? defaultInstanceRoot(), seat, true, deps.coachCap ?? 5) };
    } else {
      facts = collectWorldFacts({ ...deps, seat, advanceCursor: true, now });
      cache = { seat, at: now.getTime(), facts };
    }
    return renderWorldBlock(facts, now);
  } catch { return ''; }
}

export function resetWorldCacheForTest(): void { cache = null; }

/** seat-state/<SEAT>/WORLD-NOW.md — generated (`eln op world --write` · the pulse). Does not move the coach cursor. */
export function worldNowPath(seatStateRoot: string, seat = 'OP'): string { return join(seatStateRoot, seat, 'WORLD-NOW.md'); }

export function writeWorldNow(path: string, block: string, now: Date): void {
  mkdirSync(dirname(path), { recursive: true });
  const text = `<!-- generated by \`eln op world --write\` at ${now.toISOString()} — do not edit by hand; record coach actions with \`eln coach act\` -->\n${block}\n`;
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

export function defaultSeatStateRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.ELANOUS_SEAT_STATE ?? join(defaultHqRoot(), 'seat-state');
}
