// Deterministic live-talk capability: only a narrow, explicit Notepad dictation is rewritten.
// Everything else uses the same capability test as Look at This.
import { handToSkydive, screenEntryFor } from '../look-to-skydive';

export function liveScreenEntry(sentence: string): string | null {
  const app = /메모장|\bnotepad\b/i.test(sentence) ? 'notepad' : /엑셀|\bexcel\b/i.test(sentence) ? 'excel' : '';
  if (!app) return null;
  let line = screenEntryFor(sentence, app);
  if (!line && app === 'notepad') {
    const match = /^메모장에\s+([^"\r\n?？]+?)\s*(?:이라고|라고)\s+적고\s+저장해\s*줘[.!?]?$/u.exec(sentence.trim());
    if (match && !/[“”«»']/.test(match[1]!)) line = screenEntryFor(`메모장에 "${match[1]!.trim()}"를 적어 저장해 줘`, app);
  }
  return line;
}

export function handLiveScreen(sentence: string): boolean {
  const line = liveScreenEntry(sentence);
  if (!line) return false;
  handToSkydive(line, sentence);
  return true;
}
