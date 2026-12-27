// CLASH-BLOCK-ASKED-AGAIN. S: the guards read a solved file as a whole. C: a brain writes one block at a time, and heard only afterwards that
// the file lost a line: the next brain then wrote every block anew and lost another one (12-25: 55 of 94 unsolved clashes ended so). Q: how does
// a brain get one block right? A: the same rules look at each block as it comes, and the same brain gets that block back with the lines that are
// wrong, a few times. The whole file is still read by every guard afterwards. Decision: smart-merge-graph.yaml llm.block_tries.
import { droppedMainLines } from './dropped-lines.js';
import { clashFaults } from './clash-faults.js';
import { carriedAdditions, lostAdditions } from './revert-suspect.js';
import { droppedOwnHunks } from '../../kit/receipt-identity/index.js';

export interface Block { readonly ours: string; readonly base: string; readonly theirs: string }
/** The three texts of one block with diff3 markers · null = no base in it. */
export function readBlock(block: string): Block | null {
  const lines = block.split('\n').map(l => l.replace(/\r$/u, '')), at = (mark: string, from = 0): number => lines.findIndex((l, i) => i >= from && (l === mark || l.startsWith(`${mark} `)));
  const own = at('<<<<<<<'), base = at('|||||||', own + 1), mid = at('=======', base + 1), end = lines.map(l => l.startsWith('>>>>>>>')).lastIndexOf(true);
  if (own < 0 || base < 0 || mid < 0 || end < mid) return null;
  const part = (from: number, to: number): string => lines.slice(from + 1, to).join('\n');
  return { ours: part(own, base), base: part(base, mid), theirs: part(mid, end) };
}

const LINES_MAX = 1500; // not-policy: a larger block is compared as one change, without the line table
/** `git diff -U0` of two small texts, as the guards read it. */
export function patchOf(file: string, a: string, b: string): string {
  const x = a === '' ? [] : a.split('\n'), y = b === '' ? [] : b.split('\n'), head = `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n`;
  const hunk = (i: number, k: number, minus: string[], plus: string[]): string => minus.length || plus.length
    ? `@@ -${minus.length ? i + 1 : i},${minus.length} +${plus.length ? k + 1 : k},${plus.length} @@\n${minus.map(l => `-${l}\n`).join('')}${plus.map(l => `+${l}\n`).join('')}` : '';
  if (x.length > LINES_MAX || y.length > LINES_MAX) return head + hunk(0, 0, x, y);
  const t = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) t[i]![j] = x[i] === y[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  let out = head, i = 0, j = 0, from = 0, to = 0, minus: string[] = [], plus: string[] = [];
  const close = (): void => { out += hunk(from, to, minus, plus); minus = []; plus = []; };
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { close(); i++; j++; from = i; to = j; }
    else if (j >= y.length || (i < x.length && t[i + 1]![j]! >= t[i]![j + 1]!)) minus.push(x[i++]!);
    else plus.push(y[j++]!);
  }
  close();
  return out;
}

/** A change of the pull request in words: which lines it takes out and which it adds. A brain told only that «a change» is not there gave the same answer again. */
export const ownLines = (hunk: readonly string[]): string => [['-', 'ours takes out'], ['+', 'ours adds']].map(([sign, word]) => [word, hunk.filter(l => l.startsWith(sign!) && l.trim().length > 1).map(l => l.slice(1).trim())] as const)
  .filter(([, l]) => l.length).map(([word, l]) => `${word}: ${l.join(' ⏎ ')}`).join(' · ');

/** What is wrong with the answer to one block, one sentence per line · empty = nothing the rules see. `around` = the rest of the file: a line that
 *  stands there is not lost. */
export function blockFaults(file: string, b: Block, answer: string, around = ''): string[] {
  const own = patchOf(file, b.base, b.ours), main = patchOf(file, b.base, b.theirs);
  if (b.ours !== b.theirs && (answer === b.ours || answer === b.theirs)) return ['the answer is a copy of one side'];
  const faults = [...clashFaults(b.base, { text: b.ours, patch: own }, { text: b.theirs, patch: main }, answer),
    ...lostAdditions(own, main, () => `${answer}\n${around}`).map(l => `this line, or what it adds, is missing: ${l.slice(file.length + 2)}`)];
  const gone = droppedMainLines(b.base, b.ours, b.theirs, `${answer}\n${around}`), carried = carriedAdditions(main, answer);
  faults.push(...gone.filter(l => !carried.has(l) && !faults.some(f => f.endsWith(l))).map(l => `main's line is missing: ${l}`));
  if (!faults.length) {
    const left: string[] = [];
    if (droppedOwnHunks(own, patchOf(file, b.theirs, answer), main, false, (_, line) => left.push(line)).length)
      faults.push(`a change of ours is not in the answer: where ours differs from the base, the answer is the same as main${left.length ? ` — ${ownLines(left)}` : ''}`);
  }
  return faults;
}

/** The rules in words, for the first question. */
export const BLOCK_RULES = [
  'The block has three parts: ours (the PR branch), the common base after |||||||, and theirs (main) after =======. Work out what each side changed against the base, then write lines that carry both changes.',
  '- Everything a side added against the base must be in your answer. If both sides changed the same line, write ONE line that carries both changes.',
  '- A base line that either side removed or rewrote must not come back in its old form.',
  '- A line main rewrote about accounts, keys, tokens, permissions, prices, costs or limits stays exactly as main wrote it.',
  '- A line both sides added stands once.',
].join('\n');

/** Ask for one block until the rules see nothing wrong, at most `tries` times. The last answer comes back either way: the guards of the whole file decide. */
export async function askBlock(file: string, block: string, around: string, tries: number, ask: (more: string) => Promise<string>): Promise<string> {
  const b = readBlock(block);
  let answer: string | undefined, more = b ? `${BLOCK_RULES}\n` : '';
  for (let n = 0; n < Math.max(1, tries); n++) {
    // a brain that did not answer once (its server was busy) is asked again; what it said before is kept
    try { answer = await ask(more); } catch (e) { if (n + 1 >= tries && answer === undefined) throw e; continue; }
    if (!b) break;
    const text = answer = answer.replace(/^```[\w.-]*\r?\n?/u, '').replace(/\r?\n?```\s*$/u, '').replace(/(?:\r?\n)+$/u, ''), wrong = blockFaults(file, b, text, around);
    if (!wrong.length) break;
    more = `${BLOCK_RULES}\nYour last answer to this block was:\n${text}\nIt is not taken, because:\n${wrong.map(w => `- ${w}`).join('\n').slice(0, SHOWN)}\nWrite the block again and put this right. Keep what was right.\n`;
  }
  return answer!;
}
const SHOWN = 6000; // not-policy: length of the reasons in one question
