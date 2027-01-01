// FOLD-MAIL-CELLS. S: the mail door made one cell of every letter. C: 217 cells said the same thing about 17 cells («your scene is missing», once a head), and
// a contract cell can end only by a judge, who has nothing to judge here. Q: how do they end without being called green and without losing the work?
// A: each goes into the cell its letter is about, that cell says so first, and the letter's cell is done with the reason. Observe = one line for each cell ·
// decide = the rules below · recover = the undo line in the evidence.
import { completeFoldedMails, listChecklist, writeCellAnswers, type CellAnswer } from './checklist.js';
import { CliUserError } from '../cli/cli-user-error.js';
import { isOpFaceSeat } from '../seat/director-seat.js';
import { evidencePrRefs } from './green-triage.js';
import { isWait } from '../kit/failure-inbox/detail.js';
import { parseGoalContract } from '../kit/goal-contract/index.js';
import { sensitiveWords } from '../kit/goal-contract/sensitive-words.js';
import { mainSays, type MainNight } from '../kit/gate-desk/main-says.js';
import { sensitiveContract } from '../kit/cell-proof/sensitive.js';
import { versionOrder } from './placement.js';

export interface MailFold { readonly cell: string; readonly into?: string; readonly past?: boolean; readonly why: string; readonly run?: SceneRun; /** `into` asks for the same thing in a better way and takes its place */ readonly replaced?: boolean; /** the version `into` stands on, when it is a later one */ readonly on?: string }
export interface FoldAnswer { readonly cell: string; readonly folded: boolean; readonly why: string }

/** One run of a scene on a server: at which commit of main, where, and that it passed. */
export interface SceneRun { readonly scene: string; readonly main: string; readonly host: string; readonly passed: boolean }
/** What the main branch says: is this commit on it, and does the scene stand there today with the same text as at that commit? */
export type SceneOnMain = (scene: string, commit: string) => 'same' | 'changed' | 'not on main';
/** 12-31: 614 cells asked only that the scene of another cell be written, and the scene stood on main. That cell is judged by it; the order for it has
 *  nothing left to judge. Whether the scene measures the right thing is asked at that other cell. */
const ORDER_CELL = /^SCENE-AUTHOR-[0-9A-F]+$/u, ORDER = /^Author (\S+) for (\S+)$/u;

/** 12-31: 178 open cells asked for a repair of the head of a pull request that had landed or was closed. Such a head is repaired by nobody. The cell ends as past,
 *  and only when GitHub says so now. A review finding, a fault seen in the running app and a remaining piece may still be on main after a landing: they stay open. */
const HEAD_REPAIR = /^LAND-REPAIR-(\d+)(?:-(CLASH|SCENE-RED|SCENE-OWN|SCENE-TYPES|SCENE-APP|SCENE-READ)(?:-\d{4})?)?$/u, HEAD_ONLY = ['CLASH', 'SCENE-RED', 'SCENE-OWN'];
export type PrNow = 'OPEN' | 'CLOSED' | 'MERGED';

/** 12-31: a landed pull request with a failed review gets its repair cell, also when the finding was wrong or somebody has repaired it since. Such a cell ends as
 *  past only with one passed run of a scene that looks at the point, on a server, whose text is the one on main today. A sensitive one never ends here. */
const LANDED_FINDING = /^POST-LAND-CORE-\d+$/u;

/** 12-31: 106 cells said that a repair had found its cause in another file; 28 of them named a test or a scene that main ran green. Nothing on main is at fault there.
 *  Such a cell ends as past when the last nightly run of main began after the cell was made and ran that file green. */
const CAUSE_CELL = /^CAUSE-ELSEWHERE-[0-9A-F]+(?:-\d+)?$/u, CAUSE_FILE = / found in (\S+)$/u;

/** 12-31: three writers no longer make cells: a file that many edit is a line of the overlap report, a repeated refusal is a line of the judge's round, and what a
 *  review only advises stays in that review. What they left on the board asks for no repair of a fault that somebody saw; it ends as past, unless its text speaks
 *  of money, secrets, permissions, deletion or customers. A doubted green (REMEASURE-…) is a question that wants an answer: it is not in this list. */
const ENDED_WRITER = /^(?:HOT-FILE-SPLIT-|JUDGE-UP-|CLEAR-FU-\d+$)/u;

/** A cell made of one letter: `TC-MAIL-481837`, and the pieces that were cut from one (`…-REST-C1`). Nothing else can be folded. */
const LETTER_CELL = /^[A-Z][A-Z0-9]*-MAIL-\d+(?:-REST-[A-Z0-9-]+)?$/u;
/** 12-29: 499 cells were made of failure records that say only that something waits («busy-files», «in-queue»). There is nothing to repair and nothing to judge.
 *  Such a cell ends as past here, and only while every record it was made of is such a line today. */
const RECORD_CELL = 'FAIL-STRUCT-';
export interface FailureLine { readonly id: string; readonly cell?: string; readonly line: string }
export const FOLD_MARK = 'letters folded in:';
/** 12-31: a cell was written anew because the old one asked for the wrong thing. The old one could end only by a judge, who had nothing to judge, and the fleet would
 *  have built it again. It ends in the new one while that is open, when nobody works on it and nothing was landed for it. A sensitive cell ends only in one that is
 *  marked sensitive, so its promise is still judged as strictly; what cannot be told counts as sensitive here and as unmarked there. */
export const REPLACED_MARK = 'takes the place of:';

const laterThan = (on: string, version: string): boolean => /^\d+\.\d+\.\d+$/u.test(on) && versionOrder(on, version) > 0;

export function readFolds(text: string): MailFold[] {
  const seen = new Set<string>();
  return text.split('\n').filter(line => line.trim()).map((line, i) => {
    const row = JSON.parse(line) as Partial<MailFold>;
    if (row.cell && seen.has(row.cell)) throw new Error(`line ${i + 1} is no fold: ${row.cell} is named twice`);
    if (row.cell) seen.add(row.cell);
    if (!row.cell || !row.why?.trim() || Boolean(row.into) === Boolean(row.past)) throw new Error(`line ${i + 1} is no fold: a cell, a why, and either into or past are needed`);
    if ((row.replaced || row.on) && !(row.replaced && row.into)) throw new Error(`line ${i + 1} is no fold: only a replaced cell with an into names a version`);
    return row as MailFold;
  });
}

export function foldMailCells(version: string, folds: readonly MailFold[], o: { readonly by: string; readonly limit: number; readonly dryRun: boolean; readonly now: () => Date; readonly records?: () => readonly FailureLine[]; readonly onMain?: SceneOnMain; readonly mainNight?: () => MainNight | null; readonly here?: string; /** what GitHub says of a pull request now · null = it did not answer */ readonly prNow?: (pr: number) => PrNow | null; /** the open pull requests that name a cell · null = GitHub did not say */ readonly openPrs?: (cell: string) => readonly number[] | null; /** where a body works on a cell · '' = nowhere · null = not read */ readonly atWork?: (cell: string) => string | null }): FoldAnswer[] {
  if (!o.dryRun && !isOpFaceSeat(o.by.trim())) throw new CliUserError(`Only OP folds mail cells, not «${o.by}»`); // before the receiving cell is written
  const board = listChecklist(version), history = board.history, cells = new Map(board.items.map(i => [i.id, i])), leaving = new Set(folds.map(f => f.cell)), said: FoldAnswer[] = [];
  const later = new Map([...new Set(folds.flatMap(f => f.on && laterThan(f.on, version) ? [f.on] : []))].map(v => [v, new Map(listChecklist(v).items.map(i => [i.id, i]))]));
  const goalOf = (f: MailFold) => (f.on && later.get(f.on) || cells).get(f.into ?? '');
  const open = (id: string): boolean => { const s = cells.get(id)?.status; return s === 'yellow' || s === 'red'; };
  const records = folds.some(f => f.cell.startsWith(RECORD_CELL)) ? o.records?.() ?? [] : [];
  const notAWait = (f: MailFold): string | null => {
    const mine = records.filter(r => RECORD_CELL + r.id === f.cell || r.cell === f.cell), real = mine.find(r => !isWait(r));
    return !f.past ? 'a cell made of a wait ends only as past' : !mine.length ? 'its failure record is not in the inbox' : real ? `its record names a failure: ${real.line.slice(0, 120)}` : null;
  };
  const notServed = (f: MailFold): string | null => {
    const [, scene, goal] = ORDER.exec(cells.get(f.cell)?.title ?? '') ?? [];
    if (!scene || !goal || f.into !== goal) return `it ends only into the cell its title names: ${goal ?? 'its title names none'}`;
    const c = parseGoalContract(cells.get(goal)?.contract);
    if ('error' in c || ![...c.value.core, ...c.value.edges, ...(c.value.universe ?? [])].some(row => row.proof.ref === scene)) return `${goal} is not judged by ${scene}`;
    return passedOnMain(scene, f.run);
  };
  const passedOnMain = (scene: string | undefined, run: SceneRun | undefined): string | null => {
    if (!scene || !run || run.scene !== scene || run.passed !== true || !/^[0-9a-f]{40}$/u.test(run.main) || !run.host?.trim() || run.host === o.here) return `no passed run of ${scene ?? 'a scene'} on a server`;
    const seen = o.onMain?.(scene, run.main) ?? 'not on main';
    return seen === 'same' ? null : seen === 'changed' ? `${scene} changed on main after that run` : `${scene} or the commit of its run is not on main`;
  };
  const stillTrue = (f: MailFold): string | null => {
    const c = parseGoalContract(cells.get(f.cell)?.contract);
    if (!f.past) return 'a finding that no longer holds ends only as past';
    if ('error' in c || c.value.core.some(row => row.security4 !== 'none')) return 'its finding is sensitive or unread: a person ends it';
    return passedOnMain(f.run?.scene, f.run);
  };
  const notAtFault = (f: MailFold): string | null => {
    const c = parseGoalContract(cells.get(f.cell)?.contract), file = CAUSE_FILE.exec(cells.get(f.cell)?.title.split('\n')[0] ?? '')?.[1], night = o.mainNight?.() ?? null;
    if (!f.past) return 'a cause that main does not have ends only as past';
    if ('error' in c || c.value.core.some(row => row.security4 !== 'none')) return 'its cause is sensitive or unread: a person ends it';
    if (!file) return 'its title names no file';
    const made = history.find(h => h.id === f.cell)?.at;
    if (!night?.at || !made || night.at <= made) return 'main has not had a nightly run since it was made';
    const says = mainSays(night, file);
    return says === 'green' ? null : says === 'unknown' ? `the nightly run of main says nothing about ${file}` : `it is red on main: ${says.red.slice(0, 160)}`; // not-policy: length of a reason
  };
  const writerEnded = (f: MailFold): string | null => {
    const cell = cells.get(f.cell), c = parseGoalContract(cell?.contract), rows = 'error' in c ? [] : [...c.value.core.map(r => r.claim), ...c.value.edges.map(r => `${r.case} ${r.expect}`)];
    if (!f.past) return 'a cell of a writer that ended ends only as past';
    if (!('error' in c) && c.value.core.some(row => !['none', 'unknown'].includes(row.security4)) || sensitiveWords([cell?.title, cell?.body, cell?.doneCriterion, ...rows].filter(Boolean).join('\n'))) return 'its text speaks of money, secrets, permissions, deletion or customers: a person ends it';
    return null;
  };
  const sensitive = (id: string): boolean => {
    const cell = cells.get(id), c = parseGoalContract(cell?.contract);
    return 'error' in c || sensitiveContract(c.value) || sensitiveWords([cell?.title, cell?.body, cell?.doneCriterion].filter(Boolean).join('\n'));
  };
  const notReplaced = (f: MailFold): string | null => {
    const cell = cells.get(f.cell), goal = goalOf(f);
    if (!cell || !open(f.cell)) return null; // said below
    if (f.on && f.on !== version && !laterThan(f.on, version)) return `${f.on} is no later version`;
    const holder = cell.owner ?? cell.claimedBy, at = o.atWork?.(f.cell) ?? null, prs = o.openPrs?.(f.cell) ?? null;
    if (holder) return `${holder} holds it`;
    if (at !== '') return at === null ? 'it could not be read whether a body works on it' : `a body works on it: ${at}`;
    if (!prs) return 'GitHub did not say whether a pull request for it is open';
    if (prs.length) return `#${prs[0]} for it is open`;
    const made = evidencePrRefs(cell.evidence ?? '').find(n => o.prNow?.(n) !== 'CLOSED');
    if (made) return `#${made} was made for it and is not known as closed`;
    const waits = board.items.find(i => open(i.id) && i.predecessors?.includes(f.cell));
    if (waits) return `${waits.id} waits for it: let it wait for ${f.into} first`;
    if (!goal || !sensitive(f.cell)) return null;
    const c = parseGoalContract(goal.contract);
    return !('error' in c) && c.value.core.some(row => !['none', 'unknown'].includes(row.security4)) ? null : `it is sensitive and ${f.into} is not marked so`;
  };
  const headOver = (f: MailFold): string | null => {
    const [, n, piece] = HEAD_REPAIR.exec(f.cell)!, title = cells.get(f.cell)?.title.split('\n')[0] ?? '';
    if (!f.past) return 'a repair of a finished pull request ends only as past';
    const now = o.prNow?.(Number(n)) ?? null;
    if (now === 'CLOSED') return null;
    if (now !== 'MERGED') return now ? `#${n} is open` : `GitHub did not say how #${n} stands`;
    return piece ? HEAD_ONLY.includes(piece) ? null : `#${n} landed: what was seen in it may be on main` : /review/iu.test(title) ? `#${n} landed with this review finding: it may be on main` : null;
  };
  const no = (f: MailFold): string | null => {
    const cell = cells.get(f.cell), goal = goalOf(f), other = f.replaced ? notReplaced(f) : ORDER_CELL.test(f.cell) ? notServed(f) : f.cell.startsWith(RECORD_CELL) ? notAWait(f) : HEAD_REPAIR.test(f.cell) ? open(f.cell) ? headOver(f) : null : LANDED_FINDING.test(f.cell) ? stillTrue(f) : CAUSE_CELL.test(f.cell) ? notAtFault(f) : ENDED_WRITER.test(f.cell) ? writerEnded(f) : LETTER_CELL.test(f.cell) ? null : 'not a cell made of one letter';
    if (other) return other;
    if (!cell || !open(f.cell)) return `it is ${cell?.status ?? 'not on this board'}`;
    const own = HEAD_REPAIR.exec(f.cell)?.[1], pr = f.replaced ? undefined : evidencePrRefs(cell.evidence ?? '').find(n => String(n) !== own);
    if (pr) return `#${pr} was made for it: that work is judged`;
    if (f.into && !goal) return `${f.into} is not on this board`;
    if (f.into && leaving.has(f.into)) return `${f.into} is being folded itself: name the cell it ends in`;
    if (goal && goal.status !== 'yellow' && goal.status !== 'red') return `${f.into} is ${goal.status}: nothing is folded into it`;
    return null;
  };
  const take = folds.filter(f => { const why = no(f); if (why) said.push({ cell: f.cell, folded: false, why }); return !why; }).slice(0, o.limit);
  // the receiving cell says which letters it holds before any of them ends
  const into = new Map<string, MailFold[]>(), place = (f: Pick<MailFold, 'into' | 'on'>): string => `${f.on ?? version} ${f.into ?? ''}`;
  for (const f of take) if (f.into) into.set(place(f), [...into.get(place(f)) ?? [], f]);
  const letters = new Map<string, CellAnswer[]>();
  for (const all of into.values()) {
    const item = goalOf(all[0]!)!, had = item.evidence ?? '', on = all[0]!.on ?? version, missing = all.filter(f => !had.split(/\s+/u).includes(f.cell)); // a run that stopped half way is run again
    const line = (mark: string, of: MailFold[]): string[] => of.length ? [`${mark} ${of.map(f => f.cell).join(' ')}`] : [];
    if (missing.length) letters.set(on, [...letters.get(on) ?? [], { item, evidence: [had, ...line(FOLD_MARK, missing.filter(f => !f.replaced)), ...line(REPLACED_MARK, missing.filter(f => f.replaced))].filter(Boolean).join('\n') }]);
  }
  const unsaid = new Map<string, { readonly why: string }>();
  if (!o.dryRun) for (const [on, rows] of letters) for (const [id, no] of writeCellAnswers(on, rows, o.by, false)) unsaid.set(place({ on, into: id }), no);
  const ends = take.map(f => ({ item: cells.get(f.cell)!, into: f.into, on: f.on, why: `${f.replaced ? `replaced by ${f.into}${f.on && f.on !== version ? ` (${f.on})` : ''} · ${sensitive(f.cell) ? 'sensitive, ' : ''}on the word of ${o.by.trim()}` : f.into ? `folded into ${f.into}` : 'ended as past'} · ${f.why.trim()}${f.run ? ` · ${f.run.scene} passed on ${f.run.host} at main ${f.run.main.slice(0, 12)}` : ''} · ${o.now().toISOString()} · not a green cell · undo: eln release checklist set ${f.cell} --version ${version} --status yellow` }));
  const ready = ends.filter(e => !unsaid.has(place(e)));
  const refused = o.dryRun ? new Map<string, string>() : completeFoldedMails(version, ready.map(e => ({ ...e, evidence: [e.item.evidence, e.why].filter(Boolean).join('\n') })), o.by);
  for (const e of ends) {
    const no = unsaid.has(place(e)) ? `${e.into} was not written: ${unsaid.get(place(e))!.why}` : refused.get(e.item.id);
    said.push({ cell: e.item.id, folded: !no, why: no ?? e.why });
  }
  return said;
}
