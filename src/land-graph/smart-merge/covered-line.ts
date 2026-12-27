// CLASH-COVERED-LINE (DIRECTOR 12-26). S: two guards read every answer to a clash. One counts lines: a line the pull request added must be in the
// answer word for word. One reads meaning: no line of either side may be left where it can no longer do its work. C: when both sides rewrote one
// line for the same purpose, the two guards ask for opposite things. 12-26 #57513: the good answer is one joined condition, refused as «lost 1
// added line»; the answer that keeps both lines is refused as «the second can never run». Six answers went from one refusal to the other, and no
// text passes both. #55255: main already has a wider form of the branch's line, and the branch's line in front of it makes main's block dead.
// Q: which guard is wrong there? A: nobody ignores either. A brain of another backend than the solver's is asked once, about that one line: does
// the merged file do everything the lost line did? COVERS = the line count was wrong for this line: it may go, it is named with the reason in
// the receipt and on the pull request, and the branch's own tests must have run green. MISSING = the reading was right that both cannot stand, and
// the answer loses something: the solve ends at once with both sides quoted, and the branch's repair has it. Never for a file of security, secrets,
// money or deletion, never for a line that speaks of such things, never for a line of main, and only after the reader refused another answer of the
// same file. Observation: `covered` on the resolution, the turn in a replay. Recovery: any doubt, an unreadable answer or no other brain = MISSING.
import { SENSITIVE } from './named-lines.js';
import { nearParts, type ReadAsk } from './second-read.js';

const SYSTEM = [
  'Two branches changed the same place of one file, and a tool merged them. One line that the pull request added is not in the merged file word for word.',
  'Another reader already found that keeping that line next to main\'s lines leaves code that can never run. You decide one thing: does the merged file still do everything that line did?',
  'Go through the line piece by piece: every condition it tested, every value it returned or set, every call it made, for every input. Each piece must be done by the merged file at that place, by a joined line or by a wider line of main.',
  'COVERS: nothing the line did is missing. MISSING: one input behaves differently, or you are not sure.',
  'Reply with one line and nothing else: "COVERS <the merged line or lines that do it>" or "MISSING <what the line did that the merged file does not>".',
].join('\n');

/** May another brain answer for this line at all: one line of code that names nothing of rights, money, secrets or deletion. */
export const mayBeCovered = (line: string): boolean => { const l = line.trim(); return l.length > 0 && l.length <= 400 && !SENSITIVE.test(l) && !/\brm\w*\s*\(|unlink|truncate|\bdrop\b/iu.test(l); }; // not-policy: length of one line of code

export type Covered = { ok: true; by: string } | { ok: false; why: string; /** nobody but the solver could be asked: this says nothing about the clash */ nobody?: true };
/** One question to one brain that did not write the answer. `dead` = the reader's words about the answer that kept both lines. */
export async function coveredLineRead(o: ReadAsk, line: string, dead: string, reader: ((system: string, user: string) => Promise<string>) | undefined): Promise<Covered> {
  if (!reader) return { ok: false, nobody: true, why: 'nobody else could check it for the line that would go' };
  let said: string;
  try {
    said = await reader(SYSTEM, [`File: ${o.path}`, `The pull request's line that is not in the merged file: ${line}`, `What the other reader said about the answer that kept it: ${dead}`,
      '--- the pull request\'s change (base to branch)', o.own, '--- main\'s change (base to main), the parts near it', nearParts(o.main, o.own), '--- the merged file against main', o.solved || '(no difference: the merged file is main\'s)'].join('\n'));
  } catch (e) { return { ok: false, nobody: true, why: `the line that would go was not read (${String((e as Error).message ?? e).slice(0, 200)})` }; } // not-policy: length of a reason
  const words = [...said.matchAll(/^\W*(COVERS|MISSING)\b[:\s]*(.*)$/gmu)];
  if (words.length !== 1) return { ok: false, why: 'no clear word about the line that would go' };
  const by = words[0]![2]!.trim().slice(0, 240); // not-policy: length of a reason
  return words[0]![1] === 'COVERS' && by ? { ok: true, by } : { ok: false, why: by || 'something the line did is missing' };
}
