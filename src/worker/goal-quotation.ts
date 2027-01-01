// A-QUOTATION-IS-NOT-AN-ORDER. S: the launch door (launch-door.ts) turns a goal away whose text tells the body to run a check that deletes. C: our own
// code also quotes in a goal: what the last body ran, old test output, a source file. The door read those as orders; from 12-26 to 12-30 it turned
// 18 goals away 146 times. Q: how does it tell them apart without guessing from the words? A: who writes a quotation marks it here, and the door leaves
// out only what is marked. The guard that stops a command while a body runs reads no goal and is not touched.

/** The name of the fence. It is said here and nowhere else. */
const NAME = 'quoted-not-an-order', FENCE = '```';

/** A text that is shown to a body and orders nothing. No backtick stays in it, so it cannot end its own fence or begin another one. */
export const quotation = (text: string): string => `${FENCE}${NAME}\n${text.replaceAll('`', "'")}\n${FENCE}`;

/** The goal without its quotations. One counts only whole: the exact name alone on its line, no backtick up to a line that closes it, and no other
 *  fence open around it. Anything else stays and is read like the rest of the goal. */
export function withoutQuotations(goal: string): string {
  const lines = goal.split('\n'), out: string[] = [];
  let open = 0;   // how many backticks opened a fence of another name: what looks like a quotation in it is its text
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!open && line === FENCE + NAME) {
      let end = i + 1;
      while (end < lines.length && !lines[end]!.includes('`')) end++;
      if (lines[end] === FENCE) { out.push('A quotation stood here.'); i = end; continue; }   // a sentence: the lines around it are no single command, as before
    }
    const [, ticks, name] = /^\s*(`{3,})([^`]*)$/u.exec(line) ?? [];
    if (ticks && !open) open = ticks.length;
    else if (ticks && !name!.trim() && ticks.length >= open) open = 0;
    out.push(line);
  }
  return out.join('\n');
}
