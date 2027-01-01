// A-TEST-THAT-GOT-A-NEW-NAME — a repair cell whose test a landing took away for another one ends with that landing as its proof.
// S: a repair cell ends when its recorded test passes on two servers. C: on 12-31 the name of 35 such tests was gone because a landing had renamed or replaced them; no run
// can ever show them again. Q: when is the cell done? A: two conversations read the landing and name the same new test, and git agrees: the landing took the old name away and
// the new one stands in the file on today's main. The cell ends as done, never green. The new test is measured by the sweep of main like every other one.
// 세 얼굴: 관측 = one line a cell · 판단 근거 = the landing, the new name and both readings in the evidence · 수복과 인계 = a reason for every cell that stays.
import { spawnSync } from 'node:child_process';
import { CliUserError } from '../cli/cli-user-error.js';
import { restrictedCell } from '../kit/requirement-judge/contract-review.js';
import { promiseOrdinary, recordPathsEligible } from '../kit/requirement-judge/record-eligibility.js';
import { completeGoneFault, listChecklist, type ChecklistItem } from './checklist.js';
import { FAULT_CELL, SENSITIVE_TOPIC_RE, fileHoldsTest, recordedTest } from './fault-gone.js';
import { evidencePrRefs } from './green-triage.js';

export interface NewNameReading { readonly brain: string; readonly conversation: string; readonly word: string; readonly successor: string; readonly line: string }
export interface NewName { readonly cell: string; readonly pr: number; readonly readers: readonly NewNameReading[] }
export interface NewNameAnswer { readonly cell: string; readonly closed: boolean; readonly why: string }

export function readNewNames(text: string): NewName[] {
  return text.split('\n').filter(line => line.trim()).map((line, i) => {
    const row = JSON.parse(line) as NewName;
    const whole = typeof row.cell === 'string' && Number.isSafeInteger(row.pr) && Array.isArray(row.readers)
      && row.readers.every(r => [r.brain, r.conversation, r.word, r.successor, r.line].every(x => typeof x === 'string'));
    if (!whole) throw new CliUserError(`line ${i + 1} is no reading of a renamed test: cell, pr and readers {brain, conversation, word, successor, line} are needed`);
    return row;
  });
}

/** A test about who may do what is a promise about permissions, also when its cell has no word for it: «a session not in control-allow.json is refused» became «follows the default». */
const WHO_MAY = /\b(?:allow(?:ed|-?list)?|allow\.json|denied|deny|denies|permission|permissions|permitted|unauthori[sz]ed|authori[sz]ed|unlisted|unregistered)\b/iu;
const leafOf = (title: string): string => title.split(' > ').at(-1)!.trim();

/** A changed line that anybody could have guessed (`});`) shows no reading: it holds the old or the new name, or at least 12 letters. */
export const quotesTheChange = (quote: string, changed: ReadonlySet<string>, names: readonly string[]): boolean => quote.split('\n').some(l => {
  const said = l.replace(/^[+-]/u, '').trim();
  return changed.has(said) && (names.some(n => said.includes(n)) || (said.match(/\p{L}/gu)?.length ?? 0) >= 12); // not-policy: the DIRECTOR's rule of 12-31
});

/** End the cells whose test has a new name. Every other cell keeps its reason. */
export function closeRenamedTests(version: string, names: readonly NewName[], o: { readonly repo: string; readonly now: () => Date; readonly dryRun: boolean }): NewNameAnswer[] {
  const git = (args: string[]) => spawnSync('git', ['-C', o.repo, ...args], { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 << 20 });
  const MAIN = 'refs/remotes/origin/main', board = new Map(listChecklist(version).items.map(i => [i.id, i]));
  const why = (cell: ChecklistItem | undefined, row: NewName): { readonly no: string } | { readonly yes: string } => {
    const test = cell && FAULT_CELL.test(cell.id) && cell.status === 'yellow' ? recordedTest(cell) : null;
    if (!cell || !test) return { no: 'no open repair cell with a recorded test' };
    const file = test.split(' > ')[0]!, title = test.slice(file.length + 3), [a, b] = row.readers;
    if (row.readers.length !== 2 || !a || !b || !a.conversation || a.conversation === b.conversation) return { no: 'two conversations have to read the landing' };
    if (row.readers.some(r => r.word !== 'renamed' && r.word !== 'replaced')) return { no: `the readers do not agree that it has a new name: ${a.word} · ${b.word}` };
    const next = leafOf(a.successor);
    if (!next || next !== leafOf(b.successor)) return { no: 'the readers name two different tests' };
    if (!cell.contract || restrictedCell({ ...cell, contract: cell.contract }) || !promiseOrdinary(cell, cell.contract) || !recordPathsEligible([file]) || [cell.title, test, next].some(x => SENSITIVE_TOPIC_RE.test(x) || WHO_MAY.test(x)))
      return { no: 'a person reads it: money, secrets, permissions, deletion or customers' };
    if (evidencePrRefs(cell.evidence ?? '').length) return { no: 'it has a landing: the judge reads it' };
    const now = git(['show', `${MAIN}:${file}`]);
    if (now.status !== 0) return { no: `${file} cannot be read on main` };
    if (fileHoldsTest(now.stdout, title)) return { no: 'the recorded test stands in its file on main: it is measured' };
    if (!fileHoldsTest(now.stdout, next)) return { no: `the new test does not stand in ${file} on main` };
    const subject = `(#${row.pr})`, log = git(['log', MAIN, '--first-parent', '-F', `--grep=${subject}`, '--format=%H %s', '--', file]);
    const commit = log.stdout.split('\n').find(l => l.endsWith(subject))?.split(' ')[0];
    if (log.status !== 0 || !commit) return { no: `no landing of #${row.pr} changed ${file} on main` };
    const diff = git(['show', '--format=', '--unified=0', '-m', '--first-parent', commit, '--', file]).stdout.split('\n'), old = leafOf(title);
    const gone = diff.filter(l => l.startsWith('-') && !l.startsWith('---')).map(l => l.slice(1)), came = diff.filter(l => l.startsWith('+') && !l.startsWith('+++')).map(l => l.slice(1));
    if (!gone.some(l => l.includes(old)) || came.some(l => fileHoldsTest(l, old))) return { no: `#${row.pr} did not take this name away` };
    const changed = new Set([...gone, ...came].map(l => l.trim()));
    if (row.readers.some(r => !quotesTheChange(r.line, changed, [old, leafOf(next)]))) return { no: 'a reader quotes no line of the change' };
    return { yes: `its test has a new name · ${test} · #${row.pr} ${commit.slice(0, 12)} · now «${next}» in ${file} · read by ${row.readers.map(r => `${r.brain} ${r.conversation.slice(0, 8)} (${r.word})`).join(' and ')} · ${o.now().toISOString()} · not a green cell · undo: eln release checklist set ${cell.id} --version ${version} --status yellow --reason "the failure is there"` };
  };
  return names.map((row): NewNameAnswer => {
    const cell = board.get(row.cell), said = why(cell, row);
    if ('no' in said) return { cell: row.cell, closed: false, why: said.no };
    if (!o.dryRun) try { completeGoneFault(version, cell!, [cell!.evidence, said.yes].filter(Boolean).join('\n')); } catch (error) { return { cell: row.cell, closed: false, why: error instanceof Error ? error.message : String(error) }; }
    return { cell: row.cell, closed: true, why: said.yes };
  });
}
