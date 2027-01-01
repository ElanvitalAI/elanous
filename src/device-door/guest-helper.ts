// A request for a person is only a fixed task and a place, never the guest's words.
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { parseDrinkOrder } from '../exec-requests/guest-drink.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { notYet, readCanDo } from './can-do.js';
import type { RawAsk, RawWork } from './what-it-sees.js';

const SAME_ORDER = 10_000; // not-policy: two presses are one order; the next guest at the same screen a moment later gets a drink of his own
const TWO_MINUTES = 120_000; // not-policy: duplicate requests from one screen within two minutes are one request
const tasks = {
  heat: '조금 덥다고 하세요', coat: '외투를 맡기고 싶어 하세요', chair: '의자가 필요하다고 하세요',
  water: '물이 필요하다고 하세요', taxi: '택시를 원하세요', help: '도움이 필요하다고 하세요',
} as const;
type Task = keyof typeof tasks;
// Match a request, not a sentence that merely mentions the object. Never repeat the sentence.
export function helperTask(text: string): Task | null {
  if (/(?:번역|통역|영어로|그려|적어|써\s*주|메일|보고서|커피|음료|주문)/u.test(text)) return null;
  if (/(?:덥(?:네|어|다|습|고|습니다)|더워|뜨거워)/u.test(text)) return 'heat';
  if (/(?:외투|코트|겉옷).{0,30}(?:맡|보관)/u.test(text)) return 'coat';
  if (/의자.{0,30}(?:더|필요|주|부탁)/u.test(text)) return 'chair';
  if (/(?:^|\s)물(?:을|이|도|\s).{0,30}(?:주|필요|부탁)/u.test(text)) return 'water';
  if (/택시.{0,30}(?:불러|잡아|주|부탁|필요|예약)/u.test(text)) return 'taxi';
  if (/(?:도와\s*주|도움.{0,20}(?:필요|주|부탁)|도우미.{0,20}(?:불러|주|부탁))/u.test(text)) return 'help';
  return null;
}
/** «drink:커피 두 잔»: which drink and how many, written with the few words we know ourselves. No machine is switched on: a person hears it, pours and brings it. */
const DRINK = 'drink:';
function drinkOf(text: string, place: string | undefined): string | null {
  const order = parseDrinkOrder(place && text.startsWith(`${place} `) ? text.slice(place.length) : text); // a button says the place first
  return order ? DRINK + order.description : null;
}
const want = (task: string): string => task.startsWith(DRINK) ? `${task.slice(DRINK.length)}을 원하세요. 가져다 드릴까요?` : `${tasks[task as Task]}. 가 볼까요?`;
const DRINK_LINE = { told: '도우미에게 전했어요. We told a helper.', yes: '도우미가 가져다 드려요. A helper is bringing it.', no: '지금은 가져다 드리기 어려워요. 옆에 있는 분께 말씀해 주세요. Please ask one of the hosts.' } as const;
interface Row { id: string; device: string; task: string; place: string; created: number; answer: number | null }
export function guestHelper(root: string, configDir = root) {
  const dir = join(root, 'device-door'), path = join(dir, 'guest-helper.sqlite');
  function db(create: boolean): Database | null {
    if (!create && !existsSync(path)) return null;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { closeSync(openSync(path, 'wx', 0o600)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    const d = new Database(path); d.exec('PRAGMA busy_timeout = 5000'); // wait-reason: another process may be committing the same request
    d.exec('CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, device TEXT NOT NULL, task TEXT NOT NULL, place TEXT NOT NULL, created INTEGER NOT NULL, answer INTEGER)');
    return d;
  }
  const read = (): Row[] => { const d = db(false); if (!d) return []; try { return d.query('SELECT * FROM requests ORDER BY created DESC').all() as Row[]; } finally { d.close(); } };
  return {
    start(text: string, device: string, name: string | undefined, now = Date.now()): string | null {
      const task = helperTask(text) ?? drinkOf(text, name); if (!task) return null;
      if (!device || !name) throw new Error('requesting device has no place');
      const place = redactSecretText(name).replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 40); if (!place) throw new Error('requesting device has no place');
      const d = db(true)!;
      try { return d.transaction(() => {
        const prior = d.query('SELECT id FROM requests WHERE device = ? AND task = ? AND created > ? AND created <= ? ORDER BY created DESC LIMIT 1').get(device, task, now - (task.startsWith(DRINK) ? SAME_ORDER : TWO_MINUTES), now) as { id: string } | null;
        if (prior) return prior.id;
        const id = `helper:${randomUUID()}`; d.query('INSERT INTO requests VALUES (?, ?, ?, ?, ?, NULL)').run(id, device, task, place, now); return id;
      }).immediate(); } finally { d.close(); }
    },
    work(): RawWork[] { return read().map((r) => ({ id: r.id, text: '도우미 요청', status: r.answer === null ? 'running' : 'done', start: r.created, summary: '', seats: [], roomLine: r.answer === null ? '도우미에게 전했어요' : r.answer === 1 ? '도우미가 가고 있어요' : '', helperLine: r.task.startsWith(DRINK) ? DRINK_LINE[r.answer === null ? 'told' : r.answer === 1 ? 'yes' : 'no'] : r.answer === null ? '도우미에게 전했어요' : r.answer === 1 ? '금방 갈게요' : notYet('조금 덥네요', readCanDo(configDir)) })); },
    asks(): RawAsk[] { return read().filter((r) => r.answer === null).map((r) => ({ key: r.id, title: `${r.place} 손님: ${want(r.task)}`, reversible: true, can: ['yes', 'no'], as: r.id, decideOnly: true })); },
    answer(id: string, yes: boolean): 'done' | 'gone' { const d = db(false); if (!d) return 'gone'; try { return d.query('UPDATE requests SET answer = ? WHERE id = ? AND answer IS NULL').run(yes ? 1 : 0, id).changes === 1 ? 'done' : 'gone'; } finally { d.close(); } },
  };
}
