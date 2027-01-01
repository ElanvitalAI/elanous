// LIGHT-REPAIR (REPAIR-GOALS-GO-TO-SUBAGENTS · CEO 12-23 «most of the work through many small subagents»). S: 233 of 513 waiting goals repair an
// open pull request, and every one took a mission or a child harness. Q: which of them may a subagent do, and who writes to the pull request?
// A: only a repair of the fleet's own branch that merges with main and touches no security, money or customer part. HQ puts the exact head on
// the host, the body commits there without a GitHub login, and HQ pushes: never forced, and only when the head is still the one it sent.
// Observation: `repair-stays-heavy` and `hq-shipped` events. Decision: the pull request as read in this tick. Recovery: a head that moved
// sends the goal back to start from the new head; a repair that failed in a subagent goes on in a heavier body.
import { execFile, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join, posix } from 'node:path';
import { bring } from '../git-bring/index.js';
import { findSameHeadPregateReceipt, listPregateReceiptDirs, readPregateRedReceipts } from '../receipt/index.js';
import { security4Hits } from '../../judge-butler/done-when.js';
import { contractIsGuarded } from '../../worker/capsule-isolation.js';
import { holdsUnreadable, holdVerdict, readHolds } from '../../land-graph/land-graph.js';
import { inheritedHold } from '../../land-graph/inherited-hold.js';
import { heldMark, loadReviewHoldPolicy } from '../../land-graph/review-hold.js';
import { prCellIds } from '../cell-busy/index.js';
import type { PushRight } from './foreign-pr.js';
import type { ConductorDeps, GoalRow, Ledger } from './graph-nodes.js';
import { waitsForPr } from './kept-pr.js';
import { freeScreenFile, namesKept, namesSignIn } from './guarded-repair.js';
import { idleKept, personKept } from './idle-branch.js';
import { inBash, remoteHomePath, repairPrOf, repairSubject, type FleetConductorPolicy } from './index.js';
import { CHECK, TEST } from './lost-test.js';
import { namedFirst, oldestInTurn } from './stage-share.js';
import type { GatewayRepair } from './spot-repair.js';
import type { PrReds, RedHead } from './tries.js';

/** The names of a red head that more than one pull request can share: not the ones its own files cause (OWN-FAILURE-HAS-NO-CARRIER). */
export const sharableNames = (red: Pick<RedHead, 'names' | 'own'>): readonly string[] => red.own?.length ? red.names.filter(n => !red.own!.includes(n)) : red.names;

/** Names shared by distinct PRs' current red heads; old heads and unnamed receipts prove nothing. A failure of a pull request's own
 *  files is shared with nobody: every pull request repairs its own. */
export function sharedRedNames(reds: ReadonlyMap<number, PrReds>): Map<string, number[]> {
  const names = new Map<string, number[]>();
  for (const [pr, row] of reds) {
    if (!row.present || !row.reds[0]) continue;
    for (const name of new Set(sharableNames(row.reds[0]))) {
      if (!name.trim()) continue;
      const prs = names.get(name) ?? [];
      prs.push(pr); names.set(name, prs);
    }
  }
  return new Map([...names].filter(([, prs]) => prs.length > 1).map(([name, prs]) => [name, prs.sort((a, b) => a - b)]));
}

interface Gate { target(g: GoalRow): GatewayRepair | undefined; rightOf(g: GoalRow): PushRight | null; branch?(g: GoalRow): string | undefined; named(g: GoalRow): { title: string; labels: readonly string[] } }

/** The first of these files that a light body may not change: security, money or a customer's PC. */
export function keptFile(files: readonly string[]): string | null {
  const kept = security4Hits(files)[0] ?? files.find(f => loadReviewHoldPolicy().budgetSpentExcept?.some(x => x.test(f)));
  return kept ? `security, money or a customer's PC: ${kept}` : null;
}
/** SCENE-REPAIRS-NEED-NO-LOGIN (12-29: 86 of 219 repairs kept for a server with a login were kept for the path of a scene or a test, and five
 *  servers with room had no login). A change of scenes and tests alone is no part of the product: a light body may repair it. With one product
 *  file beside them the rule of `keptFile` stands as it was. Asked before the start, and again of the finished commit right before the push. */
export function keptFromLight(files: readonly string[]): string | null {
  const why = onlyScenes(files) ? null : keptFile(files);
  return why && TEST.test(/: (?:[\w-]+:)?(\S+)$/u.exec(why)?.[1] ?? '') ? `${why} beside ${files.find(f => !TEST.test(f))}` : why;
}
const guardedFile = (file: string): boolean => security4Hits([file]).length > 0 || !!loadReviewHoldPolicy().budgetSpentExcept?.some(x => x.test(file));
const signInTest = (file: string): boolean => security4Hits([file]).length > 0 || namesSignIn(file);
/** A-TEST-NAME-GUARDS-NO-PRODUCT (1 January: 13 of 99 repairs that waited for the name of a file waited only for a scene called «…install…» or «…budget…» beside an
 *  unguarded product file, the oldest since 26 December). True = the guarded names here are all names of tests, none of them for sign-in, keys or permissions:
 *  what these tests are about decides, and that is read from the tests themselves (`testOfGuard`). */
export const guardedByTestName = (files: readonly string[]): boolean => {
  const guarded = files.filter(guardedFile);
  return guarded.length > 0 && !onlyScenes(files) && guarded.every(f => TEST.test(f) && !signInTest(f));
};
const TESTS_READ = 40;   // not-policy: one pull request names up to ten; more than this is not read and stays guarded
/** The first test of this change, whatever its name, that is about a guard: it loads or names a guarded product file, or a scene it starts does. null = none is · `read` gives a
 *  file of the head, or null. A test that could not be read stays guarded. Scenes named only inside an unguarded helper are not followed. */
export function testOfGuard(files: readonly string[], read: (path: string) => string | null): string | null {
  const todo = files.filter(f => TEST.test(f)), seen = new Set<string>();
  for (let file = todo.shift(); file; file = todo.shift()) {
    if (seen.has(file)) continue;
    if (seen.size >= TESTS_READ) return `more than ${TESTS_READ} tests to read`;
    seen.add(file);
    const text = read(file);
    if (text === null) return `${file} could not be read`;
    const near = [...text.matchAll(/['"`](\.{1,2}\/[^'"`\s]+)['"`]/g)].map(m => posix.normalize(posix.join(posix.dirname(file!), m[1]!)));
    for (const named of [...near, ...[...text.matchAll(/\b(?:src|apps|scripts|enterprise|graphs|test)\/[\w./-]+\.\w+/g)].map(m => m[0])].map(x => x.replace(/\.js$/u, '.ts'))) {
      if (!guardedFile(named)) continue;
      if (!TEST.test(named) || signInTest(named)) return `${file} is about ${named}`;
      todo.push(named);
    }
  }
  return null;
}
/** GUARDED-REPAIR step one: may the fleet repair this pull request of its own although it touches guarded files? `kept` = the first file that says no ·
 *  `guarded` = the guarded files it may repair (none = an ordinary change). A test beside them goes by the same words of its name. `tests` = the answer
 *  of `testOfGuard` when only tests carry a guarded name; not asked = they stay. */
export function fleetRepair(files: readonly string[], tests?: string | null): { kept: string | null; guarded: readonly string[] } {
  if (!keptFromLight(files)) return { kept: null, guarded: [] };
  const guarded = files.filter(guardedFile), free = (f: string): boolean => !security4Hits([f]).length && (freeScreenFile(f) || (TEST.test(f) && !namesKept(f)));
  if (tests !== undefined && guardedByTestName(files)) return tests ? { kept: `security, money or a customer's PC: ${tests}`, guarded: [] } : { kept: null, guarded };
  // Scenes with a guarded name beside an unguarded product file are not what step one is for: they stay as they were.
  const stays = guarded.find(f => !free(f)) ?? (guarded.some(f => freeScreenFile(f) && !TEST.test(f)) ? undefined : guarded[0]);
  return stays ? { kept: `${keptFile([stays])}${TEST.test(stays) ? ` beside ${files.find(f => !TEST.test(f))}` : ''}`, guarded: [] } : { kept: null, guarded };
}
type ReadTest = (path: string) => string | null;
/** Asked at HQ of the finished repair of the fleet's own branch, before the push: `before` = the files of the pull request that was repaired. A
 *  guarded one gets no file more than it had, not even a test. `guarded` = the head goes out with the mark that ends every earlier proof.
 *  `read` and `readBefore` give a file of the finished head and of the head before: a repair that made a test be about a guard ends here. */
export function fleetRepairPush(files: readonly string[], before: readonly string[], read?: ReadTest, readBefore?: ReadTest): { kept: string | null; guarded: readonly string[] } {
  const about = (list: readonly string[], by?: ReadTest): string | null | undefined => by && guardedByTestName(list) ? testOfGuard(list, by) : undefined;
  const now = fleetRepair(files, about(files, read)), was = fleetRepair(before, about(before, readBefore));
  if (now.kept) return now;
  const guarded = [...new Set([...was.guarded, ...now.guarded])], more = guarded.length || was.kept ? files.find(f => !before.includes(f)) : undefined;
  return { kept: more ? `${more}, and this guarded pull request did not change that file before` : null, guarded };
}
/** LIGHT-ASKED-WHERE-IT-IS-PLACED (12-29 13:25 to 13:31: three repairs were kept heavy and minutes later placed light. The rule had changed in between with an
 *  installation, but no record said so). Whatever road brings a repair to a light body, this is asked once, when its place is taken, about the head it is sent.
 *  Observation: the head and this answer stand in the `placed` event and in the batch. Decision: what the change touches; not known = not light. */
export interface LightVerdict { readonly light: boolean; readonly why: string; /** nothing speaks against it but that it could not be read: it is asked again */ readonly unread?: true; /** GUARDED-REPAIR: guarded files the fleet may repair here */ readonly guarded?: readonly string[] }
export function lightVerdict(files: readonly string[] | null | undefined, own = false, tests?: string | null): LightVerdict {
  if (!files) return { light: false, why: 'what it changes could not be read', unread: true };
  const fleet = own ? fleetRepair(files, tests) : { kept: keptFromLight(files), guarded: [] };
  if (fleet.guarded.length) return { light: true, why: `${files.length} files, guarded: ${fleet.guarded.slice(0, 3).join(', ')}`, guarded: fleet.guarded };
  // Another's branch is not asked again for a file that only a branch of the fleet may repair (keptForScene).
  const kept = !files.length ? 'it changes nothing against main' : fleet.kept && !own && keptForScene(fleet.kept) ? `${fleet.kept} on a branch that is not the fleet's` : fleet.kept;
  return kept ? { light: false, why: kept } : { light: true, why: onlyScenes(files) ? `${files.length} files, scenes and tests only` : `${files.length} files, none of sign-in, money or a customer's PC` };
}
export const LIGHT_FILES = "the files this pull request changes. If it cannot be right without a change in a product file of sign-in, money or a customer's PC, commit nothing and name that file: another body does it";
export const GUARDED_FILES = 'the files this pull request changes now, and no other: HQ refuses this repair when it touches one file more, even a new test or scene (put a new case into a test file it already changes). If it cannot be right without another file, commit nothing and name that file';
/** Kept for the path of a scene, by a build that did not look at the other files, or for a file the fleet may repair since then: it is asked once more. */
const keptForScene = (why: string | undefined): boolean => {
  const path = /^security, money or a customer's PC: (?:[\w-]+:)?(\S+)$/u.exec(why ?? '')?.[1];
  return !!path && (TEST.test(path) || freeScreenFile(path));
};
/** The rules of landing. A repair that rewrites the rule which refused it has repaired nothing (12-25: ten bodies widened `proof_only.exempt_ids`,
 *  and one of them landed). A pull request that was about the rule before the repair keeps its file. */
export const LANDING_RULE = /^graphs\/policies\/(?:land-train|land-review-hold|judging|judge-standards)\.yaml$|^src\/land-graph\/train\/(?:proof-only|system-share)(?:\.test)?\.ts$|^src\/kit\/(?:fleet-conductor\/guarded-repair|receipt-identity\/guarded-mark)\.ts$/;
export const LANDING_RULE_PATHS = [
  'graphs/policies/land-train.yaml', 'graphs/policies/land-review-hold.yaml', 'graphs/policies/judging.yaml', 'graphs/policies/judge-standards.yaml',
  'src/land-graph/train/proof-only.ts', 'src/land-graph/train/proof-only.test.ts', 'src/land-graph/train/system-share.ts', 'src/land-graph/train/system-share.test.ts',
  'src/kit/fleet-conductor/guarded-repair.ts', 'src/kit/receipt-identity/guarded-mark.ts',
] as const;
type RuleGitResult = { status: number | null; stdout: string; stderr?: string; error?: unknown; signal?: string | null };
/** Why this repair may not go out: it changed a rule of landing that neither main nor the pull request before it had changed · null = none. */
export function ruleRewritten(git: (args: string[]) => RuleGitResult, main: string, from: string, head: string): string | null {
  const unread: string[] = [];
  const read = (...args: string[]): string => {
    const r = git(args);
    if (r.status !== 0) {
      const error = String((r.error as { code?: unknown } | undefined)?.code ?? r.error ?? '').match(/\b(?:ENOBUFS|ETIMEDOUT)\b/i)?.[0]?.toUpperCase();
      const cause = error === 'ENOBUFS' ? 'cut by size' : error === 'ETIMEDOUT' || r.signal ? 'cut by time' : String(r.stderr ?? r.error ?? `exit ${r.status}`).trim();
      unread.push(`${args[0]} ${cause}`);
    }
    return r.status === 0 ? r.stdout : '';
  };
  // The pathspec is the rule, not a relaxation of it. It keeps an unrelated main merge from overflowing spawnSync.
  const files = (a: string, b: string): string[] => read('diff', '--no-renames', '--name-only', '-z', a, b, '--', ...LANDING_RULE_PATHS).split('\0').filter(Boolean);
  const named = files(from, head).some(f => LANDING_RULE.test(f));
  const before = named ? files(read('merge-base', main, from).trim(), from) : [];
  const rule = named ? files(read('merge-base', main, head).trim(), head).find(f => LANDING_RULE.test(f) && !before.includes(f)) : undefined;
  if (unread.length) return `repair rule: diff could not be read (${unread[0]})`;
  return rule ? `${NOT_FOR_LIGHT}: a rule of landing that this pull request was not about: ${rule}` : null;
}
/** A cell whose done-when is a scene on main is done by the scene: its pull request says so, in the words the train reads. */
export const sceneCellSays = (id: string, done: string): string[] => /^(?:The scene \S+ (?:is on main|looks at)|Author the proof scene \S+)(?![\w-])/u.test(done) ? ['', `Changes: tests only — ${id}: ${done}`] : [];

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
/** `git diff --name-status --no-renames -z`: scenes and tests only, and none of them deleted. */
export function scenesOnlyDiff(nameStatus: string): boolean {
  const parts = nameStatus.split('\0').filter(Boolean), files = parts.filter((_, i) => i % 2 === 1);
  return parts.length % 2 === 0 && !parts.some((p, i) => i % 2 === 0 && p !== 'A' && p !== 'M') && onlyScenes(files);
}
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
export const lostTwice = (g: GoalRow): number => Number((g.previousRepairs ?? []).filter(p => p.status === 'failed' || p.status === 'carded').length >= 2);   // not-policy: DIRECTOR 12-24, «lost twice goes to the back»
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
export function repairLine(d: ConductorDeps, rows: readonly GoalRow[], l?: Ledger): GoalRow[] {
  const line = repairsByNeed(d, rows);
  // With the ledger the oldest stand in it too: what is read ahead and what may start is cut from this line, and one that nobody reads never starts.
  return l ? oldestInTurn(line, d.policy.mix.oldestRepairShare ?? 0, repairsAtWork(d, l), g => !lostTwice(g), g => g.at).line : line;
}
/** The repairs that have a body now, and how many of them got it for their age. */
export function repairsAtWork(d: ConductorDeps, l: Ledger): { readonly old: number; readonly all: number } {
  const rows = Object.values(l.goals).filter(g => g.status === 'placed' && repairPrOf(g.id, d.policy) !== null);
  return { old: rows.filter(g => g.oldestTurn).length, all: rows.length };
}
function repairsByNeed(d: ConductorDeps, rows: readonly GoalRow[]): GoalRow[] {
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
    'Two answers are right, and there is no third:',
    '1. Make the product change the cell asks for, with a test of that change.',
    '2. If the cell asks for scenes only, end with PROOF_ONLY_ANSWER: tests only — "<the sentence of the cell that asks for scenes only>". HQ must judge the answer against the cell and then writes «Changes: tests only — …» into the body of the pull request.',
    // 1 January: #66757 came back with a scene that proves that #66757 may land. About 700 scenes on main carry the number of a pull request they once repaired.
    'Write no scene about this refusal, about this pull request or about the rule that refused it, and no scene named after a pull request number. The contract of this repair names a new scene GOAL-LAND-REPAIR-<number>-PROOF: that one is not owed. The landing asks for the green check of the new head.',
  ].join('\n');
}
/** What refused this pull request, in the words its body gets: its cell, its own red check, or the one who asked · null = nobody said it. */
export const refusalOf = (d: Pick<ConductorDeps, 'ports'>, g: GoalRow, target?: GatewayRepair): string | null => {
  if (g.wait?.code === 'same-failure' && target) {
    try { return d.ports.repairHeadWhy?.(target.pr, target.head)?.trim() || null; } catch { return null; }
  }
  let board: string | null | undefined;
  try { board = d.ports.repairWhy?.(g); } catch { /* the board is not available here */ }
  const named = (g.conflictReopened && g.ownPrRefused?.trim()) || board?.trim() || g.ownPrRefused?.trim() || ASKED.exec(g.goal ?? '')?.[1]?.trim() || (g.title?.trim() && REPAIR_TITLE.test(g.title.trim()) ? g.title.trim() : null);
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

/** The fleet's own pull request, repaired on its own branch. */
export const ownRepair = (d: Pick<ConductorDeps, 'policy'>, target: Pick<GatewayRepair, 'branch' | 'idle' | 'proposal'>): boolean => !target.idle && !target.proposal && d.policy.foreignPr.ownBranch.test(target.branch);
/** Why this repair needs a heavier body · `later` = for a reason that can go away, found without reading the change · a target = a subagent may
 *  do it · undefined = could not be read now. */
function heavy(d: ConductorDeps, g: GoalRow, gate: Gate): string | { later: string } | GatewayRepair | undefined {
  const right = gate.rightOf(g);
  if (!right) return undefined;
  if (/^release\//i.test(gate.branch?.(g) ?? '')) return { later: 'release branch is held from repair' };
  if (right.right === 'refuse') return undefined;
  const target = gate.target(g);
  if (!target) return 'its branch is not one HQ may push';
  if (/^release\//i.test(target.branch)) return { later: 'release branch is held from repair' };
  if (d.policy.foreignPr.keepPrs.includes(target.pr) && !d.policy.foreignPr.ownBranch.test(target.branch)) return { later: 'it must end without help (foreign_pr.keep_prs)' };
  if (target.proposal) {
    try {
      const made = d.headAt ? d.headAt(target.head) : d.ports.headTimes?.([target.head]).get(target.head);
      let lane: string | null | undefined;
      try { lane = d.ports.hqLaneText?.(); } catch { return { later: 'HQ lane cannot be read' }; }
      if (lane != null && lane.split('\n').some(x => x.split('|')[0]!.trim() === String(target.pr))) return { later: 'PR already present on the landing lane' };
      if (lane == null) return { later: 'HQ lane cannot be read' };
      if (!(d.policy.foreignPr.idlePushH > 0) || typeof made !== 'number' || !Number.isFinite(made) || +d.now - made < d.policy.foreignPr.idlePushH * 3_600_000 || d.ports.branchWork?.(target.branch, target.head) !== null)
        return { later: 'the owner may still be working on the branch' };
      if (personKept(gate.named(g))) return { later: 'stays with a person' };
      const hold = d.ports.landHold?.(target.pr) ?? null;
      if (hold === 'landing hold') return { later: 'held: landing hold has no reason' };
    } catch { return { later: 'the owner may still be working on the branch' }; }
  }
  if (personKept(gate.named(g))) return { later: 'stays with a person' };
  const policy = loadReviewHoldPolicy(), held = heldMark(gate.named(g), policy) ?? holdKeepsRepair(d.ports.landHold?.(target.pr) ?? null);
  if (held) return { later: `held: ${held}` };
  if (!refusalOf(d, g, target)) return { later: 'no task, title, check or review says what was refused' };
  const facts = d.ports.repairFacts!(target);
  if (!facts) return undefined;
  // CONFLICT-REPAIRED-ON-SPOT: 47 of the 137 repairs that waited at 00:20 on 12-24 were conflicts, and only a host with a login took them.
  const verdict = lightVerdict(facts.files, ownRepair(d, target), facts.tests);
  return (verdict.light ? null : verdict.why) ?? (target.idle || target.proposal ? idleKept(facts.files) : null) ?? (facts.conflict ? { ...target, merge: true } : target);
}

// RED-REPAIR-STARTS-NOW: `subagent_share` draws who does new work. It also kept six of ten repairs from the light body, and the heavier one had two
// hosts (12-23: 121 red pull requests in 11 hours, 17 repairs started, none within 5 minutes). A repair is judged by what it changes, not drawn.
// A row that a build before 12-24 put on the heavier body does not say why, and most reasons were ones that go away: it is asked once more.
// LIGHT-AGAIN-AFTER-A-REST (12-28: 361 of 827 waiting repairs stood on the heavier body for one failed light turn, and only two servers take that
// body while eight stood empty). After placement.light_again_hours main and the light body have changed: it is asked once more, by the same rules.
const standsHeavy = (g: GoalRow): boolean => !!g.notLight && !keptForScene(g.notLight);
const rested = (d: ConductorDeps, g: GoalRow): boolean => !standsHeavy(g) && g.attempts <= (g.revived?.attempts ?? 0) + d.policy.placement.retryMax
  && +d.now - Date.parse(g.progressAt ?? g.at) >= d.policy.placement.lightAgainHours * 3_600_000;
const mayBeLight = (d: ConductorDeps, g: GoalRow): boolean =>
  (g.attempts <= (g.revived?.attempts ?? 0) || rested(d, g)) && !g.isolationTags?.includes('risk:security4') && !contractIsGuarded(g.contract) && (!g.isolationLevel || g.isolationLevel === 'L2b' || (g.isolationLevel === 'L3' && !standsHeavy(g) && ((!g.childNext && !g.promotion) || rested(d, g)))) && !g.askRunId && !g.triage && !g.missionAgent;
/** Pull requests read in one tick for each body there is room for: most of them turn out to need a heavier body. */
const READS_PER_SEAT = 2;

/** The first repair line reads light candidates before the rest of the queue. */
export function repairHeadsAhead(d: ConductorDeps, l: Ledger, listed: NonNullable<ConductorDeps['listedPr']>): string[] {
  const rows = Object.values(l.goals).filter(g => g.status === 'verified' && repairPrOf(g.id, d.policy) !== null);
  const first = d.ports.repairFacts && d.ports.seedRepair ? rows.filter(g => mayBeLight(d, g)) : [];
  const ids = new Set(first.map(g => g.id));
  return [...first, ...rows.filter(g => !ids.has(g.id))].flatMap(g => {
    const pr = repairPrOf(g.id, d.policy), head = pr === null ? undefined : listed(pr)?.head;
    return head ? [head] : [];
  });
}

const askedInTurn = new Map<string, Map<string, GatewayRepair>>();   // by conductor folder: what the last turn had to ask itself
/** PLACE-REPAIRS-ASKED-BEFORE (12-23 11:55Z: what the pull requests of the repairs change took 95 of the 301 s in which nobody else could write the ledger).
 *  The repairs next in line are read before the turn, each at the head the list names. One that could not be read is not waited for again in this pass.
 *  A repair that the last turn asked about itself is read first: the turn looks past those that a rule holds, which this line does not know. */
export function repairFactsAhead(d: ConductorDeps, l: Ledger, listed: NonNullable<ConductorDeps['listedPr']>): ConductorDeps['ports']['repairFacts'] {
  const ask = d.ports.repairFacts;
  if (!ask || !d.ports.seedRepair) return ask;
  const seen = new Map<string, ReturnType<typeof ask>>(), prs = new Set<number>(), key = (t: GatewayRepair): string => `${t.branch} ${t.head}`;
  try { const heads = new Set(Object.values(l.goals).filter(g => g.status === 'verified').map(g => repairPrOf(g.id, d.policy)).filter((pr): pr is number => pr !== null).map(pr => listed(pr)?.head).filter((h): h is string => !!h)); (ask as Partial<FactReader>).prune?.(heads); } catch { /* retain on an unreadable list */ }
  const line = repairLine({ ...d, listedPr: listed }, Object.values(l.goals).filter(g => g.status === 'verified' && repairPrOf(g.id, d.policy) !== null && mayBeLight(d, g)), l);
  const room = READS_PER_SEAT * Math.min(d.policy.yield.subagentCodeMax, [...d.ports.hosts(d.policy.placement.purpose)].length);
  const last = askedInTurn.get(d.dir), late = new Map<string, GatewayRepair>();
  askedInTurn.set(d.dir, late);
  for (const [id, t] of last ?? []) {
    let now: ReturnType<typeof listed> = null;
    try { now = listed(t.pr); } catch { return ask; }
    if (now?.state !== 'OPEN' || now.head !== t.head || now.branch !== t.branch) continue;
    try { seen.set(id, ask(t)); } catch { seen.set(id, null); }
  }
  const early = seen.size;
  for (const g of line) {
    if (seen.size - early >= room) break;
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
    if (seen.has(key(target))) continue;
    try { seen.set(key(target), ask(target)); } catch { seen.set(key(target), null); }
  }
  return t => {
    const id = key(t);
    if (seen.has(id)) return seen.get(id)!;
    late.set(id, t);
    const said = ask(t);
    seen.set(id, said);
    return said;
  };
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
    const gone = Object.values(l.goals).filter(g => g.status === 'verified' && +d.now - Date.parse(g.at) > old).flatMap(g => repairSubject(g.id, d.policy)?.pr ?? [])
      .concat(Object.values(l.goals).filter(waitsForPr).map(g => g.openedPr!.pr)).filter(pr => !listed(pr));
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

/** HEAVY-REPAIR-READS-ONCE (12-31: the line of the child harness read the same four to seven guarded pull requests in each of 54 rounds. That was all it
 *  may read, so the repairs behind them were never looked at). What a change touches stays the same for one head: it is read again at a new head or after a rest. */
function readAlready(d: ConductorDeps, g: GoalRow, pr: number, gate: Gate): boolean {
  if (!g.notLight || !g.heavyRead || !(+d.now - Date.parse(g.heavyRead.at) < d.policy.placement.lightAgainHours * 3_600_000)) return false;
  try { return (d.listedPr?.(pr)?.head ?? gate.target(g)?.head) === g.heavyRead.head; } catch { return false; }
}

/** The repairs of this tick that a subagent may do, at most `room` and one for each pull request, from at most twice as many read. A reason
 *  that will not go away keeps the goal on the heavier body, so the next tick reads other pull requests. */
export function lightRepairs(d: ConductorDeps, l: Ledger, queue: readonly GoalRow[], gate: Gate, room: number, note: (row: Record<string, unknown>) => void, child = false): Map<string, GatewayRepair> {
  const fit = new Map<string, GatewayRepair>();
  const taken = new Set(Object.values(l.goals).filter(g => g.status === 'placed' || g.status === 'ship').flatMap(g => [repairPrOf(g.id, d.policy), g.pr]));
  let reads = d.ports.repairFacts && d.ports.seedRepair ? READS_PER_SEAT * room : 0;
  for (const g of repairLine(d, queue.filter(x => repairPrOf(x.id, d.policy) !== null), l)) {
    const pr = repairPrOf(g.id, d.policy)!;
    if (taken.has(pr)) continue;
    taken.add(pr);
    if (reads <= 0 || fit.size >= room || (child ? (mayBeLight(d, g) || !!g.askRunId || !!g.triage || !!g.missionAgent || !!g.isolationTags?.includes('risk:security4') || contractIsGuarded(g.contract)) : !mayBeLight(d, g))) continue;
    if (child && readAlready(d, g, pr, gate)) continue;
    const why = heavy(d, g, gate);
    if (typeof why === 'object' && 'later' in why) {   // known from the list and the board, with nothing read; asked again in the next round
      if (g.notLight !== why.later) { g.notLight = why.later; note({ kind: 'repair-stays-heavy', cell: g.id, pr, why: why.later }); }
      if (!child) delete g.isolationLevel;
      continue;
    }
    reads--;
    if (typeof why === 'object') { fit.set(g.id, why); if (!child) { delete g.notLight; delete g.isolationLevel; delete g.childNext; delete g.promotion; } }
    else if (why) { const head = gate.target(g)?.head; g.isolationLevel = 'L3'; g.notLight = why; if (head) g.heavyRead = { head, at: d.now.toISOString() }; note({ kind: 'repair-stays-heavy', cell: g.id, pr, why }); }
    else note({ kind: 'repair-unread', cell: g.id, pr });
  }
  return fit;
}

/** What a body wrote about the commit it left for HQ: the head it started from and the head it made. */
export function repairPin(summary: string, gateway: boolean): { from: string; tip: string } | null {
  const m = (gateway && / base=([a-f0-9]{40}) tip=([a-f0-9]{40})$/.exec(summary)) || / head=(?<tip>[a-f0-9]{40}) original=(?<from>[a-f0-9]{40})/.exec(summary);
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
/** The landing hold on a pull request, from the file the landing reads. A file that cannot be read counts as a hold.
 *  `view` = its title, text and branch where they are at hand: they may name a held one it continues before the record does. */
export function landHoldOf(stateRoot: string, pr: number, view?: { readonly title?: string; readonly body?: string; readonly branch?: string }): string | null {
  try {
    const held = readHolds(stateRoot);
    if (holdsUnreadable(held)) return 'the landing holds cannot be read';
    if (held[String(pr)]) return `${LANDING_HOLD}: ${held[String(pr)]!.reason}`;
    const inherited = inheritedHold(stateRoot, { number: pr, title: view?.title, body: view?.body, headRef: view?.branch }, held, h => !!holdVerdict(h).block);
    return inherited && `${LANDING_HOLD}: ${inherited}`;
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
/** The names' commits as the ship remote has them now, brought here and under these refs. */
const bringNow = (policy: FleetConductorPolicy, cwd: string, ...specs: string[]) =>
  bring(cwd, policy.ship.remote, specs, policy.ship.timeoutSec * 1000, { ...process.env, GIT_SSH_COMMAND: policy.ship.gitSsh });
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
export function liveRepairFacts(t: GatewayRepair, policy: FleetConductorPolicy, cwd: string, heads?: ReadonlyMap<string, string>): { files: string[]; conflict: boolean; tests?: string | null } | null {
  const git = gitIn(policy, cwd), { remote, base } = policy.ship;
  if (heads) {
    if (heads.get(t.branch) !== t.head) return null;
    if (!git('cat-file', '-e', `${t.head}^{commit}`).ok && !git('fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', remote, `+refs/heads/${t.branch}:${HEAD}`).ok) return null;
  } else {
    const got = bringNow(policy, cwd, `+refs/heads/${t.branch}:${HEAD}`, `+refs/heads/${base}:${MAIN}`);
    if (!got?.has(`refs/heads/${base}`) || got.get(`refs/heads/${t.branch}`) !== t.head) return null;
  }
  const diff = git('diff', '--no-renames', '--name-only', '-z', `${MAIN}...${t.head}`), merged = git('merge-tree', '--write-tree', MAIN, t.head);
  if (!diff.ok || (merged.code !== 0 && merged.code !== 1)) return null;
  const files = diff.out.split('\0').filter(Boolean);
  const read = (path: string): string | null => { const r = git('show', `${t.head}:${path}`); return r.ok ? r.out : null; };
  return { files, conflict: merged.code === 1, ...(guardedByTestName(files) ? { tests: testOfGuard(files, read) } : {}) };
}

/** The same answer for many pull requests of one tick. Each asked GitHub by itself, and on 12-23 seven of them took 122 of the 300 seconds in
 *  which a round may place goals. Main and the list of branches are read once and serve for a minute; a head HQ already has is not fetched. */
type FactRow = { main: string; head: string; files: string[]; conflict: boolean; tests?: string | null };
type FactReader = ((t: GatewayRepair) => ReturnType<typeof liveRepairFacts>) & {
  prune: (heads: ReadonlySet<string>) => void;
  stats: () => { asked: number; kept: number; carried: number };
};

export function repairFactsReader(policy: FleetConductorPolicy, cwd: string, dir?: string): FactReader {
  const path = dir && join(dir, 'repair-facts.json'), max = Math.min(2000, policy.repair.factsKeptMax);
  let rows: FactRow[] = [];
  try {
    const data: unknown = JSON.parse(readFileSync(path!, 'utf8'));
    if (!Array.isArray(data) || data.length > max || !data.every(r => r && /^[a-f0-9]{40}$/.test(r.main) && /^[a-f0-9]{40}$/.test(r.head) && Array.isArray(r.files) && r.files.every((f: unknown) => typeof f === 'string' && f.length > 0) && typeof r.conflict === 'boolean' && (r.tests === undefined || r.tests === null || typeof r.tests === 'string'))) throw Error('bad facts');
    rows = data;
  } catch { rows = []; }
  const save = () => {
    if (!path || !dir) return;
    try { mkdirSync(dir, { recursive: true }); const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`; writeFileSync(tmp, JSON.stringify(rows)); renameSync(tmp, path); } catch { /* an unreadable cache is not a fact */ }
  };
  let read: { at: number; heads: Map<string, string>; main: string } | null = null;
  const changes = new Map<string, { files: Set<string>; dirs: string[]; merges: boolean } | null>();
  let comparedMain: string | null = null;
  const counts = { asked: 0, kept: 0, carried: 0 };
  const now = (): typeof read => {
    const git = gitIn(policy, cwd), { remote, base } = policy.ship;
    if (!bringNow(policy, cwd, `+refs/heads/${base}:${MAIN}`)?.size) return null;
    const main = git('rev-parse', MAIN);
    const list = spawnSync('git', ['ls-remote', '--heads', remote], { cwd, encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000, maxBuffer: policy.placement.spawnMaxBufferBytes });
    if (!main.ok || !/^[a-f0-9]{40}$/.test(main.out) || list.status !== 0) return null;
    changes.clear(); comparedMain = null;
    return { at: Date.now(), main: main.out, heads: new Map(list.stdout.trim().split('\n').map(l => l.split('\trefs/heads/')).map(([sha, name]) => [name ?? '', sha ?? ''] as const)) };
  };
  const moved = (old: string, main: string) => {
    if (changes.has(old)) return changes.get(old)!;
    // A stale row from an older round is reread instead of starting another diff.
    if (comparedMain && comparedMain !== old) return null;
    comparedMain = old;
    const git = gitIn(policy, cwd);
    let result: { files: Set<string>; dirs: string[]; merges: boolean } | null = null;
    if (git('merge-base', '--is-ancestor', old, main).ok) {
      const diff = git('diff', '--name-status', '-z', '-M', old, main);
      const history = git('rev-list', '--merges', `${old}..${main}`);
      if (diff.ok && history.ok) {
        const parts = diff.out.split('\0').filter(Boolean), files = new Set<string>(), dirs: string[] = [];
        let valid = true;
        for (let i = 0; i < parts.length;) {
          const status = parts[i++]!, first = parts[i++];
          if (!first || !/^[ACDMRTUXB]/.test(status)) { valid = false; break; }
          files.add(first);
          if (status[0] === 'D') { const slash = first.lastIndexOf('/'); if (slash >= 0) dirs.push(first.slice(0, slash + 1)); }
          if (/^[RC]/.test(status)) {
            const second = parts[i++]; if (!second) { valid = false; break; }
            files.add(second);
            if (status[0] === 'R') for (const f of [first, second]) { const slash = f.lastIndexOf('/'); if (slash >= 0) dirs.push(f.slice(0, slash + 1)); }
          }
        }
        if (valid) result = { files, dirs, merges: !!history.out };
      }
    }
    changes.set(old, result); return result;
  };
  const reader = ((t: GatewayRepair) => {
    const fresh = !!read && Date.now() - read.at <= 60_000;
    if (!fresh) read = now();
    if (fresh && read!.heads.get(t.branch) !== t.head) read = now();
    if (!read || read.heads.get(t.branch) !== t.head) return null;
    const git = gitIn(policy, cwd);
    // A cached answer must not skip fetching an object needed by the later seed step.
    if (!git('cat-file', '-e', `${t.head}^{commit}`).ok && !git('fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', policy.ship.remote, `+refs/heads/${t.branch}:${HEAD}`).ok) return null;
    const row = rows.find(r => r.head === t.head);
    // A row of a build that did not read the tests is asked once more.
    if (row && (row.tests !== undefined || !guardedByTestName(row.files))) {
      const answer = { files: row.files, conflict: row.conflict, ...(row.tests !== undefined ? { tests: row.tests } : {}) };
      if (row.main === read.main) { counts.kept++; return answer; }
      const delta = moved(row.main, read.main);
      const beforeBase = delta?.merges ? git('merge-base', '--all', row.main, t.head) : null;
      const afterBase = delta?.merges ? git('merge-base', '--all', read.main, t.head) : null;
      const sameBase = !delta?.merges || (beforeBase?.ok && afterBase?.ok && beforeBase.out.split('\n').sort().join('\n') === afterBase.out.split('\n').sort().join('\n'));
      if (delta && sameBase && !row.files.some(f => [...delta.files].some(changed => f === changed || f.startsWith(changed + '/') || changed.startsWith(f + '/')) || delta.dirs.some(dir => f.startsWith(dir) || dir.startsWith(f + '/')))) {
        row.main = read.main; counts.carried++; save(); return answer;
      }
    }
    counts.asked++;
    const facts = liveRepairFacts(t, policy, cwd, read.heads);
    rows = rows.filter(r => r.head !== t.head);
    if (facts) rows.push({ main: read.main, head: t.head, ...facts });
    rows = rows.slice(-max); save(); return facts;
  }) as FactReader;
  reader.prune = heads => { const kept = rows.filter(r => heads.has(r.head)); if (kept.length !== rows.length) { rows = kept; save(); } };
  reader.stats = () => ({ ...counts });
  return reader;
}

const FETCH_WAIT_SEC = 5, FETCH_SEC = 8;   // not-policy: measured 12-29, a fetch of main took 0.05 to 0.8 s on five servers; an ssh command here may take ship.timeout_sec
/** Bash for a server: prints a branch that holds the commit of main, or nothing. A server that has not got it yet fetches main itself, once and with a time limit, under the lock that every
 *  fetch into this repository takes (acquireBaseFetchLock). 12-29: six of eight servers refused a start of six minutes ago. HQ sends no source, and GitHub's API is not asked. */
export const startOnHost = (commit: string, policy: Pick<FleetConductorPolicy, 'placement' | 'ship'>): string => [
  `cd ${remoteHomePath(policy.placement.remoteRepo)} || exit 1`,
  `holds() { git for-each-ref --count=1 --contains ${commit} refs/heads refs/remotes 2>/dev/null | grep .; }`,
  'if ! holds >/dev/null; then',
  '  l=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)/elanous-fetch-coalesce; mkdir -p "$l"; l=$l/repository-fetch.lock; n=0',
  `  while [ "$n" -lt ${FETCH_WAIT_SEC} ] && ! holds >/dev/null; do`,
  '    if [ ! -e "$l.recovery" ] && mkdir "$l" 2>/dev/null; then',
  '      free() { rm -f "$l/owner.json"; rmdir "$l" 2>/dev/null; }; trap free EXIT',
  '      printf \'{"pid":%s,"token":"%s"}\' "$$" "$$" > "$l/owner.json"',
  `      perl -e 'alarm shift; exec @ARGV' ${FETCH_SEC} git fetch -q --no-tags --no-write-fetch-head ${policy.ship.remote} +refs/heads/${policy.ship.base}:refs/remotes/${policy.ship.remote}/${policy.ship.base} >&2`,
  '      free; trap - EXIT; break',
  '    fi',
  '    n=$((n + 1)); sleep 1',
  '  done',
  'fi',
  '{ holds || true; }',
].join('\n');

/** Puts the head on the host under the name its body starts from. Call after `liveRepairFacts`, which fetched it. HQ sends only the commits of
 *  the pull request: a host without the commit it left main at fetches main itself, and is refused when it still has not got it; so is a big one. */
export function liveSeedRepair(host: string, t: GatewayRepair, policy: FleetConductorPolicy, cwd: string, url = `${host}:${policy.placement.remoteRepo.replace(/^~\//, '')}`):
  { ok: true; base: string; start?: string; conflicts?: string[] } | { ok: false; detail: string; everywhere?: boolean; later?: boolean } {
  if (!/^[A-Za-z0-9._-]+$/.test(host) || !/^[a-f0-9]{40}$/.test(t.head)) return { ok: false, detail: 'unsafe host or head' };
  const git = gitIn(policy, cwd), base = git('merge-base', MAIN, t.head);
  if (!base.ok) return { ok: false, detail: `repair base: ${base.why}` };
  // A commit of main itself is there already: it gets its name in the same command and nothing is sent (12-29: a push of nothing took 5 s to a spot and 17 to 50 s to a server with many branches, for each member of a pattern).
  const there = !t.merge && base.out === t.head;
  const has = spawnSync('sh', ['-c', `${policy.ship.gitSsh} "$0" "$1"`, host, inBash(`${startOnHost(base.out, policy)}${there ? ` && git update-ref refs/heads/capsule-base/${t.head} ${t.head}` : ''}${t.merge ? ` && git rev-parse --verify refs/remotes/${policy.ship.remote}/${policy.ship.base}` : ''}`)],
    { encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000 });
  if (has.status !== 0 || !has.stdout.trim()) return { ok: false, detail: `the host does not have ${base.out.slice(0, 12)}, where the pull request left main, and could not fetch it` };
  if (there) return { ok: true, base: base.out };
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
