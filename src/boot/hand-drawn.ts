// DRAWN-BY-HAND-IS-AN-IDEA — a sheet the person drew («그리기») or marks on a picture («그림에 표시하기») reach the chat as a picture like any other.
// Unsaid, the AI takes a sketch for a poor screen, or the marks for a part of the picture. The file's own name says which it is, the same from the
// phone and from the desktop; the words here tell the AI what that means.
const LINE = /^\[attached(?:\] (.+)| image path: (.+)\])$/gmu;
const NAME = /(?:^|[\\/-])(hand-(drawing|marks)(?:-\d{1,3})?\.png)$/u;

export interface HandDrawn { readonly name: string; readonly kind: 'drawing' | 'marks'; /** Which of the pictures of its message it is, from 1. */ readonly at: number }

/** What of the pictures named in a message was drawn by hand, in the order they stand there. */
export function handDrawn(text: string): readonly HandDrawn[] {
  const paths = [...new Set([...text.matchAll(LINE)].map((found) => (found[1] ?? found[2])!.trim()))].filter((path) => /\.(?:jpe?g|png|gif|webp|hei[cf])$/iu.test(path));
  return paths.flatMap((path, i) => { const found = NAME.exec(path); return found ? [{ name: found[1]!, kind: found[2] as HandDrawn['kind'], at: i + 1 }] : []; });
}

const which = (list: readonly HandDrawn[]): string => list.map((one) => `picture ${one.at}`).join(', ');

/** null: nothing here was drawn by hand. `answered`: the AI has already said what it understood. */
export function handDrawnNote(text: string, answered: boolean): string | null {
  const all = handDrawn(text), sheets = all.filter((one) => one.kind === 'drawing'), marks = all.filter((one) => one.kind === 'marks');
  if (!all.length) return null;
  return `(${[
    sheets.length ? `Drawn by hand by the person: a concept, not a screen that exists (${which(sheets)}${sheets.length > 1 ? `; ${sheets.length} pages, to be read in this order, whatever their numbers say` : ''}). A shape may stand for a thing, an arrow for what leads to what; written words count as they are written.` : '',
    marks.length ? `Marks by the person's own hand on a picture (${which(marks)}): the lines, circles, arrows and words on top are pointing and no part of the picture. Start from what they point at.` : '',
    answered ? '' : 'Begin your answer with one short line in the person\'s language that says what you understood of it. Before anything large is made from it (an app, a page, a document, a design, code) that line comes first; ask one question only when two readings would give different results.',
    sheets.length ? 'Only when the person asks for a clean or finished drawing of it: call «design_change» with drawing «new», «sketch» true and a short «name»; that tool then sees the sheet itself. In «detail» give what you understood.' : '',
  ].filter(Boolean).join(' ')})`;
}
