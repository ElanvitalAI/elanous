/**
 * A-REPAIR-KEEPS-THE-WORD. S: a goal says which guarded subject it touches (`security4`). C (12-31): the goal for #56149 said «exec-approval» and failed; the
 * failure record made a repair from it, and that repair, the captain's goal and its five pieces all said «none», so they counted as ordinary work.
 * Q: which word has a repair? A: the strictest one of the goals its record names. A word only rises here, never falls.
 * 세 얼굴: 관측 = the word in the contract of the repair · 판단 근거 = the contracts of the goals the record names · 수복과 인계 = a guarded word waits for its reader
 */
import { contractFromGoal, type GoalContract } from './index.js';

export type Word = GoalContract['core'][number]['security4'];
/** Weakest first. All after «unknown» are guarded; between them the later one stands when a repair has several. */
const RANK: readonly Word[] = ['none', 'unknown', 'secret', 'authz', 'exec-approval', 'data-loss'];
export const stricter = (a: Word, b: Word): Word => RANK.indexOf(b) > RANK.indexOf(a) ? b : a;

type Goal = { readonly goal?: string; readonly contract?: unknown; readonly pr?: number | null };
type Record_ = { readonly kind?: string; readonly ref?: string; readonly goalId?: string; readonly fleetSources?: readonly string[]; readonly captain?: { readonly goal?: string } };

/** The word of one goal. A contract that is there and cannot be read is «unknown», also when the file with the text of an ended goal is gone (its row then
 *  has a reader and no text: goal-text-store.ts); a goal without one said nothing. */
function wordOfGoal(g: Goal): Word {
  if (!g.goal && g.contract === undefined) return Object.getOwnPropertyDescriptor(g, 'goal')?.get ? 'unknown' : 'none';
  const said = contractFromGoal({ goal: g.goal ?? '', contract: g.contract });
  return 'value' in said ? said.value.core.reduce<Word>((w, row) => stricter(w, row.security4), 'none') : 'missing' in said && said.missing ? 'none' : 'unknown';
}
const sourceGoal = (source: string): string | undefined => { try { const id: unknown = (JSON.parse(source) as unknown[])[1]; return typeof id === 'string' ? id : undefined; } catch { return undefined; } };

/** The strictest word of the goals these failure records name: whose bodies failed, who repaired it before, and who made the failing pull request. */
export function wordOfRecords(rows: readonly Record_[], goals: Readonly<Record<string, Goal>>): Word {
  const ids = new Set(rows.flatMap(r => [r.goalId, r.captain?.goal, ...(r.fleetSources ?? []).map(sourceGoal)])), prs = new Set(rows.filter(r => r.kind === 'pr').map(r => Number(r.ref?.replace('#', ''))));
  const named = Object.entries(goals).filter(([id, g]) => ids.has(id) || (!!g.pr && prs.has(g.pr)));
  return named.reduce<Word>((w, [, g]) => stricter(w, wordOfGoal(g)), 'none');
}

/** The same contract with at least this word on every core row. */
export const withWord = <C extends GoalContract | undefined>(contract: C, word: Word): C =>
  contract?.core.some(row => stricter(row.security4, word) !== row.security4)
    ? { ...contract, core: contract.core.map(row => ({ ...row, security4: stricter(row.security4, word) })) } : contract;
