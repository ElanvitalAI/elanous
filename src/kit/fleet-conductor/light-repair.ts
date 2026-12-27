// LIGHT-REPAIR (REPAIR-GOALS-GO-TO-SUBAGENTS · CEO 12-23 «most of the work through many small subagents»). S: 233 of 513 waiting goals repair an
// open pull request, and every one took a mission or a child harness. Q: which of them may a subagent do, and who writes to the pull request?
// A: only a repair of the fleet's own branch that merges with main and touches no security, money or customer part. HQ puts the exact head on
// the host, the body commits there without a GitHub login, and HQ pushes: never forced, and only when the head is still the one it sent.
// Observation: `repair-stays-heavy` and `hq-shipped` events. Decision: the pull request as read in this tick. Recovery: a head that moved
// sends the goal back to start from the new head; a repair that failed in a subagent goes on in a heavier body.
import { execFile, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findSameHeadPregateReceipt, listPregateReceiptDirs, readPregateRedReceipts } from '../receipt/index.js';
import { security4Hits } from '../../judge-butler/done-when.js';
import { holdsUnreadable, readHolds } from '../../land-graph/land-graph.js';
import { heldMark, loadReviewHoldPolicy } from '../../land-graph/review-hold.js';
import { prCellIds } from '../cell-busy/index.js';
import type { PushRight } from './foreign-pr.js';
import type { ConductorDeps, GoalRow, Ledger } from './graph-nodes.js';
import { idleKept, personKept } from './idle-branch.js';
import { repairPrOf, type FleetConductorPolicy } from './index.js';
import { CHECK, TEST } from './lost-test.js';
import { namedFirst } from './stage-share.js';
import type { GatewayRepair } from './spot-repair.js';

interface Gate { target(g: GoalRow): GatewayRepair | undefined; rightOf(g: GoalRow): PushRight | null; named(g: GoalRow): { title: string; labels: readonly string[] } }

/** The first of these files that a light body may not change: security, money or a customer's PC. */
export function keptFile(files: readonly string[]): string | null {
  const kept = security4Hits(files)[0] ?? files.find(f => loadReviewHoldPolicy().budgetSpentExcept?.some(x => x.test(f)));
  return kept ? `security, money or a customer's PC: ${kept}` : null;
}
/** The rules of landing. A repair that rewrites the rule which refused it has repaired nothing (12-25: ten bodies widened `proof_only.exempt_ids`,
 *  and one of them landed). A pull request that was about the rule before the repair keeps its file. */
const LANDING_RULE = /^graphs\/policies\/(?:land-train|review-hold|judging|judge-standards)\.yaml$|^src\/land-graph\/train\/(?:proof-only|system-share)(?:\.test)?\.ts$/;
/** Why this repair may not go out: it changed a rule of landing that neither main nor the pull request before it had changed · null = none. */
export function ruleRewritten(git: (args: string[]) => { status: number | null; stdout: string }, main: string, from: string, head: string): string | null {
  const unread: string[] = [];
  const read = (...args: string[]): string => { const r = git(args); if (r.status !== 0) unread.push(args[0]!); return r.status === 0 ? r.stdout : ''; };
  const files = (a: string, b: string): string[] => read('diff', '--no-renames', '--name-only', '-z', a, b).split('\0');
  const named = files(from, head).some(f => LANDING_RULE.test(f));   // most repairs end here, with one read
  const before = named ? files(read('merge-base', main, from).trim(), from) : [];
  const rule = named ? files(read('merge-base', main, head).trim(), head).find(f => LANDING_RULE.test(f) && !before.includes(f)) : undefined;
  if (unread.length) return `repair rule: ${unread[0]} could not be read`;
  return rule ? `${NOT_FOR_LIGHT}: a rule of landing that this pull request was not about: ${rule}` : null;
}
/** A cell whose done-when is a scene on main is done by the scene: its pull request says so, in the words the train reads. */
export const sceneCellSays = (id: string, done: string): string[] => /^The scene \S+ (?:is on main|looks at)(?![\w-])/u.test(done) ? ['', `Changes: tests only — ${id} asks for a scene and nothing else.`] : [];

/** A worker's answer is a request, never evidence. Require the entire done-when to be the quoted scene sentence. */
export function proofOnlyAnswer(answer: string, id: string, cell: { title: string; body?: string; doneCriterion?: string; contract?: { core: readonly { claim: string }[] } } | null): { line?: string; why: string; quote?: string } {
  const match = /^PROOF_ONLY_ANSWER: tests only — "([^"\r\n]+)"\s*$/mu.exec(answer);
  if (!match) return { why: 'no valid PROOF_ONLY_ANSWER' };
  const quote = match[1]!;
  if (!cell) return { quote, why: 'cell text could not be read' };
  if (![cell.title, cell.body, cell.doneCriterion, ...cell.contract?.core.map(c => c.claim) ?? []].some(s => s?.includes(quote))) return { quote, why: 'quoted sentence is not in the cell text' };
  // Fail closed on additional claims: a scene-like prefix does not erase a product requirement.
  const done = cell.doneCriterion?.trim() ?? '';
  if (quote !== done || !/\bscenes?\b/iu.test(cell.title) || !/^The scene \S+ (?:is on main|looks at)\b[^\n]*[.!?]$/u.test(done) || /[.!?]\s+\S/u.test(done) || /\b(?:and|also|repair|fix|change|implement|product)\b/iu.test(done) || cell.body?.trim() || cell.contract?.core.length) return { quote, why: 'cell does not establish scenes only' };
  return { quote, line: `Changes: tests only — ${id}: ${done}`, why: 'cell asks for a scene only' };
}
/** A goal declares its scope on its own line, never by its heading. */
export const asksForScenes = (goal: string): boolean => {
  const explicit = /^Asks for: scenes only[\t ]*\r?$/mu.test(goal)
    && !/\b(?:repair|fix|change|implement|modify|update)\s+(?:the\s+)?product\b/iu.test(goal);
  const followUp = /^(?:FU:\s*)?author the (?:missing |proof )?scene(?: that is red on main)?[.!]?$/iu.test(goal.trim());
  return explicit || followUp;
};
/** Every changed file is a scene or a test: read from the commit, so that the line below is never written over a product change. */
export const onlyScenes = (files: readonly string[]): boolean => files.length > 0 && files.every(f => TEST.test(f));
export const SCENES_ONLY = 'Changes: tests only — the goal asks for the scenes of these cells and nothing else.';
export const NOT_FOR_LIGHT = 'the repair touched';
/** The refusals of `lostTest` and `lostOfMain`: the repair may be right, and a test asks for less than before. */
export const ASKS_LESS = /^the repair touched: (?:what a test|a test that is gone)/;
export { lostTest } from './lost-test.js';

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
/** Where a pull request stands for the line of repairs · `clear` = its head was read and nothing core is open · `lines` = how many it changes · null = not known yet */
export interface RepairStanding { readonly clear: boolean; readonly lines: number | null }
/** The order in which waiting repairs are taken: one that lost twice comes last, then the ones a goal walk waits for. Then, where the standing of the
 *  pull requests is known, NEAREST-REPAIR-FIRST: an open P0 cell of the current release, a clear review that only a check keeps from landing, the
 *  smallest change, the longest wait. Without it: what the release asks for first, then the newest red.
 *  NEAREST-REPAIR-FIRST (DIRECTOR 12-26 11:38): 281 repairs of 30 hours waited, half of them over 9.3 hours, and 6 ran. The newest came first, so 106
 *  pull requests with a clear review and one red check stood behind changes that were not even agreed.
 *  WALK-REPAIR-STANDS-FIRST (12-25): the walk of #57040 asked for its repair at 12:54Z. The line takes the newest red first, about 400 repairs
 *  waited, and at least 90 that were asked later got a body before this one was tried at 16:27Z. The walk waits 90 minutes for a new head, so it
 *  wrote down two repairs that no body had begun, and the third sends it to a person. A living walk holds one of a few places and a clock; there
 *  are never more such repairs than walks at once, so the others lose nothing but that many turns. */
export function repairLine(d: ConductorDeps, rows: readonly GoalRow[]): GoalRow[] {
  let walked: ReadonlySet<number> = new Set();
  try { walked = d.ports.walkedPrs?.() ?? walked; } catch { /* unread = nobody is first */ }
  const waitedFor = (g: GoalRow): number => { const pr = walked.size ? repairPrOf(g.id, d.policy) : null; return Number(pr !== null && walked.has(pr)); };
  let place = new Map<string, number>();
  try { const boards = d.ports.boards(0); place = new Map((Array.isArray(boards) && boards[0] ? d.ports.roster?.(boards[0]) ?? [] : []).map((id, i) => [id, i])); } catch { /* no order = the newest first */ }
  const cells = new Map(rows.map(g => {
    const pr = repairPrOf(g.id, d.policy); let title = '';
    try { title = (pr !== null && d.listedPr?.(pr)?.title) || ''; } catch { /* no list */ }
    return [g.id, title ? [...prCellIds({ title })] : []];
  }));
  const rank = new Map(rows.map(g => [g.id, Math.min(Infinity, ...cells.get(g.id)!.map(c => place.get(c) ?? Infinity))]));
  const by = (a: number, b: number): number => (a === b ? 0 : a - b);
  const stands = new Map<string, RepairStanding>();
  if (d.ports.repairStanding) for (const g of rows) {
    const pr = repairPrOf(g.id, d.policy);
    try { const head = pr === null ? undefined : d.listedPr?.(pr)?.head, s = head ? d.ports.repairStanding(pr!, head) : null; if (s) stands.set(g.id, s); } catch { /* unread = behind the ones that are known */ }
  }
  const lines = (g: GoalRow): number => stands.get(g.id)?.lines ?? Infinity;
  let must: ReadonlySet<string> = new Set();
  if (stands.size) try { must = d.ports.releaseP0?.() ?? must; } catch { /* unread = none stands first for it */ }
  const p0 = (g: GoalRow): number => Number(cells.get(g.id)!.some(c => must.has(c)));
  const asked = askedFirst(d.policy);
  if (stands.size) return [...rows].sort((a, b) => by(lostTwice(a), lostTwice(b)) || asked(b) - asked(a) || by(waitedFor(b), waitedFor(a)) || by(p0(b), p0(a)) || Number(stands.get(b.id)?.clear ?? false) - Number(stands.get(a.id)?.clear ?? false)
    || by(lines(a), lines(b)) || (a.redAt ?? a.at).localeCompare(b.redAt ?? b.at));
  return [...rows].sort((a, b) => by(lostTwice(a), lostTwice(b)) || asked(b) - asked(a) || by(waitedFor(b), waitedFor(a)) || by(rank.get(a.id)!, rank.get(b.id)!) || (b.redAt ?? b.at).localeCompare(a.redAt ?? a.at));
}

/** The repairs that wait too long although nobody asks anything more of their change: a clear review, and a red for more than `hours`. The longest first. */
export function clearWaits(d: ConductorDeps, rows: readonly GoalRow[], hours: number): { pr: number; hours: number }[] {
  if (!d.ports.repairStanding) return [];
  return rows.flatMap(g => {
    const pr = repairPrOf(g.id, d.policy), waited = (+d.now - Date.parse(g.redAt ?? g.at)) / 3_600_000;
    if (pr === null || !(waited > hours)) return [];
    try { const head = d.listedPr?.(pr)?.head; return head && d.ports.repairStanding!(pr, head)?.clear ? [{ pr, hours: Math.floor(waited) }] : []; } catch { return []; }
  }).sort((a, b) => b.hours - a.hours);
}

/** HELD-PR-REPAIR-FINDS-A-SEAT (12-25: 103 repairs waited for one of four hosts with a login because their pull request was held, while 20 spots were free).
 *  A landing hold says when the change may land, not who may repair it: HQ pushes the repair and the hold stays on the pull request. It keeps the
 *  repair from a light body only when the hold cannot be read, names work a light body may not do, or says that another round takes its place. */
const KEPT_WORK = /secret|money|paid|payment|permission|delet|customer|security|credential|login|approval|signing key|비밀|돈|결제|권한|삭제|지우|고객|보안/iu;   // not-policy: the words of DIRECTOR's rule of 12-25
const REPLACED = /not finished|unfinished|(?:next|second) round|open parts|superseded|replaces it|들어 있음|다시 짜/iu;   // not-policy: how such a hold is written
export function holdKeepsRepair(hold: string | null): string | null {
  if (!hold) return null;
  if (!hold.startsWith(LANDING_HOLD)) return hold;
  return KEPT_WORK.test(hold) ? 'the hold names guarded work' : REPLACED.test(hold) ? 'another round takes its place' : null;
}

// An asker without a board (a goal walk, an organ) writes the refusal into the task line (landRepairUnitGoal).
const ASKED = /^Task: PR #\d+ @ [0-9a-f]+ — (.+)$/mu;
/** Only titles that actually identify the repair are useful when the board is unavailable. */
const REPAIR_TITLE = /^(?:proof only: .+ asks for a repair\b.*|Repair the red check of PR #\d+\b.*|salvaged-draft #\d+\b.*)$/iu;

/** The named board cell, not the repair cell that repeats the landing's refusal. */
export function proofRepairBrief(why: string | null, files: readonly string[] | null, read: (id: string) => { title: string; body?: string; doneCriterion?: string; contract?: { core: readonly { claim: string }[] } } | null): string {
  const id = /proof only: ([^\s]+) asks for a repair/u.exec(why ?? '')?.[1];
  if (!id) return '';
  let cell: ReturnType<typeof read> = null;
  try { cell = read(id); } catch { /* Never invent the missing cell. */ }
  return [
    `Proof-only refusal names cell ${id}.`,
    cell ? `Cell title: ${cell.title}\nCell done-when: ${cell.doneCriterion || '(not available)'}\nCell body: ${cell.body || '(not available)'}\nCore claims: ${cell.contract?.core.map(c => c.claim).join('; ') || '(not available)'}` : 'Cell text could not be read at HQ; do not assume it asks for scenes only.',
    `PR changed files: ${files?.join(', ') || '(not available)'}`,
    'Make the product change the cell asks for, with its scene, or end with PROOF_ONLY_ANSWER: tests only — "<the sentence of the cell that asks for scenes only>". HQ must judge the answer against the cell.',
  ].join('\n');
}
/** What refused this pull request, in the words its body gets: its cell, its own red check, or the one who asked · null = nobody said it. */
export const refusalOf = (d: Pick<ConductorDeps, 'ports'>, g: GoalRow, target?: GatewayRepair): string | null => {
  let board: string | null | undefined;
  try { board = d.ports.repairWhy?.(g); } catch { /* the board is not available here */ }
  const named = board?.trim() || g.ownPrRefused?.trim() || ASKED.exec(g.goal ?? '')?.[1]?.trim() || (g.title?.trim() && REPAIR_TITLE.test(g.title.trim()) ? g.title.trim() : null);
  if (named || !target) return named;
  try { return d.ports.repairHeadWhy?.(target.pr, target.head)?.trim() || null; } catch { return null; }
};

/** Only a receipt and review bound to this exact head may supply the missing refusal. */
export function repairHeadWhyReader(stateRoot: string, seatState: string): (pr: number, head: string) => string | null {
  return (pr, head) => {
    if (!/^[a-f0-9]{40}$/.test(head)) return null;
    try {
      const receipt = readPregateRedReceipts(listPregateReceiptDirs(pr, 'PREGATE-RED', seatState), head, pr)[0];
      const last = findSameHeadPregateReceipt(seatState, pr, head);
      if (receipt && (!last || (receipt.mtimeMs ?? 0) > (last.mtimeMs ?? 0))) {
        const raw = JSON.parse(readFileSync(join(receipt.dir, 'receipt.json'), 'utf8')) as { mode?: string; steps?: { name?: string; exit?: number }[] };
        const failed = raw.mode === 'light' && raw.steps?.find(s => typeof s.name === 'string' && typeof s.exit === 'number' && s.exit !== 0);
        if (failed) return `red light check: ${failed.name} exit ${failed.exit}`;
      }
    } catch { /* no readable receipt */ }
    try {
      const review = JSON.parse(readFileSync(join(stateRoot, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), 'utf8')) as { headCommit?: string; findings?: { class?: string; text?: string }[] };
      if (review.headCommit && review.headCommit !== head) return null;
      return review.findings?.filter(f => f.class === 'core' && f.text?.trim()).map(f => f.text!.trim()).join('\n') || null;
    } catch { return null; }
  };
}

/** Why this repair needs a heavier body · `later` = for a reason that can go away, found without reading the change · a target = a subagent may
 *  do it · undefined = could not be read now. */
function heavy(d: ConductorDeps, g: GoalRow, gate: Gate): string | { later: string } | GatewayRepair | undefined {
  const right = gate.rightOf(g);
  if (!right) return undefined;
  if (right.right === 'refuse') return undefined;
  const target = gate.target(g);
  if (!target) return 'its branch is not one HQ may push';
  if (d.policy.foreignPr.keepPrs.includes(target.pr) && !d.policy.foreignPr.ownBranch.test(target.branch)) return { later: 'it must end without help (foreign_pr.keep_prs)' };
  if (target.proposal) {
    try {
      const made = d.headAt ? d.headAt(target.head) : d.ports.headTimes?.([target.head]).get(target.head);
      const lane = d.ports.hqLaneText?.();
      if (/^release\//i.test(target.branch) || lane == null || lane.split('\n').some(x => x.split('|')[0]!.trim() === String(target.pr))) return { later: 'another seat owns the branch' };
      if (!(d.policy.foreignPr.idlePushH > 0) || typeof made !== 'number' || !Number.isFinite(made) || +d.now - made < d.policy.foreignPr.idlePushH * 3_600_000 || d.ports.branchWork?.(target.branch, target.head) !== null)
        return { later: 'the owner may still be working on the branch' };
      if (personKept(gate.named(g))) return { later: 'stays with a person' };
      const hold = d.ports.landHold?.(target.pr) ?? null;
      if (hold === 'landing hold') return { later: 'held: landing hold has no reason' };
    } catch { return { later: 'the owner may still be working on the branch' }; }
  }
  const policy = loadReviewHoldPolicy(), held = heldMark(gate.named(g), policy) ?? holdKeepsRepair(d.ports.landHold?.(target.pr) ?? null);
  if (held) return { later: `held: ${held}` };
  if (!refusalOf(d, g, target)) return { later: 'no task, title, check or review says what was refused' };
  const facts = d.ports.repairFacts!(target);
  if (!facts) return undefined;
  if (!facts.files.length) return 'it changes nothing against main';
  // CONFLICT-REPAIRED-ON-SPOT: 47 of the 137 repairs that waited at 00:20 on 12-24 were conflicts, and only a host with a login took them.
  return keptFile(facts.files) ?? (target.idle || target.proposal ? idleKept(facts.files) : null) ?? (facts.conflict ? { ...target, merge: true } : target);
}

// RED-REPAIR-STARTS-NOW: `subagent_share` draws who does new work. It also kept six of ten repairs from the light body, and the heavier one had two
// hosts (12-23: 121 red pull requests in 11 hours, 17 repairs started, none within 5 minutes). A repair is judged by what it changes, not drawn.
// A row that a build before 12-24 put on the heavier body does not say why, and most reasons were ones that go away: it is asked once more.
const mayBeLight = (g: GoalRow): boolean =>
  g.attempts <= (g.revived?.attempts ?? 0) && !g.isolationTags?.includes('risk:security4') && !(g.contract?.core ?? []).some(c => c.security4 !== 'none' && c.security4 !== 'unknown') && (!g.isolationLevel || g.isolationLevel === 'L2b' || (g.isolationLevel === 'L3' && !g.notLight && !g.childNext && !g.promotion)) && !g.askRunId && !g.triage && !g.missionAgent;
/** Pull requests read in one tick for each body there is room for: most of them turn out to need a heavier body. */
const READS_PER_SEAT = 2;

/** The first repair line reads light candidates before the rest of the queue. */
export function repairHeadsAhead(d: ConductorDeps, l: Ledger, listed: NonNullable<ConductorDeps['listedPr']>): string[] {
  const rows = Object.values(l.goals).filter(g => g.status === 'verified' && repairPrOf(g.id, d.policy) !== null);
  const first = d.ports.repairFacts && d.ports.seedRepair ? rows.filter(mayBeLight) : [];
  const ids = new Set(first.map(g => g.id));
  return [...first, ...rows.filter(g => !ids.has(g.id))].flatMap(g => {
    const pr = repairPrOf(g.id, d.policy), head = pr === null ? undefined : listed(pr)?.head;
    return head ? [head] : [];
  });
}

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
    if (!p.ownBranch.test(v.branch) && !v.labels?.some(x => p.delegateLabels.includes(x))) {
      try {
        const made = d.headAt ? d.headAt(v.head) : d.ports.headTimes?.([v.head]).get(v.head);
        if (!(p.idlePushH > 0) || typeof made !== 'number' || !Number.isFinite(made) || +d.now - made < p.idlePushH * 3_600_000 || d.ports.branchWork?.(v.branch, v.head) !== null) continue;
      } catch { continue; }
    }
    const target = { pr, branch: v.branch, head: v.head };
    try { seen.set(key(target), ask(target)); } catch { seen.set(key(target), null); }
  }
  return t => seen.has(key(t)) ? seen.get(key(t))! : ask(t);
}

/** The same line with the repairs that any host can take before those that need a host with a login. One that lost twice stays behind both. */
export const lightFirst = (line: readonly GoalRow[], light: (id: string) => boolean, asked: (g: GoalRow) => number = () => 0): GoalRow[] =>
  [...line].sort((a, b) => lostTwice(a) - lostTwice(b) || asked(b) - asked(a) || Number(light(b.id)) - Number(light(a.id)));
/** NAMED-REPAIR-FIRST: 1 for a repair that the order of a person names (`board.first.cells`). It stands before every other one of the repairs' own places. */
export const askedFirst = (policy: FleetConductorPolicy) => (g: GoalRow): number => Number(namedFirst(g.id, policy.board.first));

/** GitHub is asked about so many pull requests that left the open list, before the turn. */
const CLOSED_PER_ROUND = 5;   // not-policy: about five seconds of nobody's turn
/** Read a PR's finished state from the same main and GitHub ports as the conductor. Unknown and open are not finished. */
export function finishedPrState(d: ConductorDeps, pr: number): string | undefined {
  try {
    const state = d.ports.mergedOnMain?.(pr) ? 'MERGED' : d.ports.prView(pr)?.state;
    return state && state.toUpperCase() !== 'OPEN' ? state : undefined;
  } catch { return undefined; }
}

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
      const state = finishedPrState(d, pr);
      if (state) out.set(pr, state);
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

const LANDING_HOLD = 'landing hold';
/** The landing hold on a pull request, from the file the landing reads. A file that cannot be read counts as a hold. */
export function landHoldOf(stateRoot: string, pr: number): string | null {
  try {
    const held = readHolds(stateRoot);
    if (holdsUnreadable(held)) return 'the landing holds cannot be read';
    return held[String(pr)] ? `${LANDING_HOLD}: ${held[String(pr)]!.reason}` : null;
  } catch { return 'the landing holds cannot be read'; }
}

/** READ-FIRST-HOLDS-ITSELF: a hold that somebody else put on it stays, and says both reasons. DIRECTOR's own hold is already enough.
 *  Holds that cannot be read are thrown: the caller tries again. */
export function holdForReading(stateRoot: string, pr: number, reason: string): void {
  const { readHolds, setHold, holdsUnreadable } = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
  const view = readHolds(stateRoot), held = view[String(pr)];
  if (holdsUnreadable(view)) throw new Error('the landing holds cannot be read');
  if (held?.by === 'DIRECTOR' || held?.reason.includes(reason)) return;
  setHold(stateRoot, pr, held ? `${reason} · ${held.reason}` : reason, 'OP', new Date());
}

export const gitIn = (policy: FleetConductorPolicy, cwd: string) => (...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000, env: { ...process.env, GIT_SSH_COMMAND: policy.ship.gitSsh } });
  return { ok: r.status === 0, code: r.status, out: String(r.stdout ?? '').trim(), why: String(r.stderr || r.error || `exit ${r.status}`).trim().split('\n').at(-1)!.slice(0, 200) };
};
const HEAD = 'refs/fleet-repair/head', MAIN = 'refs/fleet-repair/main';

/** Heads measured in one round; the others keep their place behind until a later one. A head never changes size, so each is measured once. */
const SIZES_PER_ROUND = 60;   // not-policy: about three seconds of local git
/** UNREAD-SIZE-RESTS (12-26: two heads whose size git could not say took 20 to 50 s of CPU each, again in every round). One that failed after a long look is asked again after this;
 *  one that HQ does not hold yet answers at once and is asked in the next round. */
const UNREAD_SIZE_RESTS_MS = 6 * 60 * 60_000; // not-policy: a head never changes; only what HQ holds of it can
const LONG_LOOK_MS = 1000; // not-policy: a size takes less than a tenth of this
/** Reads `RepairStanding` from the review of exactly this head and from the commits HQ already has. Nothing is fetched for it. */
export function repairStandingReader(stateRoot: string, dir: string, policy: FleetConductorPolicy, cwd: string,
  measure: (head: string) => Promise<string | null> = head => new Promise(resolve => execFile('git', ['diff', '--numstat', '--no-renames', `refs/remotes/${policy.ship.remote}/${policy.ship.base}...${head}`],
    { cwd, encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } },
    (error, stdout) => resolve(error ? null : stdout)))): ((pr: number, head: string) => RepairStanding) & { ahead(heads: readonly string[]): Promise<void> } {
  const file = join(dir, 'repair-sizes.json'), unreadFile = join(dir, 'repair-sizes-unread.json'), clear = new Map<string, boolean>();
  const saved = (at: string): Record<string, number> => { try { return JSON.parse(readFileSync(at, 'utf8')) as Record<string, number>; } catch { return {}; } }; // nothing saved
  const sizes = saved(file), unread = Object.fromEntries(Object.entries(saved(unreadFile)).filter(([, at]) => Date.now() - at < UNREAD_SIZE_RESTS_MS));
  const read = (pr: number, head: string): RepairStanding => {
    const key = `pr-${pr}-${head.slice(0, 12)}.json`;
    if (!clear.has(key)) {
      let ok = false;
      try {
        const v = JSON.parse(readFileSync(join(stateRoot, 'review-results', key), 'utf8')) as { verdict?: string; reviewed?: boolean; findings?: { class?: string }[] };
        ok = v.reviewed !== false && typeof v.verdict === 'string' && v.verdict.toLowerCase() !== 'fail' && !(v.findings ?? []).some(x => x.class === 'core');
      } catch { /* not reviewed at this head */ }
      clear.set(key, ok);
    }
    return { clear: clear.get(key)!, lines: sizes[head] ?? null };
  };
  return Object.assign(read, { ahead: async (heads: readonly string[]) => {
    const pending = [...new Set(heads)].filter(h => sizes[h] === undefined && unread[h] === undefined).slice(0, SIZES_PER_ROUND);
    const work = async (): Promise<void> => {
      for (;;) {
        const head = pending.shift();
        if (!head) return;
        const began = Date.now();
        let out: string | null;
        try { out = await measure(head); } catch { out = null; }
        if (out === null) { if (Date.now() - began >= LONG_LOOK_MS) unread[head] = Date.now(); }
        else sizes[head] = out.split('\n').reduce((n, l) => { const [add, del] = l.split('\t'); return n + (Number(add) || 0) + (Number(del) || 0); }, 0);
      }
    };
    await Promise.all(Array.from({ length: policy.placement.repairSizeConcurrency }, () => work()));
    try { writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(sizes).slice(-5000)))); writeFileSync(unreadFile, JSON.stringify(unread)); } catch { /* measured again next round */ }
  } });
}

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
