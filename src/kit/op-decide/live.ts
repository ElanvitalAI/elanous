// kit/op-decide/live — the OP Elan's decision step inside one op-ceo-tick (OP-ELAN-DECIDES-FIRST). The heal parts that climbed to
// OP-DECIDE ⊕ the decide inbox (super-cover cards · structured asks) → classify (op-decide.yaml · fail closed) → act through the door
// at once (선 수습) · critical → one Director card · no door → a proposal row → one decisions.jsonl row each → the digest mail every
// digest.every_min (후 보고). Live by default (no shadow mode) · a null door = plan only (nothing written).
import { opKnobs } from './knobs.js';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readStatusTick } from '../../loop-agent/status-kpi-line.js';
import { loopAgentIdOf } from '../../loops/msg-wake.js';
import type { CoverRow } from '../elan-organ/super-cover.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { commandPaths, ignoredWork } from '../reap/worktree-reclaim.js';
import { resolveCardedRx } from '../elan-ledger/index.js';
import { sendOrder } from '../../msg/order-routes.js';
import { selfBreachLogPath } from '../elan-organ/lever-pulls.js';
import {
  argvFor, cardArgv, classify, decisionsFromHeal, decisionsFromInbox, digestBody, digestDue, loadOpDecide, planWorktreeSweep,
  type Decision, type DecisionRow, type HealLike, type InboxRow, type OpDecidePolicy, type WorktreeFact,
} from './index.js';

export type Door = (argv: readonly string[]) => { rc: number | null; out: string };
export interface OpDecidePorts {
  readonly policy?: OpDecidePolicy;
  /** crown conflict for a kind in critical.crown_read · null = unreadable (→ critical) */
  readonly crownConflict: (d: Decision) => boolean | null;
  /** liaison deputy of an address (order target of an inbox case) */
  readonly deputyOf: (address: string) => string | null;
  /** the registry trigger of a loop address (relaunch door) · null = unknown (→ critical) */
  readonly triggerOf: (address: string) => string | null;
  /** a seat's worktrees and the repo the remove runs in · null = unreadable (→ the sweep does nothing) */
  readonly worktrees: (seat: string) => { readonly repo: string; readonly list: readonly WorktreeFact[]; readonly skipped?: Readonly<Record<string, number>> } | null;
  /** monotonic ms for the sweep's act budget (default Date.now · tests inject a fake clock) */
  readonly clock?: () => number;
  /** ms left on the tick's one deadline (op-mandate/live tickCalls · default unbounded) — a remove starts only with remove_min_sec left */
  readonly remainingMs?: () => number;
}

const p0 = (root: string, rel: string) => join(root, rel);
const readJsonl = <T>(path: string): T[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as T]; } catch { return []; } }) : []);
const append = (path: string, row: unknown) => { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, JSON.stringify(row) + '\n'); };

/** the door super-cover (and any Elan) uses to hand OP a case — a row on the decide inbox (OP reads it on its next tick). */
/** the sweep saw every folder and none may go (the CEO tick reads this to move on to the next cause) */
export const NOTHING_TO_SWEEP = 'nothing safe to remove';

export function postToDecideInbox(root: string, row: Omit<InboxRow, 'at'> & { at?: string }, p: OpDecidePolicy = loadOpDecide()): void {
  append(p0(root, p.paths.inbox), { at: row.at ?? new Date().toISOString(), ...row });
}

/** super-cover card key `super-cover:<SUPER>:<case>:<opened ISO>` → the case (`breach:<SUB>` · `stalled:<SUB>` · `delegated:<rx>`) */
export function coverCaseKey(cardKey: string, from: string): string {
  const head = `super-cover:${from}:`;
  if (!cardKey.startsWith(head)) return cardKey;
  return cardKey.slice(head.length).replace(/:\d{4}-\d\d-\d\dT[\d:.]+Z$/u, '');
}

/** A completed sub-loop tick after the action proves restart. An unmeasured flow cannot borrow a green control KPI. */
export function resolveCoverCard(root: string, from: string, caseKey: string, after: string, now: Date): boolean {
  const card = readJsonl<CoverRow>(selfBreachLogPath(root, from)).filter(r => r.result === 'cover-card' && r.case === caseKey).at(-1);
  if (!card || !(Date.parse(card.at) <= Date.parse(after))) return false;
  if (!card.carded?.length) return true;
  const id = loopAgentIdOf(card.sub);
  if (!id) return false;
  const tick = readStatusTick(join(root, 'loop-agents', id));
  const at = typeof tick?.at === 'string' ? Date.parse(tick.at) : NaN;
  if (!(at > Date.parse(after) && at <= now.getTime()) || tick?.kpiOk !== true || ('flowKpiOk' in tick && tick.flowKpiOk !== true)) return false;
  const why = `${card.sub} tick ${tick.at} after OP action ${after} verified KPI recovery`;
  for (const c of card.carded) resolveCardedRx(root, c.family, c.vars, { rx: c.id, by: 'OP', outcome: 'resolved', why }, now);
  return true;
}

export interface DecideResult { readonly rows: readonly DecisionRow[]; readonly digest: { readonly sent: boolean; readonly n: number } | null; readonly deferred: number }

type HealDev = { readonly detail: string; readonly owner?: string };
export function runOpDecide(o: { root: string; nowMs: number; heal?: HealLike | null; dev?: HealDev; heals?: readonly { readonly heal: HealLike; readonly dev?: HealDev }[]; extraHeals?: readonly { readonly heal: HealLike; readonly dev?: HealDev }[]; door: Door | null; ports: OpDecidePorts; policy?: OpDecidePolicy }): DecideResult {
  const p = o.policy ?? o.ports.policy ?? loadOpDecide(undefined, opKnobs(o.root));
  const at = new Date(o.nowMs).toISOString();
  // inbox after the cursor (a byte offset · a row is read once · the rest waits when per_tick_max is spent)
  const inboxPath = p0(o.root, p.paths.inbox); const cursorPath = p0(o.root, p.paths.cursor);
  const cursor = existsSync(cursorPath) ? Number(readFileSync(cursorPath, 'utf8')) || 0 : 0;
  // bytes end to end (r1 must 1): the cursor is a UTF-8 byte offset, so the inbox is cut as a Buffer — a 한글 · 대표 row never shifts the
  // next one · only newline-terminated rows are taken (a row being appended right now waits for the next tick) · blank lines count too
  const buf = existsSync(inboxPath) ? readFileSync(inboxPath) : Buffer.alloc(0);
  const fresh: { line: string; bytes: number }[] = [];
  for (let s0 = Math.min(cursor, buf.length), nl = buf.indexOf(0x0a, s0); nl !== -1; s0 = nl + 1, nl = buf.indexOf(0x0a, s0)) fresh.push({ line: buf.subarray(s0, nl).toString('utf8'), bytes: nl + 1 - s0 });
  const allTickDecisions = [
    ...(o.heal !== undefined ? decisionsFromHeal(o.heal, o.dev, p) : []),
    ...(o.heals ?? []).flatMap(x => decisionsFromHeal(x.heal, x.dev, p)),
    ...(o.extraHeals ?? []).flatMap(x => decisionsFromHeal(x.heal, x.dev, p)),
  ];
  const tickDecisions = allTickDecisions.slice(0, p.per_tick_max);
  const deferTick = allTickDecisions.slice(p.per_tick_max);
  const rows: DecisionRow[] = [];
  let budget = Math.max(0, p.per_tick_max - tickDecisions.length);
  let consumed = cursor;
  let deferred = deferTick.length;
  const inboxDecisions: Decision[][] = [];
  for (const { line, bytes } of fresh) {
    if (budget <= 0) { deferred++; continue; }
    consumed += bytes;
    if (!line.trim()) continue;
    let r: InboxRow | null = null;
    try { r = JSON.parse(line) as InboxRow; } catch { r = null; }
    // r1 must 3: a row is read only when its fields have their types — anything else is unreadable (fail closed · the cursor moves on)
    if (!validInboxRow(r)) { inboxDecisions.push([{ key: 'inbox:unreadable', kind: 'unknown', subject: '?', why: 'unreadable inbox row', evidence: line.slice(0, 200), source: 'inbox' }]); budget--; continue; }
    inboxDecisions.push(decisionsFromInbox(r, p, o.ports.deputyOf)); budget--;
  }
  const priorCards = new Map<string, number>();
  for (const r of readJsonl<DecisionRow>(p0(o.root, p.paths.ledger))) if (r.tier === 'critical' && r.argv?.length && (r.rc === 0 || r.rc === undefined)) priorCards.set(r.key, Math.max(priorCards.get(r.key) ?? 0, Date.parse(r.at)));
  // a chain (cases.<prefix>) stops at its first critical — later steps would act past a decision OP may not take
  for (const chain of [...tickDecisions.map(d => [d]), ...inboxDecisions]) {
    const start = rows.length;
    let stopped = false;
    const head = chain[0];
    let actionAt = at;
    for (const d0 of chain) {
      if (head?.verifyAfter) break; // verification never replays the doors
      const d = d0.kind === 'relaunch' ? withTrigger(d0, o.ports) : d0;
      const c = classify(d, p, p.critical.crown_read.includes(d.kind) ? o.ports.crownConflict(d) : false);
      const undo = p.acts[d.kind]?.undo ?? '—';
      if (c.tier === 'critical') {
        // r1 must 2: one Director card per case key per card_repeat_min — a cause stuck at the top of its ladder never floods the box
        const carded = priorCards.get(d.key);
        if (carded !== undefined && o.nowMs - carded < p.card_repeat_min * 60_000) { stopped = true; rows.push({ ...d, at, tier: c.tier, reason: `${c.reason} · card already sent ${new Date(carded).toISOString().slice(11, 16)}Z`, argv: [], undo: 'nothing executed', rc: 0 }); break; } // not-policy: unit conversion
        const r = run({ ...d, at, tier: c.tier, reason: c.reason, argv: cardArgv(p, d, c), undo: 'a card — nothing executed' }, o.door);
        if (r.rc === undefined || r.rc === 0) priorCards.set(d.key, o.nowMs);
        stopped = true; rows.push(r); break;
      }
      if (c.tier === 'proposal') { rows.push({ ...d, at, tier: c.tier, reason: c.reason, argv: [], undo }); continue; }
      if (d.kind === 'worktree-sweep') { rows.push(...sweep(d, p, o, at, c.reason, undo)); continue; }
      if (head?.ref?.startsWith('super-cover:') && rows.length === start) actionAt = new Date(o.ports.clock?.() ?? o.nowMs).toISOString();
      rows.push(run({ ...d, at, tier: c.tier, reason: c.reason, argv: argvFor(d, p)!, undo }, o.door));
    }
    // The inbox snapshot is fixed at tick start. Queue verification only after every door actually ran.
    const mine = rows.slice(start);
    if (o.door && head?.ref?.startsWith('super-cover:') && !stopped) {
      const from = head.ref.split(':')[1] ?? '';
      if (mine.length > 0 && mine.every(r => r.tier === 'act' && r.argv.length > 0 && r.rc === 0)) {
        postToDecideInbox(o.root, { at, from, key: head.key, body: 'Verify restart and KPI recovery', ref: head.ref, verifyAfter: actionAt, attempt: head.attempt }, p);
        continue;
      }
      let verified = false;
      if (head.verifyAfter) {
        try { verified = resolveCoverCard(o.root, from, head.key, head.verifyAfter, new Date(o.nowMs)); } catch { /* unreadable evidence stays pending */ }
      }
      if (!verified) {
        const why = head.verifyAfter ? `Restart and KPI recovery unverified since ${head.verifyAfter}` : `OP could not close it: ${mine.map(r => `${r.kind} ${r.subject} ${r.tier} rc=${r.rc ?? '-'}`).join(' · ') || 'no step'}`;
        // OP's ladder (OP 12-18 r1 principle ③): a failed / no-op / proposal step climbs — the case goes back on the inbox for the next
        // tick (attempt + 1) while attempts stay under cover_retry_max; past it, ONE Director card. The carded rows stay pending all along.
        const attempt = (head.attempt ?? 0) + 1;
        if (attempt < p.cover_retry_max) {
          postToDecideInbox(o.root, { from, key: head.key, body: `retry ${attempt}/${p.cover_retry_max} · ${why}`.slice(0, 900), ref: head.ref, attempt, verifyAfter: head.verifyAfter }, p);
          rows.push({ ...head, at, tier: 'act', reason: `cover case not closed — retry ${attempt}/${p.cover_retry_max} next tick · ${why}`.slice(0, 600), argv: [], undo: 'nothing executed', rc: null });
          continue;
        }
        const c = { tier: 'critical' as const, reason: `cover case not closed by OP after ${attempt} attempt(s) — ${why}` };
        const carded = priorCards.get(head.key);
        if (carded !== undefined && o.nowMs - carded < p.card_repeat_min * 60_000) rows.push({ ...head, at, tier: c.tier, reason: `${c.reason} · card already sent`, argv: [], undo: 'nothing executed', rc: 0 }); // not-policy: unit conversion
        else { const r = run({ ...head, at, tier: c.tier, reason: c.reason, argv: cardArgv(p, head, c), undo: 'a card — nothing executed' }, o.door); if (r.rc === 0) priorCards.set(head.key, o.nowMs); rows.push(r); }
      }
    }
  }
  let digest: DecideResult['digest'] = null;
  if (o.door) {
    const ledger = p0(o.root, p.paths.ledger);
    for (const r of rows) append(ledger, r);
    if (consumed !== cursor) { mkdirSync(dirname(cursorPath), { recursive: true }); writeFileSync(cursorPath, String(consumed)); }
    for (const d of deferTick) {
      postToDecideInbox(o.root, {
        at,
        from: p.self,
        key: d.key,
        body: `${d.why}${d.evidence ? ` · ${d.evidence}` : ''}`.slice(0, 900),
        ask: { kind: d.kind, subject: d.subject, ...(d.tags ? { tags: d.tags } : {}), ...(d.vars ? { vars: d.vars } : {}) },
      }, p);
    }
    // 후 보고: every decision since the last digest, once per every_min (none since → no mail)
    const dp = p0(o.root, p.paths.digest);
    const last = existsSync(dp) ? (JSON.parse(readFileSync(dp, 'utf8')) as { at?: string }).at ?? null : null;
    const lastMs = last ? Date.parse(last) : null;
    if (digestDue(lastMs, o.nowMs, p)) {
      const since = readJsonl<DecisionRow>(ledger).filter(r => lastMs === null || Date.parse(r.at) > lastMs);
      if (since.length) {
        const b = digestBody(since, p);
        const r = o.door(p.doors.digest!.map(a => a.replace('{n}', String(b.n)).replace('{body}', b.body)));
        if (r.rc === 0) writeFileSync(dp, JSON.stringify({ at, n: b.n }));
        digest = { sent: r.rc === 0, n: b.n };
      }
    }
  }
  return { rows, digest, deferred };
}

function validInboxRow(r: unknown): r is InboxRow {
  if (!r || typeof r !== 'object') return false;
  const x = r as Record<string, unknown>;
  if (typeof x.key !== 'string' || !x.key || typeof x.from !== 'string' || typeof x.body !== 'string') return false;
  if (x.ref !== undefined && typeof x.ref !== 'string') return false;
  if (x.verifyAfter !== undefined && (typeof x.verifyAfter !== 'string' || !Number.isFinite(Date.parse(x.verifyAfter))
    || typeof x.ref !== 'string' || !x.ref.startsWith('super-cover:') || x.ask !== undefined)) return false;
  if (x.attempt !== undefined && !(typeof x.attempt === 'number' && Number.isInteger(x.attempt) && x.attempt >= 0)) return false;
  if (x.ask === undefined) return true;
  const a = x.ask as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || typeof a.kind !== 'string' || (a.subject !== undefined && typeof a.subject !== 'string')) return false;
  if (a.tags !== undefined && !(Array.isArray(a.tags) && a.tags.every(t => typeof t === 'string'))) return false;
  return a.vars === undefined || (!!a.vars && typeof a.vars === 'object' && !Array.isArray(a.vars) && Object.values(a.vars as object).every(v => typeof v === 'string'));
}

function withTrigger(d: Decision, ports: OpDecidePorts): Decision {
  const trigger = ports.triggerOf(d.subject);
  return trigger ? { ...d, vars: { ...(d.vars ?? {}), trigger } } : d; // no trigger → {trigger} unfilled → critical (fail closed)
}

function run(r: DecisionRow, door: Door | null): DecisionRow {
  if (!door) return r;
  const x = r.kind === 'order' && r.tier === 'act' ? sendOrder(door, r.argv, r.key) : door(r.argv);
  return { ...r, rc: x.rc, out: x.out.slice(0, 240) };
}

function sweep(d: Decision, p: OpDecidePolicy, o: { nowMs: number; door: Door | null; ports: OpDecidePorts }, at: string, reason: string, undo: string): DecisionRow[] {
  if (!p.worktree_sweep.enabled) return [{ ...d, at, tier: 'act', reason: 'Worktree sweep disabled by GUARDIAN', argv: [], undo: 'nothing executed', rc: 0 }];
  const w = o.ports.worktrees(d.subject);
  if (!w) return [{ ...d, at, tier: 'act', reason: `${reason} · worktrees unreadable — nothing removed`, argv: [], undo, rc: null }];
  const plan = planWorktreeSweep(w.list, p, o.nowMs);
  const keep: Record<string, number> = { ...plan.keep };
  for (const [k, n] of Object.entries(w.skipped ?? {})) keep[k] = (keep[k] ?? 0) + n;
  const door = p.doors[p.acts['worktree-sweep']!.door!]!;
  // OP-CEO-TICK-TIMEOUT-1218: a remove door starts only while the sweep is under act_budget_sec — the rest waits for the next tick
  // (the tick's row and this ledger must land inside the recipe timeout; a killed tick leaves neither)
  const clock = o.ports.clock ?? Date.now;
  const t0 = clock();
  const rows: DecisionRow[] = [];
  for (const [i, t] of plan.remove.entries()) {
    // a remove is never started without remove_min_sec left on both the act budget and the tick deadline (#47710 r1 must 1 — a remove
    // cut by the tick's kill would leave a half-removed checkout)
    const left = Math.min(p.worktree_sweep.act_budget_sec * 1000 - (clock() - t0), o.ports.remainingMs ? o.ports.remainingMs() : Infinity); // not-policy: unit conversion
    if (left < p.worktree_sweep.remove_min_sec * 1000) { keep['act-budget'] = plan.remove.length - i; break; } // not-policy: unit conversion
    rows.push(run({ ...d, key: `${d.key}:${t.path}`, at, tier: 'act', reason: `${reason} · clean · unused · no cwd · branch ${t.branch} kept`,
      argv: door.map(a => a.replace('{repo}', w.repo).replace('{path}', t.path)), undo: `git -C ${w.repo} worktree add ${t.path} ${t.branch}` }, o.door));
  }
  if (!rows.length && !plan.remove.length && !keep['read-budget']) rows.push({ ...d, at, tier: 'act', reason: `${reason} · ${NOTHING_TO_SWEEP} · keep ${JSON.stringify(keep)}`, argv: [], undo, rc: 0 });
  else if (keep['act-budget'] || keep['read-budget']) rows.push({ ...d, key: `${d.key}:budget`, at, tier: 'act', reason: `${reason} · budget spent — the rest waits for the next tick · keep ${JSON.stringify(keep)}`, argv: [], undo: 'nothing executed', rc: 0 });
  return rows;
}

// ── live readers ──
export interface BranchPr { readonly state?: string; readonly head?: { readonly sha?: string } }
/** Is this tree's work over? On main already, or its PR closed (merged or not) at exactly this commit while no PR of the branch is open.
 *  A commit made after the PR closed, an ignored file that no build writes again, or an unread fact keeps the tree. */
export function branchSettled(path: string, branch: string, io: { git: (cwd: string, args: readonly string[]) => string | null; prs: (cwd: string, branch: string) => readonly BranchPr[] | null }): boolean | null {
  const ignored = io.git(path, ['--no-optional-locks', 'status', '--porcelain', '--ignored', '-z']);
  const work = ignored === null ? null : ignoredWork(path, ignored);
  if (work === null) return null;
  if (work.length) return false;
  if (io.git(path, ['rev-list', '--count', 'refs/remotes/origin/main..HEAD'])?.trim() === '0') return true;
  const head = io.git(path, ['rev-parse', 'HEAD'])?.trim();
  const prs = head ? io.prs(path, branch) : null;
  if (!prs) return null;
  return !prs.some(p => p.state === 'open') && prs.some(p => p.state === 'closed' && p.head?.sha === head);
}
function branchPrs(cwd: string, branch: string, timeout: number, gh?: ReadWorktreesOpts['gh']): BranchPr[] | null {
  const args = ['api', '--paginate', '--slurp', `repos/{owner}/{repo}/pulls?state=all&head={owner}:${encodeURIComponent(branch)}&per_page=100`];
  const r = gh ? gh(args, timeout) : (() => { const x = runGhCliWithResult(args, { cwd, timeoutMs: timeout }); return { exitCode: x.exitCode, stdout: x.stdout.toString('utf8') }; })();
  try {
    const v: unknown = r.exitCode === 0 ? JSON.parse(r.stdout) : null;
    if (!Array.isArray(v)) return null;
    const pages: unknown[][] = v.length === 0 ? [] : v.every(Array.isArray) ? v : v.every(isBranchPr) ? [v] : [];
    if (v.length > 0 && pages.length === 0) return null;
    const prs = pages.flat();
    return prs.every(isBranchPr) ? prs : null;
  } catch { return null; }
}

function isBranchPr(value: unknown): value is BranchPr {
  if (!value || typeof value !== 'object') return false;
  const pr = value as Record<string, unknown>;
  if (pr.state !== 'open' && pr.state !== 'closed') return false;
  const head = pr.head;
  return !!head && typeof head === 'object' && typeof (head as Record<string, unknown>).sha === 'string';
}
const worktreeReadCursors = new Map<string, string>();

export interface ReadWorktreesOpts {
  /** git probes stop once this many ms passed (worktree_sweep.read_budget_sec) */
  readonly budgetMs: number;
  /** a dir whose own mtime is newer than this is «recent» without a probe (lastUsed ≥ the dir's mtime · worktree_sweep.unused_min) */
  readonly unusedMin: number;
  /** probing stops once this many removable candidates are found (worktree_sweep.per_tick_max) */
  readonly want: number;
  readonly nowMs: number;
  /** Recheck the shared tick deadline and minimum call time before each probe. */
  readonly tickBound?: (ms: number) => number | null;
  /** test seams (default: spawnSync git / one lsof · Date.now) — each gets its timeout: min(20 s, what is left of budgetMs) */
  readonly git?: (cwd: string, args: readonly string[], timeoutMs: number) => string | null;
  readonly cwds?: (timeoutMs: number) => readonly string[] | null;
  readonly gh?: (args: readonly string[], timeoutMs: number) => { exitCode: number; stdout: string };
  readonly settled?: (path: string, branch: string) => boolean | null;
  readonly clock?: () => number;
}

/** the seat's worktrees under <HQ>/seats/<seat>/.claude/wt (hq_overload.worktrees) · read-only git · one lsof for every process cwd.
 *  OP-CEO-TICK-TIMEOUT-1218: bounded — starts oldest-first then resumes after the last probed dir · a recently touched dir is skipped as
 *  «recent» without git · probing stops at the read budget or once `want` candidates are found · unprobed dirs stay kept for later ticks. */
export function readSeatWorktrees(hqRoot: string, seats: string, sub: string, seat: string, o: ReadWorktreesOpts): { repo: string; list: WorktreeFact[]; skipped: Record<string, number> } | null {
  const repo = join(hqRoot, seats, seat);
  const dir = join(repo, sub);
  if (!existsSync(dir)) return null;
  // #47710 r1 must 1: the budget wraps every blocking call — lsof included · each call's timeout = min(its bound, what is left)
  const clock = o.clock ?? Date.now;
  const t0 = clock();
  const left = (bound: number) => {
    const ms = Math.min(bound, o.budgetMs - (clock() - t0));
    return o.tickBound ? (o.tickBound(ms) ?? 0) : ms;
  };
  const PROBE_MS = 20_000; // not-policy: one probe bound
  const lsofMs = left(PROBE_MS);
  if (lsofMs <= 0) return { repo, list: [], skipped: { 'read-budget': readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).length } }; // out of time is not «unreadable»
  const cwds = o.cwds ? o.cwds(lsofMs) : (() => {
    const ls = spawnSync('lsof', ['-a', '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: lsofMs });
    const ps = spawnSync('ps', ['-axww', '-o', 'command='], { encoding: 'utf8', timeout: lsofMs, maxBuffer: 64 * 1024 * 1024 });
    if (ls.status !== 0 || ps.status !== 0 || !ps.stdout) return null;
    return [...String(ls.stdout ?? '').split('\n').filter(l => l.startsWith('n')).map(l => l.slice(1)), ...commandPaths(ps.stdout)];
  })();
  if (cwds === null) return null;
  const run = o.git ?? ((cwd: string, args: readonly string[], timeout: number) => { const r = spawnSync('git', [...(args[0] === '--no-optional-locks' ? ['--no-optional-locks', '-C', cwd, ...args.slice(1)] : ['-C', cwd, ...args])], { encoding: 'utf8', timeout }); return r.status === 0 ? String(r.stdout) : null; });
  // a call with nothing left is not started — its fact is unreadable (null) and the worktree is kept (fail closed)
  const git = (cwd: string, args: readonly string[]) => { const ms = left(PROBE_MS); return ms > 0 ? run(cwd, args, ms) : null; };
  const mtime = (f: string) => { try { return statSync(f).mtimeMs; } catch { return null; } };
  const dirs = readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => ({ path: join(dir, e.name), m: mtime(join(dir, e.name)) }))
    .sort((a, b) => (a.m ?? Infinity) - (b.m ?? Infinity));
  const priorPath = worktreeReadCursors.get(dir);
  const priorIndex = priorPath ? dirs.findIndex(item => item.path === priorPath) : -1;
  const start = priorIndex < 0 || dirs.length === 0 ? 0 : (priorIndex + 1) % dirs.length;
  const orderedDirs = [...dirs.slice(start), ...dirs.slice(0, start)];
  if (!dirs.length) worktreeReadCursors.delete(dir);
  const skipped: Record<string, number> = {};
  const skip = (why: string) => { skipped[why] = (skipped[why] ?? 0) + 1; };
  const settled = o.settled ?? ((path: string, branch: string) => branchSettled(path, branch, { git, prs: (cwd, b) => { const ms = left(PROBE_MS); return ms > 0 ? branchPrs(cwd, b, ms, o.gh) : null; } }));
  const list: WorktreeFact[] = [];
  let found = 0;
  for (const { path, m } of orderedDirs) {
    if (m !== null && o.nowMs - m < o.unusedMin * 60_000) { skip('recent'); continue; } // not-policy: unit conversion
    if (found >= o.want) { skip('not-probed'); continue; }
    if (clock() - t0 >= o.budgetMs) { skip('read-budget'); continue; }
    // the times first, then a status that never refreshes the index (--no-optional-locks) — the read itself is not a «use»
    const gitDir = git(path, ['rev-parse', '--absolute-git-dir'])?.trim() ?? null;
    const times = [m, gitDir ? mtime(join(gitDir, 'HEAD')) : null, gitDir ? mtime(join(gitDir, 'index')) : null];
    const status = git(path, ['--no-optional-locks', 'status', '--porcelain']);
    const branch = git(path, ['symbolic-ref', '--short', '-q', 'HEAD'])?.trim() || null;
    const f0: Omit<WorktreeFact, 'settled'> = { path, branch, clean: status === null ? null : status.trim() === '', lastUsedMs: times.some(t => t === null) ? null : Math.max(...(times as number[])),
      cwdInside: cwds.some(c => c === path || c.startsWith(`${path}/`)), primary: path === repo };
    // the PR read costs a network call, so only a tree that passes everything else is asked
    const open = !!f0.branch && f0.clean === true && !f0.cwdInside && !f0.primary && f0.lastUsedMs !== null && o.nowMs - f0.lastUsedMs >= o.unusedMin * 60_000; // not-policy: unit conversion
    const f: WorktreeFact = { ...f0, settled: open ? settled(path, f0.branch!) : null };
    list.push(f);
    worktreeReadCursors.set(dir, path);
    if (f.settled === true) found++;
  }
  return { repo, list, skipped };
}
