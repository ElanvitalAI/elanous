// CLASH-NAMED-LINES. S: an answer that lost one line of either side was refused, always. C: 12-25 forty clashes stayed unsolved after four
// questions each; many lost one import, a comment or a sentence that the other side had reworded. A word rule cannot tell a lost sentence from
// a reworded one. Q: when may a line go? A: at most `gone_lines_max` of them, each an import, a comment or words for people, none that decides or
// checks, never in a guarded file; and a brain other than the solver's answers for each line, by its number, that its meaning still stands.
// Observation: the lines stand in the receipt and in a comment on the pull request. Recovery: 0 in the policy = every lost line refuses again.
import { nearParts, type ReadAsk } from './second-read.js';

const DECIDES = /\b(?:if|else|return|throw|await|catch|finally|switch|case|assert\w*|expect|test|it|check|delete|remove|rm)\b|&&|\|\||\?\?|[!=]==|=>|[<>]=/iu;
/** What main or the branch says about these is never dropped on a reader's word, not even in a comment. */
export const SENSITIVE = /delet|remov|destroy|purge|wipe|\brm\b|account|mask|redact|secret|token|passw|credential|keys?\b|permission|allow|den(?:y|ied)|forbid|role|owner|price|cost|usd|krw|budget|limit|balance|charge|refund|consent|customer/iu;
const STRING = /(['"`])(?:\\.|(?!\1).)*\1/gu;

/** May this line go when a reader answers for it: an import, a comment, or a line that is mostly words for people. */
export function mayGo(line: string): boolean {
  const l = line.trim();
  if (!l || SENSITIVE.test(l)) return false;
  if (/^(?:\/\/|\/\*|\*|#(?!!))/u.test(l)) return true;
  if (/^import\s(?!\()/u.test(l) && /['"][^'"]+['"];?$/u.test(l)) return true;
  const code = l.replace(STRING, ''), words = [...l.matchAll(STRING)].map(m => m[0]!.slice(1, -1));
  return words.some(w => /\p{L}+\s+\p{L}+/u.test(w)) && !DECIDES.test(code) && !/[({]|\$\{/u.test(code) && !words.some(w => w.includes('${')) && !/(?<![=!<>])=(?!=)/u.test(code);
}

const SYSTEM = [
  'Two branches changed one file, and a tool merged them. The merged file does not hold some lines that one of the branches had added. For each numbered line decide: does what it means still stand in the merged file?',
  'STANDS: the import is not needed any more or its names are imported by another line; the comment or sentence stands there in other words; or main has removed the thing it belongs to.',
  'GONE: something a reader, a user or the program would miss.',
  'When you are not sure, say GONE. Reply with one line per number and nothing else: "<number> STANDS <where>" or "<number> GONE <what is missing>".',
].join('\n');

/** No brain but the solver's could check the answer: that says nothing about the clash, so it is no try of its three (head-move.ts). */
export const NOBODY_ELSE = 'nobody else could check it';

/** null = every line's meaning still stands, said line by line by another brain. */
export async function namedLinesRead(o: ReadAsk, lines: readonly string[], reader: ((system: string, user: string) => Promise<string>) | undefined): Promise<string | null> {
  if (!reader) return `${NOBODY_ELSE} for the lost lines`;
  let said: string;
  try {
    said = await reader(SYSTEM, [`File: ${o.path}`, 'The lines that are not in the merged file:', ...lines.map((l, i) => `${i + 1}: ${l}`),
      '--- the pull request\'s change (base to branch)', o.own, '--- main\'s change (base to main), the parts near it', nearParts(o.main, o.own), '--- the merged file against main', o.solved || '(no difference: the merged file is main\'s)'].join('\n'));
  } catch (e) { return `the lost lines were not read (${String((e as Error).message ?? e).slice(0, 240)})`; } // not-policy: length of a reason
  for (const [i, line] of lines.entries()) {
    const answers = [...said.matchAll(/^\W*(\d+)\W+(STANDS|GONE)\b(.*)$/gmu)].filter(m => Number(m[1]) === i + 1);
    if (answers.length !== 1 || answers[0]![2] !== 'STANDS') return `a lost line is missed: ${line.slice(0, 160)}${answers[0]?.[2] === 'GONE' ? ` ·${answers[0]![3]!.slice(0, 160)}` : ''}`; // not-policy: length of a reason
  }
  return null;
}
