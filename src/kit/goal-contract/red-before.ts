/**
 * RED-BEFORE-IS-NO-CONDITION (CEO 12-29 02:34): «it was red before the repair» is true of the one feature that ended that red. As a completion
 * row of every other feature it asked for a run without the change that nobody owed: 2,012 rows in 1,853 open cells, and landed work stayed
 * yellow. A contract keeps such a row only when it names the red that happened (`repairs_red`, or the `red_test` of a failing test).
 * The sentences are the exact ones that stood on the board; other words that look alike («taken out of tsc») are not touched.
 */
import { createHash } from 'node:crypto';
import type { GoalContract } from './index.js';

/** The whole row says only this. */
const WHOLE: readonly RegExp[] = [
  /^(?:\w+: )?The repair is taken out and (?:this failure|the finding) comes back:/,
  /^The change is taken out again:/,
  /^(?:Repair disabled makes the same failure scene RED|Without the repair the line stops|fix switched off \(mutation\) -> the same scene is RED|수리(?:를)? 끄면(?:\(변이\))? 같은 장면(?:이|가)? ?(?:빨강|RED))\.?$/i,
  /^The change of (?:PR|unit) \S+ is taken out (?:of main )?again:/,
  /^the product line of the promise is taken out: the scene is red\.?$/,
  /^E1 of [A-Z0-9-]+: (?:The repair is taken out and this failure comes back:|수리를 끄면 같은 장면이 빨강)/,
  /^(?:fix off → RED|수리 끄면\(변이[^)]*\) 같은 장면이 RED)\.?$/,
  /^The product lines? that .{0,200} watch(?:es)? (?:is|are) taken out\.?$/,
  /^The new scene is red on main\.?$/,
  /^The behaviour #\d+ repairs breaks on main's newer code, and the proof turns red\.?$/,
  /^Disabling the implementation makes this scene fail\.?$/,
];
/** Half a sentence beside a real promise. */
const HALF: readonly RegExp[] = [
  / ⊕ 수리 끄면 RED$|, each RED when its repair is switched off(?=\.)|; with the repair disabled, it recurs(?=\.)|; without the repair(?: it recurs|, it is (?:invalid|refused) again|, it is refused with that error|, the refusal comes again)(?=[.,])| and turn red when (?:the connection is removed|that product rule is taken out)| and red with that part of the fix taken out(?=$)|; with the start at main taken out of the product, the scene that watches it is red(?=;)|, each red again when its product rule is taken out(?=;)| and red without each rule(?=;)|, and the case fails again when the rule it watches is taken out| and is red when any one of the four reset steps is taken out|; with the release taken out the scene shows capsule-busy|(?<=[.다]) 고침을 빼면 (?:장면이 )?빨강\.?$|(?<=green with the repair), red without it(?=\.)|; with the link between the entry and the tab taken out the scene is red| Red when each change is taken out\.$|, and the scene is red when its repair is taken out| · 준비 수리를 끄면 같은 장면이 unreachable 로 RED/,
  /(?:;|, but) without the repair,? (?:it (?:happens|recurs|fails|occurs)(?: again)?|they (?:occur|happen) again)(?=[.:]|$)/,
  /(?:,|;| and) (?:is |are )?red without the (?:fix|change|repair)(?=[:.;]|$)/,
  / · 고침을 빼면 빨강/,
  /green on main, and red (?:on the added checks )?when the product change of [^\s,]+(?:, #\d+)* is taken out/,
  /on main and once without the change of #?\S+?(?=:| |$)/,
  /\((?:수리|수정|고침)(?:를)? ?(?:끄면|빼면|없이) ?(?:RED|빨강)\)/i,
  /⊕ ?변이 ?RED/i,
  /, and the scene is red when the change is taken out/,
  /, and once more with the watched product line taken out/,
  /(?<=^The scene \S+ runs for seeds 1 to 3), once with the product change of \S+ and once without it(?=\.?$)/,
  / · 변이 RED(?=\) ⊕ 실기 설치·업데이트 1회$)/,
  /(?:, )?each red without the (?:fix|change)|(?:이며|이고|하고|,) ?고침 없이 빨강(?:이며|이고|이다)?/,
];
export const NO_RED_REASON = 'The only edge asked for a red before the change. No such red is recorded for this cell (CEO 12-29 02:34).';

/** The text without the half sentence, `''` when nothing else is said, null when it does not ask for a red before. */
export function cutRedBefore(text: string): string | null {
  const said = text.trim();
  if (WHOLE.some(row => row.test(said))) return '';
  if (!HALF.some(row => row.test(said))) return null;
  let left = said;
  for (const row of HALF) left = left.replace(row, cut => cut.startsWith('green on main') ? 'green on main' : cut.startsWith('on main and once') ? 'on main' : cut.startsWith(', once with the product change') ? ' on main' : '');
  return left.replace(/ +(?=\n|$)/gu, '').replace(/(·|⊕) +(?=[·⊕])/gu, '').replace(/[ ·⊕]+$/u, '');
}
export const asksRedBefore = (text: string): boolean => cutRedBefore(text) !== null;

/** `after` null = the row is gone. */
export interface RedBeforeCut { readonly row: string; readonly before: string; readonly after: string | null }

/** The contract without its unproven «red before». A core row and an event are never taken away whole: that cell needs a real promise first. */
export function withoutRedBefore(contract: GoalContract): { contract: GoalContract; cuts: readonly RedBeforeCut[] } {
  const cuts: RedBeforeCut[] = [];
  if (contract.repairs_red || contract.red_test) return { contract, cuts };
  const kept = (row: string, before: string): string => {
    const after = cutRedBefore(before);
    if (!after) return before;
    cuts.push({ row, before, after });
    return after;
  };
  const core = contract.core.map(row => ({ ...row, claim: kept(row.id, row.claim) }));
  const edges = contract.edges.flatMap(row => {
    if (cutRedBefore(row.case) !== '') return [{ ...row, case: kept(row.id, row.case) }];
    cuts.push({ row: row.id, before: row.case, after: null });
    return [];
  });
  const universe = contract.universe?.map(row => ({ ...row, event: kept(row.id, row.event) }));
  if (!cuts.length) return { contract, cuts };
  const { edges_none_reason: _none, ...rest } = contract;
  return { contract: { ...(edges.length ? contract : rest), core, edges, ...(universe ? { universe } : {}),
    ...(contract.edges.length && !edges.length ? { fault_without_edge: NO_RED_REASON } : {}) }, cuts };
}

/** One red has one repair: a name that another open cell already carries gives this cell no such row. */
export function dropUnprovenRed(id: string, contract: GoalContract, board: readonly { readonly id: string; readonly status: string; readonly contract?: GoalContract }[]): { contract: GoalContract; cuts: readonly RedBeforeCut[] } {
  const red = contract.repairs_red;
  if (!red || !board.some(cell => cell.id !== id && cell.status === 'yellow' && cell.contract?.repairs_red === red)) return withoutRedBefore(contract);
  const { repairs_red: _red, ...unnamed } = contract;
  return withoutRedBefore(unnamed);
}
export const redBeforeNote = (id: string, cuts: readonly RedBeforeCut[]): string =>
  `${id}: ${cuts.map(cut => cut.row).join(', ')} asked for a red before the change and names no red that happened; that sentence is left out and the rest is saved. A repair of a recorded red names it in repairs_red.`;
export const contractMark = (contract: unknown): string => createHash('sha256').update(JSON.stringify(contract ?? null)).digest('hex').slice(0, 16);
