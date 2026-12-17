// kit/op-decide/live — the OP Elan's decision step inside one op-ceo-tick (OP-ELAN-DECIDES-FIRST). The heal parts that climbed to
// OP-DECIDE ⊕ the decide inbox (super-cover cards · structured asks) → classify (op-decide.yaml · fail closed) → act through the door
// at once (선 수습) · critical → one Director card · no door → a proposal row → one decisions.jsonl row each → the digest mail every
// digest.every_min (후 보고). Live by default (no shadow mode) · a null door = plan only (nothing written).
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resolveCardedRx } from '../elan-ledger/index.js';
import { selfBreachLogPath } from '../elan-organ/lever-pulls.js';
import {
  argvFor, cardArgv, classify, decisionsFromHeal, decisionsFromInbox, digestBody, digestDue, loadOpDecide, planWorktreeSweep,
  type Decision, type DecisionRow, type HealLike, type InboxRow, type OpDecidePolicy, type WorktreeFact,
} from './index.js';

export type Door = (argv: readonly string[]) => { rc: number | null; out: string };
export interface OpDecidePorts {
  /** crown conflict for a kind in critical.crown_read · null = unreadable (→ critical) */
  readonly crownConflict: (d: Decision) => boolean | null;
  /** liaison deputy of an address (order target of an inbox case) */
  readonly deputyOf: (address: string) => string | null;
  /** the registry trigger of a loop address (relaunch door) · null = unknown (→ critical) */
  readonly triggerOf: (address: string) => string | null;
  /** a seat's worktrees and the repo the remove runs in · null = unreadable (→ the sweep does nothing) */
  readonly worktrees: (seat: string) => { readonly repo: string; readonly list: readonly WorktreeFact[] } | null;
}

const p0 = (root: string, rel: string) => join(root, rel);
const readJsonl = <T>(path: string): T[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as T]; } catch { return []; } }) : []);
const append = (path: string, row: unknown) => { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, JSON.stringify(row) + '\n'); };

/** the door super-cover (and any Elan) uses to hand OP a case — a row on the decide inbox (OP reads it on its next tick). */
export function postToDecideInbox(root: string, row: Omit<InboxRow, 'at'> & { at?: string }, p: OpDecidePolicy = loadOpDecide()): void {
  append(p0(root, p.paths.inbox), { at: row.at ?? new Date().toISOString(), ...row });
}

/** super-cover card key `super-cover:<SUPER>:<case>:<opened ISO>` → the case (`breach:<SUB>` · `stalled:<SUB>` · `delegated:<rx>`) */
export function coverCaseKey(cardKey: string, from: string): string {
  const head = `super-cover:${from}:`;
  if (!cardKey.startsWith(head)) return cardKey;
  return cardKey.slice(head.length).replace(/:\d{4}-\d\d-\d\dT[\d:.]+Z$/u, '');
}

/** the card's carded Rx rows (the super's cover-card row for this case) get OP's outcome — resolved when every step of the chain ran
 *  rc 0 · a critical step leaves them pending (the Director decides on its card). Returns the rows joined. */
export function resolveCoverCard(root: string, from: string, caseKey: string, why: string, now: Date): number {
  const rows = readJsonl<{ result?: string; case?: string; carded?: Array<{ id: string; family: string; vars: Record<string, string> }> }>(selfBreachLogPath(root, from));
  const card = rows.filter(r => r.result === 'cover-card' && r.case === caseKey).at(-1);
  let n = 0;
  for (const c of card?.carded ?? []) if (resolveCardedRx(root, c.family, c.vars, { rx: c.id, by: 'OP', outcome: 'resolved', why }, now)) n++;
  return n;
}

export interface DecideResult { readonly rows: readonly DecisionRow[]; readonly digest: { readonly sent: boolean; readonly n: number } | null; readonly deferred: number }

export function runOpDecide(o: { root: string; nowMs: number; heal: HealLike | null; dev?: { readonly detail: string; readonly owner?: string }; door: Door | null; ports: OpDecidePorts; policy?: OpDecidePolicy }): DecideResult {
  const p = o.policy ?? loadOpDecide();
  const at = new Date(o.nowMs).toISOString();
  // inbox after the cursor (a byte offset · a row is read once · the rest waits when per_tick_max is spent)
  const inboxPath = p0(o.root, p.paths.inbox); const cursorPath = p0(o.root, p.paths.cursor);
  const cursor = existsSync(cursorPath) ? Number(readFileSync(cursorPath, 'utf8')) || 0 : 0;
  // bytes end to end (r1 must 1): the cursor is a UTF-8 byte offset, so the inbox is cut as a Buffer — a 한글 · 대표 row never shifts the
  // next one · only newline-terminated rows are taken (a row being appended right now waits for the next tick) · blank lines count too
  const buf = existsSync(inboxPath) ? readFileSync(inboxPath) : Buffer.alloc(0);
  const fresh: { line: string; bytes: number }[] = [];
  for (let s0 = Math.min(cursor, buf.length), nl = buf.indexOf(0x0a, s0); nl !== -1; s0 = nl + 1, nl = buf.indexOf(0x0a, s0)) fresh.push({ line: buf.subarray(s0, nl).toString('utf8'), bytes: nl + 1 - s0 });
  const tickDecisions = decisionsFromHeal(o.heal, o.dev, p);
  const rows: DecisionRow[] = [];
  let budget = Math.max(0, p.per_tick_max - tickDecisions.length);
  let consumed = cursor;
  let deferred = 0;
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
    for (const d0 of chain) {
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
      rows.push(run({ ...d, at, tier: c.tier, reason: c.reason, argv: argvFor(d, p)!, undo }, o.door));
    }
    // a super-cover card: OP closed it itself only when every step really ran a door with rc 0 (#47649 r1 must 2 — a no-op · plan-only ·
    // proposal row is not a close) → the carded rows get OP's outcome. Anything less that did not already card (a failed act · a
    // proposal · a no-op) → ONE Director card for the case (#47649 r1 must 3 — a consumed inbox row never leaves the carded rows orphaned)
    const head = chain[0];
    const mine = rows.slice(start);
    if (o.door && head?.ref?.startsWith('super-cover:') && !stopped) {
      const from = head.ref.split(':')[1] ?? '';
      const closed = mine.length > 0 && mine.every(r => r.tier === 'act' && r.argv.length > 0 && r.rc === 0);
      let joined = false;
      if (closed) { try { joined = resolveCoverCard(o.root, from, head.key, `OP decided ${mine.map(r => `${r.kind} ${r.subject}`).join(' · ')}`, new Date(o.nowMs)) >= 0; } catch { joined = false; } }
      if (!closed || !joined) {
        const why = closed ? 'OP acted but could not join the outcome' : `OP could not close it: ${mine.map(r => `${r.kind} ${r.subject} ${r.tier} rc=${r.rc ?? '-'}`).join(' · ') || 'no step'}`;
        // OP's ladder (OP 12-18 r1 principle ③): a failed / no-op / proposal step climbs — the case goes back on the inbox for the next
        // tick (attempt + 1) while attempts stay under cover_retry_max; past it, ONE Director card. The carded rows stay pending all along.
        const attempt = (head.attempt ?? 0) + 1;
        if (attempt < p.cover_retry_max) {
          postToDecideInbox(o.root, { from, key: head.key, body: `retry ${attempt}/${p.cover_retry_max} · ${why}`.slice(0, 900), ref: head.ref, attempt }, p);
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
  const x = door(r.argv);
  return { ...r, rc: x.rc, out: x.out.slice(0, 240) };
}

function sweep(d: Decision, p: OpDecidePolicy, o: { nowMs: number; door: Door | null; ports: OpDecidePorts }, at: string, reason: string, undo: string): DecisionRow[] {
  const w = o.ports.worktrees(d.subject);
  if (!w) return [{ ...d, at, tier: 'act', reason: `${reason} · worktrees unreadable — nothing removed`, argv: [], undo, rc: null }];
  const plan = planWorktreeSweep(w.list, p, o.nowMs);
  const door = p.doors[p.acts['worktree-sweep']!.door!]!;
  const rows = plan.remove.map(t => run({ ...d, key: `${d.key}:${t.path}`, at, tier: 'act', reason: `${reason} · clean · unused · no cwd · branch ${t.branch} kept`,
    argv: door.map(a => a.replace('{repo}', w.repo).replace('{path}', t.path)), undo: `git -C ${w.repo} worktree add ${t.path} ${t.branch}` }, o.door));
  if (!rows.length) rows.push({ ...d, at, tier: 'act', reason: `${reason} · nothing safe to remove · keep ${JSON.stringify(plan.keep)}`, argv: [], undo, rc: 0 });
  return rows;
}

// ── live readers ──
/** the seat's worktrees under <HQ>/seats/<seat>/.claude/wt (hq_overload.worktrees) · read-only git · one lsof for every process cwd */
export function readSeatWorktrees(hqRoot: string, seats: string, sub: string, seat: string): { repo: string; list: WorktreeFact[] } | null {
  const repo = join(hqRoot, seats, seat);
  const dir = join(repo, sub);
  if (!existsSync(dir)) return null;
  const ls = spawnSync('lsof', ['-a', '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 20_000 }); // not-policy: one probe bound
  if (ls.status === null) return null;
  const cwds = String(ls.stdout ?? '').split('\n').filter(l => l.startsWith('n')).map(l => l.slice(1));
  const git = (cwd: string, args: string[]) => { const r = spawnSync('git', [...(args[0] === '--no-optional-locks' ? ['--no-optional-locks', '-C', cwd, ...args.slice(1)] : ['-C', cwd, ...args])], { encoding: 'utf8', timeout: 20_000 }); return r.status === 0 ? String(r.stdout) : null; }; // not-policy: one probe bound
  const mtime = (f: string) => { try { return statSync(f).mtimeMs; } catch { return null; } };
  const list = readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => {
    const path = join(dir, e.name);
    // the times first, then a status that never refreshes the index (--no-optional-locks) — the read itself is not a «use»
    const gitDir = git(path, ['rev-parse', '--absolute-git-dir'])?.trim() ?? null;
    const times = [mtime(path), gitDir ? mtime(join(gitDir, 'HEAD')) : null, gitDir ? mtime(join(gitDir, 'index')) : null];
    const status = git(path, ['--no-optional-locks', 'status', '--porcelain']);
    const branch = git(path, ['symbolic-ref', '--short', '-q', 'HEAD'])?.trim() || null;
    return { path, branch, clean: status === null ? null : status.trim() === '', lastUsedMs: times.some(t => t === null) ? null : Math.max(...(times as number[])),
      cwdInside: cwds.some(c => c === path || c.startsWith(`${path}/`)), primary: path === repo };
  });
  return { repo, list };
}
