// LIGHT-REPAIR (REPAIR-GOALS-GO-TO-SUBAGENTS · CEO 12-23 «most of the work through many small subagents»). S: 233 of 513 waiting goals repair an
// open pull request, and every one took a mission or a child harness. Q: which of them may a subagent do, and who writes to the pull request?
// A: only a repair of the fleet's own branch that merges with main and touches no security, money or customer part. HQ puts the exact head on
// the host, the body commits there without a GitHub login, and HQ pushes: never forced, and only when the head is still the one it sent.
// Observation: `repair-stays-heavy` and `hq-shipped` events. Decision: the pull request as read in this tick. Recovery: a head that moved
// sends the goal back to start from the new head; a repair that failed in a subagent goes on in a heavier body.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { security4Hits } from '../../judge-butler/done-when.js';
import { holdsPath } from '../../land-graph/land-graph.js';
import { heldMark, loadReviewHoldPolicy } from '../../land-graph/review-hold.js';
import { prCellIds } from '../cell-busy/index.js';
import type { PushRight } from './foreign-pr.js';
import type { ConductorDeps, GoalRow, Ledger } from './graph-nodes.js';
import { idleHours, idleKept } from './idle-branch.js';
import { repairPrOf, type FleetConductorPolicy } from './index.js';
import type { GatewayRepair } from './spot-repair.js';

interface Gate { target(g: GoalRow): GatewayRepair | undefined; rightOf(g: GoalRow): PushRight | null; named(g: GoalRow): { title: string; labels: readonly string[] } }

/** The first of these files that a light body may not change: security, money or a customer's PC. */
export function keptFile(files: readonly string[]): string | null {
  const kept = security4Hits(files)[0] ?? files.find(f => loadReviewHoldPolicy().budgetSpentExcept?.some(x => x.test(f)));
  return kept ? `security, money or a customer's PC: ${kept}` : null;
}
export const NOT_FOR_LIGHT = 'the repair touched';

const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$|^src\/ux-sim\//, CHECK = /(?:\b(?:expect\w*|assert\w*)\b|(?<![.\w])(?:test|it)\b)(?:\.\w+)*\s*\(|\b(?:want|expected)\b\s*=/;
/** A red pull request also turns green when its tests ask for less. The first test that a repair took away or changed what it asks · null = none.
 *  What main itself took away since the branch left it does not count. `show` reads one file of one commit, null = it is not there. */
export function lostTest(show: (rev: string, path: string) => string | null, at: { from: string; head: string; main: string; base: string }, files: readonly string[]): string | null {
  const lines = (text: string | null): string[] => (text ?? '').split('\n').map(x => x.trim()).filter(x => CHECK.test(x));
  for (const f of files.filter(x => TEST.test(x))) {
    const before = show(at.from, f);
    if (before === null) continue;   // the repair adds this test
    const after = show(at.head, f), main = show(at.main, f), base = show(at.base, f);
    const count = (text: string | null) => { const all = lines(text); return (x: string): number => all.filter(y => y === x).length; };
    const was = new Set(lines(before)), mine = count(before), now = count(after), inMain = count(main), inBase = count(base);
    // Main went on and the repair took main's file: only when the pull request asks for nothing of its own in it.
    if (after === main && base !== main && ![...was].some(x => mine(x) > inBase(x))) continue;
    if (after === null) return `a test that is gone: ${f}`;
    // Copy by copy: main took three of six equal lines out of one test, and nine finished repairs were refused for it on 12-23.
    // A copy that both the pull request and main still have stays, whoever took the others.
    for (const x of was) {
      const theirs = Math.max(0, inBase(x) - inMain(x)), asks = Math.max(mine(x) - theirs, Math.min(mine(x), inMain(x)));
      if (now(x) < asks) return `what a test asks: ${f}: ${x.slice(0, 120)}`;
    }
  }
  return null;
}

/** A merge keeps what both sides ask: the first test line of main that the resolved merge no longer has, though the pull request itself had not
 *  taken it away · null = none. `lostTest` asks the same for the lines of the pull request. */
export function lostOfMain(show: (rev: string, path: string) => string | null, at: { main: string; head: string; from: string; base: string }, files: readonly string[]): string | null {
  const lines = (rev: string, f: string): string[] => (show(rev, f) ?? '').split('\n').map(x => x.trim()).filter(x => CHECK.test(x));
  for (const f of files.filter(x => TEST.test(x))) {
    const had = show(at.main, f);
    if (had === null || had === show(at.head, f)) continue;
    const left = lines(at.head, f), ours = lines(at.from, f), dropped = new Set(lines(at.base, f).filter(x => !ours.includes(x)));
    for (const x of lines(at.main, f)) {
      const i = left.indexOf(x);
      if (i >= 0) left.splice(i, 1);
      else if (!dropped.has(x)) return `what a test of main asks: ${f}: ${x.slice(0, 120)}`;
    }
  }
  return null;
}

/** 1 = this repair lost twice already: it goes behind all others, on any body. */
const lostTwice = (g: GoalRow): number => Number((g.previousRepairs ?? []).filter(p => p.status === 'failed' || p.status === 'carded').length >= 2);   // not-policy: DIRECTOR 12-24, «lost twice goes to the back»
/** The order in which waiting repairs are taken: one that lost twice comes last, then what the release asks for first, then the newest red. */
export function repairLine(d: ConductorDeps, rows: readonly GoalRow[]): GoalRow[] {
  let place = new Map<string, number>();
  try { place = new Map((d.ports.roster?.() ?? []).map((id, i) => [id, i])); } catch { /* no order = the newest first */ }
  const rank = new Map(rows.map(g => {
    const pr = repairPrOf(g.id, d.policy); let title = '';
    try { title = (pr !== null && d.listedPr?.(pr)?.title) || ''; } catch { /* no list */ }
    return [g.id, title ? Math.min(Infinity, ...[...prCellIds({ title })].map(c => place.get(c) ?? Infinity)) : Infinity];
  }));
  const by = (a: number, b: number): number => (a === b ? 0 : a - b);
  return [...rows].sort((a, b) => by(lostTwice(a), lostTwice(b)) || by(rank.get(a.id)!, rank.get(b.id)!) || (b.redAt ?? b.at).localeCompare(a.redAt ?? a.at));
}

/** Why this repair needs a heavier body · `later` = for a reason that can go away, found without reading the change · a target = a subagent may
 *  do it · undefined = could not be read now. */
function heavy(d: ConductorDeps, g: GoalRow, gate: Gate): string | { later: string } | GatewayRepair | undefined {
  const right = gate.rightOf(g);
  if (!right) return undefined;
  if (right.right !== 'push') return right.right === 'proposal' ? { later: 'another seat owns the branch' } : undefined;
  const target = gate.target(g);
  if (!target) return 'its branch is not one HQ may push';
  if (d.policy.foreignPr.keepPrs.includes(target.pr) && !d.policy.foreignPr.ownBranch.test(target.branch)) return { later: 'it must end without help (foreign_pr.keep_prs)' };
  const policy = loadReviewHoldPolicy(), held = heldMark(gate.named(g), policy) ?? d.ports.landHold?.(target.pr);
  if (held) return { later: `held: ${held}` };
  if (!g.ownPrRefused && !d.ports.repairWhy?.(g)) return { later: 'nothing on the board says what was refused' };
  const facts = d.ports.repairFacts!(target);
  if (!facts) return undefined;
  if (!facts.files.length) return 'it changes nothing against main';
  // CONFLICT-REPAIRED-ON-SPOT: 47 of the 137 repairs that waited at 00:20 on 12-24 were conflicts, and only a host with a login took them.
  return keptFile(facts.files) ?? (target.idle ? idleKept(facts.files) : null) ?? (facts.conflict ? { ...target, merge: true } : target);
}

// RED-REPAIR-STARTS-NOW: `subagent_share` draws who does new work. It also kept six of ten repairs from the light body, and the heavier one had two
// hosts (12-23: 121 red pull requests in 11 hours, 17 repairs started, none within 5 minutes). A repair is judged by what it changes, not drawn.
// A row that a build before 12-24 put on the heavier body does not say why, and most reasons were ones that go away: it is asked once more.
const mayBeLight = (g: GoalRow): boolean =>
  g.attempts <= (g.revived?.attempts ?? 0) && (!g.isolationLevel || g.isolationLevel === 'L2b' || (g.isolationLevel === 'L3' && !g.notLight && !g.childNext && !g.promotion)) && !g.askRunId && !g.triage && !g.missionAgent;
/** Pull requests read in one tick for each body there is room for: most of them turn out to need a heavier body. */
const READS_PER_SEAT = 2;

/** PLACE-REPAIRS-ASKED-BEFORE (12-23 11:55Z: what the pull requests of the repairs change took 95 of the 301 s in which nobody else could write the ledger).
 *  The repairs next in line are read before the turn, each at the head the list names. One that could not be read is not waited for again in this pass. */
export function repairFactsAhead(d: ConductorDeps, l: Ledger, listed: NonNullable<ConductorDeps['listedPr']>): ConductorDeps['ports']['repairFacts'] {
  const ask = d.ports.repairFacts;
  if (!ask || !d.ports.seedRepair) return ask;
  const seen = new Map<string, ReturnType<typeof ask>>(), prs = new Set<number>(), key = (t: GatewayRepair): string => `${t.branch} ${t.head}`;
  const line = repairLine({ ...d, listedPr: listed }, Object.values(l.goals).filter(g => g.status === 'verified' && repairPrOf(g.id, d.policy) !== null && mayBeLight(g)));
  const room = READS_PER_SEAT * Math.min(d.policy.yield.subagentCodeMax, [...d.ports.hosts(d.policy.placement.purpose)].length);
  for (const g of line) {
    if (seen.size >= room) break;
    const pr = repairPrOf(g.id, d.policy)!;
    if (prs.has(pr)) continue;
    prs.add(pr);
    let v: ReturnType<typeof listed> = null;
    try { v = listed(pr); } catch { return ask; }   // no list: each is asked in the pass, as before
    if (!v?.branch || v.state !== 'OPEN' || v.isCrossRepository !== false || !/^[a-f0-9]{40}$/.test(v.head)) continue;
    // A seat's branch that its owner still moves is not for a light body, so nothing is read for it (as `repairPushRight` decides in the turn).
    const p = d.policy.foreignPr;
    if (!p.ownBranch.test(v.branch) && !v.labels?.some(x => p.delegateLabels.includes(x)) &&
      !(p.idlePushH > 0 && (idleHours(d, { pr, branch: v.branch, head: v.head, title: v.title ?? '', labels: v.labels ?? [] }) ?? -1) >= p.idlePushH)) continue;
    const target = { pr, branch: v.branch, head: v.head };
    try { seen.set(key(target), ask(target)); } catch { seen.set(key(target), null); }
  }
  return t => seen.has(key(t)) ? seen.get(key(t))! : ask(t);
}

/** The same line with the repairs that any host can take before those that need a host with a login. One that lost twice stays behind both. */
export const lightFirst = (line: readonly GoalRow[], light: (id: string) => boolean): GoalRow[] =>
  [...line].sort((a, b) => lostTwice(a) - lostTwice(b) || Number(light(b.id)) - Number(light(a.id)));

/** GitHub is asked about so many pull requests that left the open list, before the turn. */
const CLOSED_PER_ROUND = 5;   // not-policy: about five seconds of nobody's turn
/** The pull requests of waiting repairs that are merged or closed. One that the list does not have but GitHub calls open is no such one: the list was old. */
export function closedAhead(d: ConductorDeps, l: Ledger, listed: NonNullable<ConductorDeps['listedPr']>): ReadonlyMap<number, string> {
  const out = new Map<number, string>(), old = d.policy.refill.openPrsMaxAgeSec * 2000;
  try {
    const gone = Object.values(l.goals).filter(g => g.status === 'verified' && +d.now - Date.parse(g.at) > old).map(g => repairPrOf(g.id, d.policy)).filter((pr): pr is number => pr !== null && !listed(pr));
    // Each round goes on after the last one asked: five that GitHub calls open would else hide a closed one behind them for ever.
    const file = join(d.dir, 'closed-asked.json'), all = [...new Set(gone)].sort((a, b) => a - b); let last = 0;
    try { last = Number(JSON.parse(readFileSync(file, 'utf8'))) || 0; } catch { /* from the first */ }
    const now = [...all.filter(pr => pr > last), ...all.filter(pr => pr <= last)].slice(0, CLOSED_PER_ROUND);
    if (now.length) writeFileSync(file, JSON.stringify(now.at(-1)));
    for (const pr of now) {
      const state = d.ports.mergedOnMain?.(pr) ? 'MERGED' : d.ports.prView(pr)?.state;
      if (state && state !== 'OPEN') out.set(pr, state);
    }
  } catch { /* no list, or GitHub did not answer: asked again in the next round */ }
  return out;
}

/** The repairs of this tick that a subagent may do, at most `room` and one for each pull request, from at most twice as many read. A reason
 *  that will not go away keeps the goal on the heavier body, so the next tick reads other pull requests. */
export function lightRepairs(d: ConductorDeps, l: Ledger, queue: readonly GoalRow[], gate: Gate, room: number, note: (row: Record<string, unknown>) => void): Map<string, GatewayRepair> {
  const fit = new Map<string, GatewayRepair>();
  const taken = new Set(Object.values(l.goals).filter(g => g.status === 'placed' || g.status === 'ship').flatMap(g => [repairPrOf(g.id, d.policy), g.pr]));
  let reads = d.ports.repairFacts && d.ports.seedRepair ? READS_PER_SEAT * room : 0;
  for (const g of repairLine(d, queue.filter(x => repairPrOf(x.id, d.policy) !== null))) {
    const pr = repairPrOf(g.id, d.policy)!;
    if (taken.has(pr)) continue;
    taken.add(pr);
    if (reads <= 0 || fit.size >= room || !mayBeLight(g)) continue;
    const why = heavy(d, g, gate);
    if (typeof why === 'object' && 'later' in why) {   // known from the list and the board, with nothing read; asked again in the next round
      if (g.notLight !== why.later) { g.notLight = why.later; note({ kind: 'repair-stays-heavy', cell: g.id, pr, why: why.later }); }
      delete g.isolationLevel;
      continue;
    }
    reads--;
    if (typeof why === 'object') { fit.set(g.id, why); delete g.notLight; delete g.isolationLevel; }
    else if (why) { g.isolationLevel = 'L3'; g.notLight = why; note({ kind: 'repair-stays-heavy', cell: g.id, pr, why }); }
    else note({ kind: 'repair-unread', cell: g.id, pr });
  }
  return fit;
}

/** What a body wrote about the commit it left for HQ: the head it started from and the head it made. */
export function repairPin(summary: string, gateway: boolean): { from: string; tip: string } | null {
  const m = gateway ? / base=([a-f0-9]{40}) tip=([a-f0-9]{40})$/.exec(summary) : / head=(?<tip>[a-f0-9]{40}) original=(?<from>[a-f0-9]{40})/.exec(summary);
  return m ? { from: m.groups?.from ?? m[1]!, tip: m.groups?.tip ?? m[2]! } : null;
}
/** HQ refused because the pull request went on without this repair. */
export const headMoved = (detail: string): boolean => detail.startsWith('head-moved');

/** The words of the repair cell. A tick asks for many cells of one board, so a board read stays for a minute. */
export function liveRepairWhy(read = (version: string): readonly { id: string; body?: string | null }[] => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js')).listChecklist(version).items;
}): (g: GoalRow) => string | null {
  const boards = new Map<string, { at: number; body: Map<string, string> }>();
  return g => {
    let board = boards.get(g.version);
    if (!board || Date.now() - board.at > 60_000) {
      try { board = { at: Date.now(), body: new Map(read(g.version).map(x => [x.id, x.body?.trim() ?? ''])) }; } catch { return null; }
      boards.set(g.version, board);
    }
    return board.body.get(g.id) || null;
  };
}

/** The landing hold on a pull request, from the file the landing reads. A file that cannot be read counts as a hold. */
export function landHoldOf(stateRoot: string, pr: number): string | null {
  const path = holdsPath(stateRoot);
  if (!existsSync(path)) return null;
  try { return String(pr) in (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>) ? 'landing hold' : null; } catch { return 'the landing holds cannot be read'; }
}

export const gitIn = (policy: FleetConductorPolicy, cwd: string) => (...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000, env: { ...process.env, GIT_SSH_COMMAND: policy.ship.gitSsh } });
  return { ok: r.status === 0, code: r.status, out: String(r.stdout ?? '').trim(), why: String(r.stderr || r.error || `exit ${r.status}`).trim().split('\n').at(-1)!.slice(0, 200) };
};
const HEAD = 'refs/fleet-repair/head', MAIN = 'refs/fleet-repair/main';

/** Reads the head of the pull request into a ref of its own, and main as the remote has it now. */
export function liveRepairFacts(t: GatewayRepair, policy: FleetConductorPolicy, cwd: string, heads?: ReadonlyMap<string, string>): { files: string[]; conflict: boolean } | null {
  const git = gitIn(policy, cwd), { remote, base } = policy.ship;
  if (heads) {
    if (heads.get(t.branch) !== t.head) return null;
    if (!git('cat-file', '-e', `${t.head}^{commit}`).ok && !git('fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', remote, `+refs/heads/${t.branch}:${HEAD}`).ok) return null;
  } else {
    const got = git('fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', remote, `+refs/heads/${t.branch}:${HEAD}`, `+refs/heads/${base}:${MAIN}`);
    if (!got.ok || git('rev-parse', HEAD).out !== t.head) return null;
  }
  const diff = git('diff', '--no-renames', '--name-only', '-z', `${MAIN}...${t.head}`), merged = git('merge-tree', '--write-tree', MAIN, t.head);
  if (!diff.ok || (merged.code !== 0 && merged.code !== 1)) return null;
  return { files: diff.out.split('\0').filter(Boolean), conflict: merged.code === 1 };
}

/** The same answer for many pull requests of one tick. Each asked GitHub by itself, and on 12-23 seven of them took 122 of the 300 seconds in
 *  which a round may place goals. Main and the list of branches are read once and serve for a minute; a head HQ already has is not fetched. */
export function repairFactsReader(policy: FleetConductorPolicy, cwd: string): (t: GatewayRepair) => ReturnType<typeof liveRepairFacts> {
  let read: { at: number; heads: Map<string, string> } | null = null;
  const now = (): typeof read => {
    const git = gitIn(policy, cwd), { remote, base } = policy.ship;
    if (!git('fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', remote, `+refs/heads/${base}:${MAIN}`).ok) return null;
    const list = spawnSync('git', ['ls-remote', '--heads', remote], { cwd, encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000, maxBuffer: policy.placement.spawnMaxBufferBytes });
    if (list.status !== 0) return null;
    return { at: Date.now(), heads: new Map(list.stdout.trim().split('\n').map(l => l.split('\trefs/heads/')).map(([sha, name]) => [name ?? '', sha ?? ''] as const)) };
  };
  return t => {
    const kept = !!read && Date.now() - read.at <= 60_000;
    if (!kept) read = now();
    if (kept && read!.heads.get(t.branch) !== t.head) read = now();   // it may have moved since that read
    return read && liveRepairFacts(t, policy, cwd, read.heads);
  };
}

/** Puts the head on the host under the name its body starts from. Call after `liveRepairFacts`, which fetched it. HQ sends only the commits of
 *  the pull request: a host without the commit it left main at would get main's source from HQ too, so it is refused, and so is a big one. */
export function liveSeedRepair(host: string, t: GatewayRepair, policy: FleetConductorPolicy, cwd: string, url = `${host}:${policy.placement.remoteRepo.replace(/^~\//, '')}`):
  { ok: true; base: string; start?: string; conflicts?: string[] } | { ok: false; detail: string; everywhere?: boolean; later?: boolean } {
  if (!/^[A-Za-z0-9._-]+$/.test(host) || !/^[a-f0-9]{40}$/.test(t.head)) return { ok: false, detail: 'unsafe host or head' };
  const git = gitIn(policy, cwd), base = git('merge-base', MAIN, t.head);
  if (!base.ok) return { ok: false, detail: `repair base: ${base.why}` };
  const has = spawnSync('sh', ['-c', `${policy.ship.gitSsh} "$0" "$1"`, host, `git -C ${policy.placement.remoteRepo} for-each-ref --count=1 --contains ${base.out} refs/heads refs/remotes${t.merge ? ` && git -C ${policy.placement.remoteRepo} rev-parse --verify refs/remotes/${policy.ship.remote}/${policy.ship.base}` : ''}`],
    { encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000 });
  if (has.status !== 0 || !has.stdout.trim()) return { ok: false, detail: `the host does not have ${base.out.slice(0, 12)}, where the pull request left main` };
  let start = t.head, from = base.out, conflicts: string[] = [];
  if (t.merge) {
    // Merged with main as the host has it, so HQ sends no source of main: a host whose main is older than the conflict leaves the goal to the next one.
    from = has.stdout.trim().split('\n').at(-1)!;
    if (!/^[a-f0-9]{40}$/.test(from) || !git('merge-base', '--is-ancestor', from, MAIN).ok) return { ok: false, later: true, detail: 'the main of the host is not one HQ knows' };
    const merged = git('merge-tree', '--write-tree', '--name-only', '--no-messages', t.head, from), [tree = '', ...names] = merged.out.split('\n').filter(Boolean);
    if (merged.code !== 1 || !/^[a-f0-9]{40}$/.test(tree)) return { ok: false, later: true, detail: merged.ok ? 'the main of the host is older than the conflict' : `repair merge: ${merged.why}` };
    // A file that one side deleted carries no marker, and whether it stays deleted is not for a light body to say.
    const gone = names.find(f => !git('cat-file', '-e', `${t.head}:${f}`).ok || !git('cat-file', '-e', `${from}:${f}`).ok);
    if (gone) return { ok: false, everywhere: true, detail: `one side deleted ${gone}` };
    const made = git('-c', 'user.name=elanous', '-c', 'user.email=fleet@elanous.invalid', 'commit-tree', tree, '-p', t.head, '-p', from, '-m', `Merge main into #${t.pr}, conflicts marked for the repair`);
    if (!made.ok) return { ok: false, detail: `repair merge: ${made.why}` };
    start = made.out; conflicts = names;
  }
  const bytes = git('rev-list', '--objects', '--disk-usage', start, `^${base.out}`, `^${from}`);
  if (!bytes.ok || !(Number(bytes.out) <= policy.ship.repairSeedMaxBytes)) return { ok: false, everywhere: true, detail: `the commits of the pull request are ${bytes.ok ? `${bytes.out} bytes` : 'unread'}, over ${policy.ship.repairSeedMaxBytes}` };
  const sent = git('push', '-q', url, `${start}:refs/heads/capsule-base/${start}`);
  return sent.ok ? { ok: true, base: from, ...(t.merge ? { start, conflicts } : {}) } : { ok: false, detail: `repair seed: ${sent.why}` };
}
