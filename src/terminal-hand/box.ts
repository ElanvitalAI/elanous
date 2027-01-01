// TERMINAL-HAND — the box an agent CLI is written in, read from the drawn cells. Pure.
// Three answers, never a guess: empty · text · unknown. A grey hint («Ask Codex to do anything», «Try "…"») is drawn dim and is
// no text; a menu («❯ No, exit», «› 1. Update now») is drawn firm and is text. So a question never reads as an empty box.
import { promptRow, screenRulesFor, type RuntimeId } from '../agent-terminal/runtime-adapters/index.js';

export interface ScreenRow { readonly text: string; /** The same row with a blank in the place of every dim cell. */ readonly firm: string }
export interface ScreenCells { readonly rows: readonly ScreenRow[]; readonly cursor: { readonly row: number; readonly col: number } }
export interface Box { readonly state: 'empty' | 'text' | 'unknown'; readonly text: string }

const UNKNOWN: Box = { state: 'unknown', text: '' };
const RULE = /^\s*[╰╭]?[─━═]{3,}/u;

/** `head` = the start of the CLI's box row (runtime-adapters: `promptHead`). */
export function readBox(screen: ScreenCells, head: string | undefined): Box {
  if (!head) return UNKNOWN;
  const row = promptRow([head]);
  // The box is where the cursor stands: on its first row, or below it when the text runs over several rows.
  let first = -1;
  for (let y = Math.min(screen.cursor.row, screen.rows.length - 1); y >= 0; y -= 1) {
    const { text } = screen.rows[y]!;
    if (row.test(text.trimEnd())) { first = y; break; }
    if (RULE.test(text)) return UNKNOWN;
  }
  if (first < 0) return UNKNOWN;
  const lines: string[] = [];
  for (let y = first; y < screen.rows.length; y += 1) {
    const { text, firm } = screen.rows[y]!;
    // Below the cursor: a rule, an empty row, or a row at the left edge (eln's status under its box) is no longer the box; its own
    // further rows stand under the first letter.
    if (y > screen.cursor.row && (RULE.test(text) || !/^ {2}\s*\S/u.test(text))) break;
    lines.push(y === first ? row.exec(firm.trimEnd())?.[1] ?? '' : firm.trim());
  }
  const text = lines.join('\n').trim();
  if (text !== '') return { state: 'text', text };
  // An empty box has its cursor on the first place after the head; anywhere else this is not a box we know.
  return screen.cursor.row === first && screen.cursor.col <= 3 ? { state: 'empty', text: '' } : UNKNOWN; // not-policy: «❯ » is two cells, «│ >» three
}

/** Claude Code on Windows leaves the cursor anywhere on the screen, even beside an older order, so there its box is known by its frame alone:
 *  the last two rules, its head at the left edge right below the first one, its other rows indented. A menu has no such frame and stays «unknown». */
function framedBox({ rows }: ScreenCells): Box {
  const ruleAbove = (from: number): number => { let y = from; while (y >= 0 && !/^─{20,}/u.test(rows[y]!.text)) y -= 1; return y; }; // not-policy: a rule runs over the whole tile
  const end = ruleAbove(rows.length - 1), top = ruleAbove(end - 1);
  if (top < 0 || !/^❯(?:\s|$)/u.test(rows[top + 1]!.text)) return UNKNOWN;
  const inside = rows.slice(top + 1, end);
  if (inside.slice(1).some(({ text }) => !/^ {2}|^\s*$/u.test(text))) return UNKNOWN;
  const text = inside.map(({ firm }, at) => (at === 0 ? firm.replace(/^❯/u, '') : firm).trim()).join('\n').trim();
  return { state: text === '' ? 'empty' : 'text', text };
}

/** The box of this program on this computer. */
export function boxOf(screen: ScreenCells, program: RuntimeId, platform: NodeJS.Platform = process.platform): Box {
  return platform === 'win32' && program === 'claude' ? framedBox(screen) : readBox(screen, screenRulesFor(program).promptHead);
}

const plain = (text: string): string => text.replace(/\s+/gu, '');
/** Does the box hold exactly this line (a long one is folded over rows)? */
export function boxHolds(box: Box, line: string): boolean {
  return box.state === 'text' && plain(box.text) === plain(line);
}
