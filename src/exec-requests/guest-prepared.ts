// A guest asked for a toast or left a line, and no AI answers. He is not sent away: there is a toast written beforehand, and a line for the guest book goes to
// the host. Both say what they are. Words that nobody has read stay off every screen of the room: only the host sees them, and his yes puts them on the wall.
import { GUEST_BOOK_GRAPH, keepLine, NOT_SHOWN, REACH } from './guest-book.js';
import { GUEST_NO_ANSWER, NO_ANSWER } from './ask-model.js';
import { NO_WORDS_ONLY_BRAIN } from '../llm/words-only.js';
import type { ExecRequest, ExecRequestStore } from './store.js';

const TOASTS = ['처음 만난 오늘 밤을 위해, 다 함께 잔을 들어요.', '문을 열고 와 준 한 사람 한 사람을 위해, 다 함께 잔을 들어요.', '오늘 나눈 웃음이 내일도 이어지도록, 다 함께 잔을 들어요.'] as const;
/** Another one in the next hour. It names nobody and claims no writers. */
export const preparedToast = (now = new Date()): string => `${TOASTS[now.getHours() % TOASTS.length]!} (미리 써 둔 건배사예요)`;

/** On every screen until the host has read the line. No word of the guest stands in it. */
export const HELD = '잘 받았어요. 진행하는 분이 읽고 방명록에 올릴게요. (미리 써 둔 답이에요) Thank you, a host reads it first.';
const LINE_MOST = 80; // not-policy: as in the guest book, one line that is read from across a room
const clean = (text: string): string => text.replace(/\s+/gu, ' ').replace(/^[\s"'«“‘,:]+|[\s"'»”’,:]+$/gu, '').trim();
/** The words a guest wants to leave, found without an AI; '' when the sentence is not that plain. The host reads them in any case. */
export function bookWords(text: string): string {
  const flat = text.replace(/\s+/gu, ' ').trim(), ko = flat.indexOf('방명록에');
  let words = '';
  if (ko >= 0) {
    const said = (part: string): string => clean(part.replace(/(?:["'»”’]\s*)?(?:\s하고|이?라고|(?<=다)고)\s*$/u, ''));
    const front = said(flat.slice(0, ko)), back = said(flat.slice(ko + 4).replace(/(?:남겨|적어|써|올려)\s*(?:주|줘|줄|둬).*$/u, ''));
    words = front && back ? '' : front || back;
  } else words = clean(/\b(?:write|leave|put|add)\s+(.+?)\s+(?:in|on|to|into)\s+(?:the|your)\s+guest\s?book/iu.exec(flat)?.[1] ?? '');
  return words && [...words].length <= LINE_MOST && !REACH.test(words) ? words : '';
}

const SILENT = [GUEST_NO_ANSWER, NO_ANSWER, NO_WORDS_ONLY_BRAIN];
/** A guest's line that no AI could read: it waits for the host instead of failing. */
export function holdForHost(item: ExecRequest): void {
  const seat = item.seats[0], words = item.guest && item.seats.length === 1 && seat?.graphId === GUEST_BOOK_GRAPH && seat.status === 'failed' && SILENT.some((why) => seat.reason?.includes(why)) ? bookWords(item.text) : '';
  if (!words || !seat) return;
  seat.status = 'done'; delete seat.reason; item.status = 'done'; item.summary = HELD; item.held = words;
}

/** The host has read it. Said once: a second answer finds nothing. */
export function answerHeld(store: Pick<ExecRequestStore, 'get' | 'save'>, root: string, id: string, yes: boolean): 'done' | 'gone' {
  const item = store.get(id), words = item?.held; if (!item || !words) return 'gone';
  if (yes) keepLine(root, item.seats[0]?.runId ?? item.id, words);
  delete item.held; item.summary = yes ? words : NOT_SHOWN; store.save(item);
  return 'done';
}
