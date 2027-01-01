// TERMINAL-HAND — what the person typed into a tile and has not sent. A shell's prompt cannot be read for certain
// (themes, right-hand prompts), so its keys are counted instead; an agent's own box is read as well (box.ts).
import type { PreviewTerminal } from '../preview/terminal.js';

export interface PersonKeys { readonly unsent: boolean; readonly at: number }
interface Kept { chars: number; unsure: boolean; at: number }
const kept = new WeakMap<object, Kept>();

// What a terminal page answers or reports by itself: cursor place, device names, focus, mouse, colours. Nobody typed that.
// eslint-disable-next-line no-control-regex -- escape bytes are the subject
const OWN_ANSWERS = /\x1b\[(?:\?|>|=)?[\d;]*[cRnt]|\x1b\[(?:\?|>)[\d;$]*[yu]|\x1b\[[IO]|\x1b\[<[\d;]*[Mm]|\x1b\[M[\s\S]{3}|\x1b[\]P_][\s\S]*?(?:\x07|\x1b\\)/gu;
// Keys that move the cursor or the page and put nothing into the line.
// eslint-disable-next-line no-control-regex -- escape bytes are the subject
const MOVES = /\x1b(?:\[(?:\d*(?:;\d+)?[CDHF]|[156]~)|O[CDHF])/gu;
// eslint-disable-next-line no-control-regex -- escape bytes are the subject
const PASTE_MARKS = /\x1b\[20[01]~/gu;
const NEW_LINE_KEY = '\x1b\r'; // Shift+Enter or Option+Enter: a line break inside the box, not a send

/** Every piece the person's page sends to a tile passes here (acp/server.ts `terminal/input`). */
export function notePersonKeys(pt: PreviewTerminal | object, data: string, now = Date.now()): void {
  const keys = data.replace(OWN_ANSWERS, '');
  if (keys === '') return;
  const row = kept.get(pt) ?? { chars: 0, unsure: false, at: 0 };
  row.at = now;
  kept.set(pt, row);
  const pasted = keys.includes('\x1b[200~');
  const typed = keys.replace(PASTE_MARKS, '').replace(MOVES, '');
  for (let i = 0; i < typed.length; i += 1) {
    const key = typed[i]!;
    if (typed.startsWith(NEW_LINE_KEY, i)) { row.chars += 1; i += 1; continue; }
    // A line break inside a paste is text; an Enter, a Ctrl+C or a Ctrl+U on its own leaves an empty line behind.
    if (key === '\r' || key === '\x03' || key === '\x15') { if (pasted && key === '\r') row.chars += 1; else { row.chars = 0; row.unsure = false; } }
    else if (key === '\x7f' || key === '\b') row.chars = Math.max(0, row.chars - 1);
    else if (key === '\x1b') { row.unsure = true; break; } // an arrow up brings back an older line; the rest is not known either
    else if (key < ' ') row.unsure = true;
    else row.chars += 1;
  }
}

export function personKeys(pt: PreviewTerminal | object): PersonKeys {
  const row = kept.get(pt);
  return { unsent: !!row && (row.unsure || row.chars > 0), at: row?.at ?? 0 };
}
