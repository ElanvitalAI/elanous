// FOLD-MAIL-CELLS. S: the mail door made one cell of every letter. C: 217 cells said the same thing about 17 cells («your scene is missing», once a head), and
// a contract cell can end only by a judge, who has nothing to judge here. Q: how do they end without being called green and without losing the work?
// A: each goes into the cell its letter is about, that cell says so first, and the letter's cell is done with the reason. Observe = one line for each cell ·
// decide = the rules below · recover = the undo line in the evidence.
import { completeFoldedMail, listChecklist, setItem } from './checklist.js';
import { CliUserError } from '../cli/cli-user-error.js';
import { isOpFaceSeat } from '../seat/director-seat.js';
import { evidencePrRefs } from './green-triage.js';

export interface MailFold { readonly cell: string; readonly into?: string; readonly past?: boolean; readonly why: string }
export interface FoldAnswer { readonly cell: string; readonly folded: boolean; readonly why: string }

/** A cell made of one letter: `TC-MAIL-481837`, and the pieces that were cut from one (`…-REST-C1`). Nothing else can be folded. */
const LETTER_CELL = /^[A-Z][A-Z0-9]*-MAIL-\d+(?:-REST-[A-Z0-9-]+)?$/u;
export const FOLD_MARK = 'letters folded in:';

export function readFolds(text: string): MailFold[] {
  const seen = new Set<string>();
  return text.split('\n').filter(line => line.trim()).map((line, i) => {
    const row = JSON.parse(line) as Partial<MailFold>;
    if (row.cell && seen.has(row.cell)) throw new Error(`line ${i + 1} is no fold: ${row.cell} is named twice`);
    if (row.cell) seen.add(row.cell);
    if (!row.cell || !row.why?.trim() || Boolean(row.into) === Boolean(row.past)) throw new Error(`line ${i + 1} is no fold: a cell, a why, and either into or past are needed`);
    return row as MailFold;
  });
}

export function foldMailCells(version: string, folds: readonly MailFold[], o: { readonly by: string; readonly limit: number; readonly dryRun: boolean; readonly now: () => Date }): FoldAnswer[] {
  if (!o.dryRun && !isOpFaceSeat(o.by.trim())) throw new CliUserError(`Only OP folds mail cells, not «${o.by}»`); // before the receiving cell is written
  const cells = new Map(listChecklist(version).items.map(i => [i.id, i])), leaving = new Set(folds.map(f => f.cell)), said: FoldAnswer[] = [];
  const open = (id: string): boolean => { const s = cells.get(id)?.status; return s === 'yellow' || s === 'red'; };
  const no = (f: MailFold): string | null => {
    const cell = cells.get(f.cell);
    if (!LETTER_CELL.test(f.cell)) return 'not a cell made of one letter';
    if (!cell || !open(f.cell)) return `it is ${cell?.status ?? 'not on this board'}`;
    const pr = evidencePrRefs(cell.evidence ?? '')[0];
    if (pr) return `#${pr} was made for it: that work is judged`;
    if (f.into && !cells.has(f.into)) return `${f.into} is not on this board`;
    if (f.into && leaving.has(f.into)) return `${f.into} is being folded itself: name the cell it ends in`;
    if (f.into && !open(f.into)) return `${f.into} is ${cells.get(f.into)!.status}: nothing is folded into it`;
    return null;
  };
  const take = folds.filter(f => { const why = no(f); if (why) said.push({ cell: f.cell, folded: false, why }); return !why; }).slice(0, o.limit);
  // the receiving cell says which letters it holds before any of them ends
  const into = new Map<string, string[]>();
  for (const f of take) if (f.into) into.set(f.into, [...into.get(f.into) ?? [], f.cell]);
  if (!o.dryRun) for (const [id, all] of into) {
    const had = cells.get(id)!.evidence ?? '', letters = all.filter(l => !had.split(/\s+/u).includes(l)); // a run that stopped half way is run again
    if (letters.length) setItem(version, id, { evidence: [had, `${FOLD_MARK} ${letters.join(' ')}`].filter(Boolean).join('\n') }, o.by);
  }
  for (const f of take) {
    const cell = cells.get(f.cell)!, why = `${f.into ? `folded into ${f.into}` : 'ended as past'} · ${f.why.trim()} · ${o.now().toISOString()} · not a green cell · undo: eln release checklist set ${f.cell} --version ${version} --status yellow`;
    if (!o.dryRun) try { completeFoldedMail(version, cell, f.into, [cell.evidence, why].filter(Boolean).join('\n'), o.by); } catch (error) { said.push({ cell: f.cell, folded: false, why: error instanceof Error ? error.message : String(error) }); continue; }
    said.push({ cell: f.cell, folded: true, why });
  }
  return said;
}
