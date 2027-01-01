// TERMINAL-COPY-BY-HAND — the clipboard of the computer the person sits at, as the terminal uses it.
import type { GhosttySnapshot } from './core';

/** A program may copy only this long after the person's own key or mouse action in that terminal (OSC 52, over ssh the only way). */
export const OWN_ACTION_MS = 5_000; // not-policy: a slow line and the program's answer to a drag; long after it, nobody asked for the copy
/** A program that draws its own menu on a right-click does it in this time; after that ours is shown. */
export const PROGRAM_MENU_MS = 600; // not-policy: one round trip over a far line and a redraw

/** Puts `text` into the clipboard. false = the browser refused it. */
export async function writeClipboard(doc: Document, text: string): Promise<boolean> {
  try {
    const clipboard = (doc.defaultView?.navigator ?? navigator).clipboard;
    if (clipboard) { await clipboard.writeText(text); return true; }
  } catch { /* the older way needs no permission, only the key or the click it is called from */ }
  let taken = false;
  const give = (event: ClipboardEvent): void => { event.clipboardData?.setData('text/plain', text); event.preventDefault(); event.stopImmediatePropagation(); taken = true; };
  doc.addEventListener('copy', give, true);
  try { return doc.execCommand?.('copy') === true && taken; } catch { return false; } finally { doc.removeEventListener('copy', give, true); }
}

/** «Paste» of the menu: what is in the clipboard goes the way of ⌘V, so its pictures and its guards are the same. */
export async function pasteClipboard(field: HTMLTextAreaElement): Promise<boolean> {
  const view = field.ownerDocument.defaultView;
  if (!view) return false;
  const clipboard = view.navigator.clipboard, data = new view.DataTransfer();
  try {
    for (const item of await clipboard.read()) {
      for (const type of item.types) {
        if (type === 'text/plain') data.items.add(await (await item.getType(type)).text(), type);
        else if (type.startsWith('image/')) data.items.add(new view.File([await item.getType(type)], `picture.${type.slice(6)}`, { type }));
      }
    }
  } catch {
    try { data.items.add(await clipboard.readText(), 'text/plain'); } catch { return false; }
  }
  if (data.items.length === 0) return false;
  field.dispatchEvent(new view.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  return true;
}

/** ⌘C on a Mac, Ctrl+Shift+C elsewhere, and there plain Ctrl+C too while text is `marked`: with nothing marked it interrupts.
 *  With the Korean keyboard on, the key is «ㅊ»: then its place on the keyboard counts. */
export function isCopyKey(e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>, apple: boolean, marked = false): boolean {
  const c = e.key.toLowerCase() === 'c' || (e.code === 'KeyC' && !/^[\x20-\x7e]$/.test(e.key));
  return c && !e.altKey && (e.metaKey ? !e.ctrlKey : !apple && e.ctrlKey && (e.shiftKey || marked));
}
/** Ctrl+V and Ctrl+Shift+V where Ctrl is the key for it (Windows, Linux). The terminal lets it pass, so the browser pastes into the field.
 *  ^V itself is Ctrl+Q there, as in vim on Windows. */
export function isPasteKey(e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey'>, apple: boolean): boolean {
  const v = e.key.toLowerCase() === 'v' || (e.code === 'KeyV' && !/^[\x20-\x7e]$/.test(e.key));
  return v && !apple && e.ctrlKey && !e.altKey && !e.metaKey;
}
export const isApple = (doc: Document): boolean => /Mac|iP(?:hone|ad|od)/.test(doc.defaultView?.navigator.platform ?? '');

/** How many letters of a drawn frame (─│┌) are around a cell. A menu a program opens at the pointer brings many. */
export function framesAround(snapshot: GhosttySnapshot, col: number, row: number): number {
  let count = 0;
  for (const line of snapshot.rowData.slice(Math.max(0, row - 10), row + 11)) for (const cell of line.cells.slice(Math.max(0, col - 36), col + 37)) if (/^[\u2500-\u257f]$/.test(cell.text)) count += 1;
  return count;
}
/** The program drew a menu of its own since the right-click. */
export const drewMenu = (before: number, now: number): boolean => now - before >= 8; // not-policy: the smallest frame of two rows

/** What ends a word: Ghostty's own list and every drawn frame. A path, a version or 한글 stays one word. */
const WORD_ENDS = /^(?:[\s'"`|:;,()[\]{}<>$]|[\u2500-\u257f])*$/;
export interface TerminalWord { readonly row: number; readonly from: number; readonly to: number; readonly text: string }
/** The word under a cell, or null on a blank or a sign between words. */
export function wordAt(snapshot: GhosttySnapshot, at: { readonly col: number; readonly row: number }): TerminalWord | null {
  const cells = snapshot.rowData[at.row]?.cells ?? [];
  const inWord = (col: number): boolean => { const cell = cells[cells[col]?.wide === 2 ? col - 1 : col]; return cell !== undefined && !WORD_ENDS.test(cell.text); };
  if (!inWord(at.col)) return null;
  let from = at.col, to = at.col;
  while (inWord(from - 1)) from -= 1;
  while (inWord(to + 1)) to += 1;
  return { row: at.row, from, to, text: cells.slice(from, to + 1).map((cell) => cell.wide === 2 ? '' : cell.text).join('') };
}
/** A program that takes the mouse gets a double click first; when it copied nothing in this time, the word is marked here. */
export const PROGRAM_WORD_MS = 350; // not-policy: one round trip over a far line

/** Where a program's copy stands on the screen: its first line in row `top`, every other line in the row under it. null = it is not there as it was copied. */
export function placesOf(snapshot: GhosttySnapshot, text: string, top: number, near: number): TerminalWord[] | null {
  const places: TerminalWord[] = [];
  for (const [i, line] of text.replace(/\n+$/, '').split('\n').entries()) {
    const wanted = line.trim();
    if (!wanted) continue;
    let row = ''; const columns: number[] = [];
    for (const [col, cell] of (snapshot.rowData[top + i]?.cells ?? []).entries()) {
      if (cell.wide === 2) continue;
      const letters = cell.text || ' ';
      for (let one = 0; one < letters.length; one += 1) columns.push(col);
      row += letters;
    }
    let found = -1;
    // The same word can stand in the row twice: the one next to the hand counts.
    for (let at = row.indexOf(wanted); at >= 0; at = row.indexOf(wanted, at + 1)) if (found < 0 || Math.abs(columns[at]! - near) < Math.abs(columns[found]! - near)) found = at;
    if (found < 0) return null;
    const last = columns[found + wanted.length - 1]!;
    places.push({ row: top + i, from: columns[found]!, to: snapshot.rowData[top + i]!.cells[last]!.wide === 1 ? last + 1 : last, text: wanted });
  }
  return places.length > 0 ? places : null;
}
