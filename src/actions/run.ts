/**
 * PHONE-ACTIONS-ONE-LIST — the one door every button goes through: `run(action, with)`. What only looks, keeps, opens or asks an AI is done at once and
 * answers in one short line. What sends, pays, deletes or reads a secret starts nothing: it becomes the ordinary question of an approval (asked.ts).
 */
import { randomUUID } from 'node:crypto';
import { debug } from '../debug/log.js';
import { runCoreTurn } from '../core-turn/run-core-turn.js';
import { withoutSecrets } from '../share/shared-thing.js';
import type { ActionAsks } from './asked.js';
import { asksFirst, forShared, readActions, type Action, type ActionFolders } from './list.js';
import { ownScripts, pressScript, scriptNeeds, wasAllowed } from './own-run.js';
import type { ScriptReview } from './own-scripts.js';
import { readNextMeeting, type NextMeetingRow } from './next-meeting.js';

export type Lang = 'ko' | 'en';
export interface Given { readonly text?: string; readonly link?: string; readonly values?: Readonly<Record<string, string>> }
export interface ActionHands {
  /** Another door of this computer, with the credential of who pressed. */
  readonly inside: (path: string, body: unknown) => Promise<Response>;
  /** How many questions wait for the person, and how much work runs for them. */
  readonly waits: () => number;
  readonly runs: () => number;
  readonly asks: ActionAsks;
}
export interface Done { readonly status: number; readonly body: { readonly ok?: true; /** One short line for a notice, a widget or a voice. */ readonly said?: string; /** The full transformed text. */ readonly text?: string; /** A screen of this app. */ readonly open?: string; readonly present?: boolean; readonly meeting?: NextMeetingRow; readonly error?: string; readonly ask?: unknown } }

const TEXT_MAX = 8000; // not-policy: a text for a button; what is longer is a file
const SAME_MS = 5000; // not-policy: a second tap of the same finger
const REMEMBERED = 500; // not-policy: a bound on memory
const ONCE = /^[A-Za-z0-9_-]{8,80}$/;

const no = (status: number, error: string, said?: string): Done => ({ status, body: { error, ...(said ? { said } : {}) } });
const NOT_NOW = { ko: '지금은 하지 못했어요. 다시 눌러 주세요', en: 'That did not work. Please press again' };

/** What came with the press: words and one web address, and nothing else. An address loses the keys it carries. */
function givenOf(raw: unknown): Given | 'bad-with' | 'too-long' {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some((name) => name !== 'text' && name !== 'link' && name !== 'values')) return 'bad-with';
  const { text = '', link = '', values } = raw as { text?: unknown; link?: unknown; values?: unknown };
  if (typeof text !== 'string' || typeof link !== 'string' || (values !== undefined && (typeof values !== 'object' || values === null || Array.isArray(values)))) return 'bad-with';
  if (text.length > TEXT_MAX || link.length > TEXT_MAX) return 'too-long';
  const valueEntries = values === undefined ? [] : Object.entries(values);
  if (valueEntries.some(([name, value]) => !/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(name) || typeof value !== 'string')) return 'bad-with';
  if (valueEntries.some(([, value]) => (value as string).length > TEXT_MAX)) return 'too-long';
  const url = link.trim() ? withoutSecrets(link)?.url : undefined;
  if (link.trim() && !url) return 'bad-with';
  return { ...(text.trim() ? { text: text.trim() } : {}), ...(url ? { link: url } : {}), ...(values ? { values: { ...values as Record<string, string> } } : {}) };
}

async function ask({ inside }: ActionHands, { text, link }: Given, lang: Lang): Promise<Done> {
  if (!text) return no(400, 'needs-text', lang === 'ko' ? '물어볼 말을 적어 주세요' : 'Write what you want to ask');
  // The door of the share sheet begins the turn and answers when it runs. It rings the phone that asked once the answer is there.
  const res = await inside('/v1/share', { key: randomUUID(), said: text, ring: true, ...(link ? { to: { kind: 'new' }, things: [{ kind: 'page', title: new URL(link).hostname, url: link }] } : { to: { kind: 'chat', id: randomUUID() }, things: [] }) });
  const got = await res.json().catch(() => null) as { id?: unknown; rings?: unknown } | null;
  if (!res.ok || typeof got?.id !== 'string') return no(502, 'not-asked', NOT_NOW[lang]);
  const said = lang === 'ko' ? (got.rings ? '물어봤어요. 답이 오면 알려 드려요' : '새 대화에서 물어봤어요') : got.rings ? 'Asked. You will hear when the answer is there' : 'Asked in a new chat';
  return { status: 200, body: { ok: true, said, open: `/app/chat/?session=${encodeURIComponent(got.id)}` } };
}
async function transform(instruction: string, given: Given, lang: Lang): Promise<Done> {
  const text = given.text ?? given.link;
  if (!text) return no(400, 'needs-text', lang === 'ko' ? '글을 적어 주세요' : 'Write some text');
  const result = await runCoreTurn({
    sessionId: randomUUID(), turnOrigin: 'machine', messages: [{ role: 'system', content: instruction }, { role: 'user', content: text }],
    tools: [], dispatchTool: async () => ({ error: 'No tools are available.' }), signal: AbortSignal.timeout(120_000), // wait-reason: a stalled model must release the input
  });
  if (result.stopReason !== 'end_turn') return no(502, 'failed', NOT_NOW[lang]);
  if (!result.finalText?.trim()) return no(502, 'empty-answer', NOT_NOW[lang]);
  return { status: 200, body: { ok: true, said: '', text: result.finalText } };
}
async function keep({ inside }: ActionHands, { text, link }: Given, lang: Lang): Promise<Done> {
  if (!text && !link) return no(400, 'needs-text-or-link', lang === 'ko' ? '넣을 글이나 링크가 없어요' : 'There is no text or link to keep');
  const res = await inside('/v1/saved', { ...(link ? { address: link, ...(text ? { quote: text } : {}) } : { text }), door: 'action' });
  const got = await res.json().catch(() => null) as { again?: unknown } | null;
  if (!res.ok || !got) return no(res.status === 507 ? 507 : 502, 'not-kept', res.status !== 507 ? NOT_NOW[lang] : lang === 'ko' ? '갈무리에 자리가 없어요' : 'There is no room in Saved');
  return { status: 200, body: { ok: true, said: got.again === true ? (lang === 'ko' ? '이미 갈무리에 있어요' : 'It is in Saved already') : lang === 'ko' ? '갈무리에 넣었어요' : 'Kept in Saved' } };
}
function status({ waits, runs }: ActionHands, lang: Lang): Done {
  const w = waits(), r = runs();
  return { status: 200, body: { ok: true, said: lang === 'ko' ? `기다리는 물음 ${w}개 · 하는 일 ${r}개` : `${w} waiting for you · ${r} running` } };
}

/** What was pressed a moment ago, by the number the button gave it and by what it was. The same press gets the same answer. */
const pressed = new Map<string, { readonly at: number; readonly answer: Promise<Done> }>();

export async function runAction(
  input: unknown,
  hands: ActionHands,
  o: { readonly lang: Lang; readonly folders?: ActionFolders; readonly now?: () => number; /** An event is not a second tap; it may only start an action that is harmless at lookup. */ readonly harmlessEvent?: boolean; readonly timeZone?: string },
): Promise<Done> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((key) => key !== 'action' && key !== 'with' && key !== 'once')) return no(400, 'bad-action');
  const { action: id, with: raw, once } = input as { action?: unknown; with?: unknown; once?: unknown };
  if (typeof id !== 'string' || (once !== undefined && (typeof once !== 'string' || !ONCE.test(once)))) return no(400, 'bad-action');
  const now = (o.now ?? Date.now)(), again = once === undefined ? undefined : pressed.get(`once:${once}`);
  if (again) return again.answer;
  const given = givenOf(raw), action = readActions(o.folders).actions.find((one) => one.id === id && !forShared(one));
  // A script of the person: only a press starts it, never an event.
  const script = action || o.harmlessEvent ? undefined : ownScripts(o.folders).find((one) => one.id === id);
  if (!action && !script && !o.harmlessEvent && wasAllowed(id, o.folders)) return no(409, 'changed', o.lang === 'ko' ? '스크립트가 바뀌었어요. 컴퓨터에서 다시 확인해 주세요' : 'The script changed. Please review it again on the computer');
  if (!action && !script) return no(404, 'unknown-action', o.lang === 'ko' ? '없는 행동이에요' : 'There is no such action');
  if (typeof given === 'string') return no(given === 'too-long' ? 413 : 400, given);
  if (o.harmlessEvent && action && asksFirst(action.kind)) return no(409, 'needs-yes');
  const press = `press:${JSON.stringify([id, given, script?.digest])}`, before = pressed.get(press);
  // A second tap within seconds is one press, whatever number it has. A look is made anew: it changes nothing, and an old number would be wrong.
  const answer = !o.harmlessEvent && before && (!action || (!asksFirst(action.kind) && action.kind !== 'look')) && now - before.at < SAME_MS ? before.answer : (action ? begin(action, given, hands, o.lang, o.now, o.timeZone) : beginScript(script!, given, hands, o.lang, o.folders));
  const names = [...((!action || !asksFirst(action.kind)) && answer !== before?.answer ? [press] : []), ...(once === undefined ? [] : [`once:${once}`])];
  for (const name of names) { pressed.delete(name); pressed.set(name, { at: now, answer }); }
  while (pressed.size > REMEMBERED) pressed.delete(pressed.keys().next().value!);
  const done = await answer;
  // What was refused or failed may be pressed again. A question that was made is an answer.
  if (done.status !== 200 && done.body.error !== 'needs-yes') for (const name of names) if (pressed.get(name)?.answer === answer) pressed.delete(name);
  return done;
}
/** The finger first, except where its owner allowed one press at the computer. */
async function beginScript(script: ScriptReview, given: Given, hands: ActionHands, lang: Lang, folders?: ActionFolders): Promise<Done> {
  try { return script.asks === false ? await pressScript(script, given, lang, { folders }) : scriptNeeds(script, given, lang) ?? await hands.asks.askScript(script, given, lang); }
  catch (error) { debug.log('actions', 'failed', { action: script.id, error: error instanceof Error ? error.name : 'unknown' }, { level: 'warn' }); return no(502, 'failed', NOT_NOW[lang]); }
}

async function begin(action: Action, given: Given, hands: ActionHands, lang: Lang, now?: () => number, timeZone?: string): Promise<Done> {
  const { run } = action;
  let done: Done;
  try {
    done = asksFirst(action.kind) ? await hands.asks.ask(action, given, lang)
      : 'open' in run ? { status: 200, body: { ok: true, said: action.title[lang], open: run.open } }
      : 'work' in run || 'call' in run ? no(409, 'needs-yes') // the list lets no such file in
      : 'transform' in run ? await transform(run.transform[lang], given, lang)
      : run.do === 'ask' ? await ask(hands, given, lang) : run.do === 'keep' ? await keep(hands, given, lang) : run.do === 'next-meeting' ? await readNextMeeting({ lang, now, timeZone }) : status(hands, lang);
  } catch (error) { debug.log('actions', 'failed', { action: action.id, error: error instanceof Error ? error.name : 'unknown' }, { level: 'warn' }); done = no(502, 'failed', NOT_NOW[lang]); }
  debug.log('actions', 'pressed', { action: action.id, kind: action.kind, status: done.status, chars: given.text?.length ?? 0, link: !!given.link });
  return done;
}
