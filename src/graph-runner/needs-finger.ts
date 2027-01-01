// PHONE-YES-NEEDS-THE-FINGER — a page opened on a phone cannot ask who holds it; Elanous on the phone can, and says that it did. Without that, a phone may say no
// to everything and yes only to what can be taken back. Money, secrets, sending and deletion are answered in the app or on the computer. This is decided here, by the
// server: the page only says it nicely.
import { dangerKind } from './approval-grade.js';
import { loadApprovalGradePolicy } from './approval-grade-policy.js';

const KINDS = ['payment', 'secrets', 'send', 'deletion'], OF_A_COMMAND = ['payment', 'deletion'];
/** Do these words speak of it? Without the list of words the answer is yes. */
function speaks(kinds: readonly string[], ...texts: Array<string | undefined>): boolean {
  const policy = loadApprovalGradePolicy();
  return !policy || !!dangerKind({ ...policy, words: Object.fromEntries(kinds.map((kind) => [kind, policy.words[kind] ?? []])) }, ...texts);
}
export const wordsNeedFinger = (...texts: Array<string | undefined>): boolean => speaks(KINDS, ...texts);

/** The command an agent wants to run in its terminal. */
export const commandNeedsFinger = (command: string): boolean => speaks(OF_A_COMMAND, command);

/** A tool that asks before it runs. Its name, the command and the button say what it does; what a file or a page holds says nothing about that. */
export function toolNeedsFinger(name: string, args?: Readonly<Record<string, unknown>>): boolean {
  const page = args?.browserConfirmation as { kind?: unknown; button?: unknown; credit?: unknown; fields?: unknown } | undefined;
  if (page && typeof page === 'object') return !!page.credit || page.kind === 'saved-sign-in' || page.kind === 'file-upload'
    || (Array.isArray(page.fields) && page.fields.some((field) => (field as { password?: unknown } | null)?.password === true)) || wordsNeedFinger(name, typeof page.button === 'string' ? page.button : undefined);
  const command = args?.command ?? args?.cmd;
  return wordsNeedFinger(name) || (command !== undefined && commandNeedsFinger(typeof command === 'string' ? command : JSON.stringify(command)));
}

const APP = /CFNetwork\/|okhttp\/|\b(iOS|iPadOS|watchOS)\b/i;
/** Does this answer come from a phone or a tablet where nobody was asked for the finger? A page there cannot ask, whatever it says; a tablet that calls
 *  itself a computer is told apart by the page (`on`). The app says `owner: 'checked'` after the phone has confirmed its person; an app that does not say so
 *  did not ask. This is the word of the signed-in app and no proof. */
export function withoutFinger(req: Request, body?: unknown): boolean {
  const agent = req.headers.get('user-agent') ?? '', said = (body ?? {}) as { on?: unknown; owner?: unknown };
  if (said.on === 'phone' || (/^Mozilla\//.test(agent) && /iPhone|iPad|iPod|Android|Mobile/i.test(agent))) return true;
  return APP.test(agent) && said.owner !== 'checked';
}
export const FINGER_NEEDED = { error: 'finger-needed', message: 'This cannot be undone. Answer in Elanous on the phone, which asks for your finger or code, or on the computer.' } as const;
/** The card does not say which choice is the refusal, so a no is asked for as well. */
export const FINGER_NEEDED_BOTH_WAYS = { error: 'finger-needed-both-ways', message: 'This question does not say which answer is the no, so a no needs to be confirmed too. Answer in Elanous on the phone or on the computer.' } as const;
/** The refusal, for who asked. An app shows what stands in `error` as it is, and up to build 4 it reads every 403 as «connect this phone again», which would
 *  send its person the wrong way; so an app gets the sentence there, under another number, and the name of the refusal in `code`. */
export const fingerNeeded = (req: Request, bothWays = false): Response => APP.test(req.headers.get('user-agent') ?? '')
  ? Response.json({ error: `${bothWays ? '거절도 확인이 필요한 질문이에요' : '되돌릴 수 없는 일이라 이 앱에서는 허락할 수 없어요'}. 앱을 새 판으로 바꾸거나 컴퓨터에서 답해 주세요.`, code: FINGER_NEEDED.error }, { status: 422 })
  : Response.json(bothWays ? FINGER_NEEDED_BOTH_WAYS : FINGER_NEEDED, { status: 403 });
