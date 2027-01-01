// What a screen in a room full of people may say of a guest's request. Never the sentence itself before it was read.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUEST_BOOK_GRAPH, GUEST_BOOK_STEP, GUEST_BOOK_WAITS, NOT_SHOWN, publicWords } from './guest-book.js';
import { HOUSE_ANSWER, QUESTION, QUESTION_STEP } from './house-answer.js';
import { NOTHING_TO_TRANSLATE, TRANSLATION_GRAPH, TRANSLATION_STEP, TRANSLATION_WAITS, translationWish } from './guest-translation.js';
import { POSTERS_GRAPH, POSTERS_WAITS, postersWish, readPosters } from './guest-posters.js';
import { readToast, TOAST_GRAPH, TOAST_STEP, TOAST_WAITS, toastWish, type Toast } from './guest-toast.js';
import { GUEST_WORDS_GRAPH, WORDS_STEP, WORDS_WAIT } from './guest-words.js';
import { DRAWING_STEP, DRAWING_WAITS, drawingsFolder, drawingWish, GUEST_DRAWING_GRAPH, NOT_DRAWN, NOTHING_TO_DRAW, readDrawing } from './guest-drawing.js';

export interface OnTheWall { /** The graph it speaks of; a request may hold other work beside it. */ readonly graph?: string; readonly text: string; readonly said: string; /** What the worker is seen doing. */ readonly step: string; /** '' = on its way. */ readonly picture?: string; /** One sentence in two languages. */ readonly pair?: readonly [string, string]; /** What many have written so far, and the line that closes it. */ readonly toast?: Toast; readonly posters?: readonly string[] }
/** The deeds a guest may ask for in one sentence; what they answer was checked before it is kept. */
export const GUEST_DEEDS: readonly string[] = [GUEST_BOOK_GRAPH, POSTERS_GRAPH, TOAST_GRAPH, TRANSLATION_GRAPH, GUEST_DRAWING_GRAPH, GUEST_WORDS_GRAPH];
/** null = an ordinary request, shown as the person allowed it for this device. */
export function onTheWall(w: { readonly text: string; readonly status: string; readonly summary: string; readonly seats: readonly { readonly graphId: string; readonly runId: string }[] }, now: { readonly root: string; readonly written?: string }): OnTheWall | null {
  const graphs = w.seats.map((s) => s.graphId), book = publicWords({ ...w, graphs }), alone = new Set(graphs).size < 2;
  if (graphs.includes(POSTERS_GRAPH) || (graphs.length === 0 && postersWish(w.text))) {
    const posters = w.status === 'failed' ? [] : readPosters(now.root, w.seats.find((s) => s.graphId === POSTERS_GRAPH)?.runId ?? '');
    return { graph: POSTERS_GRAPH, text: POSTERS_WAITS, said: POSTERS_WAITS, step: '함께 그리고 있어요', ...(posters.length ? { posters } : {}) };
  }
  if (book !== null) return { text: book, said: GUEST_BOOK_WAITS, step: GUEST_BOOK_STEP };
  if (alone && graphs[0] === HOUSE_ANSWER) return { graph: HOUSE_ANSWER, text: QUESTION, said: QUESTION, step: QUESTION_STEP };
  if (graphs.includes(TOAST_GRAPH) || (graphs.length === 0 && toastWish(w.text))) {
    const toast = readToast(now.root, w.seats.find((s) => s.graphId === TOAST_GRAPH)?.runId ?? ''), open = w.status === 'planning' || w.status === 'running' || w.status === 'done';
    return { graph: TOAST_GRAPH, text: TOAST_WAITS, said: TOAST_WAITS, step: TOAST_STEP, ...(open ? { toast } : {}) };
  }
  if (graphs.includes(TRANSLATION_GRAPH) || (graphs.length === 0 && translationWish(w.text))) {
    const [ko = '', en = ''] = alone && w.status === 'done' && w.summary !== NOT_SHOWN && w.summary !== NOTHING_TO_TRANSLATE ? w.summary.split('\n') : [];
    return { graph: TRANSLATION_GRAPH, text: TRANSLATION_WAITS, said: TRANSLATION_WAITS, step: TRANSLATION_STEP, ...(ko && en ? { pair: [ko, en] as const } : {}) };
  }
  if (graphs.includes(GUEST_WORDS_GRAPH)) return { graph: GUEST_WORDS_GRAPH, text: alone && w.status === 'done' && w.summary && w.summary !== NOT_SHOWN ? w.summary : WORDS_WAIT, said: WORDS_WAIT, step: WORDS_STEP };
  if (!graphs.includes(GUEST_DRAWING_GRAPH) && !(graphs.length === 0 && drawingWish(w.text))) return null;
  const wait: OnTheWall = { graph: GUEST_DRAWING_GRAPH, text: DRAWING_WAITS, said: DRAWING_WAITS, step: DRAWING_STEP };
  if (w.status === 'running' && now.written) {
    const far = readDrawing(w.text, now.written);
    if (far.subject) return { graph: GUEST_DRAWING_GRAPH, text: far.subject, said: far.subject, step: DRAWING_STEP, picture: far.picture ?? '' };
  }
  if (w.status === 'planning' || w.status === 'running') return { ...wait, picture: '' };
  if (w.status !== 'done' || !w.summary || w.summary === NOT_DRAWN || w.summary === NOTHING_TO_DRAW) return wait;
  const run = w.seats.find((s) => s.graphId === GUEST_DRAWING_GRAPH)?.runId ?? '';
  let picture: string | undefined;
  try { picture = readFileSync(join(drawingsFolder(now.root), `${run.replace(/[^\w-]/gu, '')}.svg`), 'utf8'); } catch { /* the words still stand */ }
  const name = alone ? w.summary : DRAWING_WAITS; // beside other work the summary is not the name of the picture
  return { graph: GUEST_DRAWING_GRAPH, text: name, said: name, step: DRAWING_STEP, ...(picture ? { picture } : {}) };
}
