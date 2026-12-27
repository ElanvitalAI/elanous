// WORK-PART-CHAT — a person says «예약도 받게 해 줘» and the page of this chat gets the ready part (parts.ts). The AI fills in names,
// items, times and words through the PagePart tool; it writes no server. What the turn made is shown by the chat itself: the block
// ```elanous-work <id>``` is added here after the turn, so it does not depend on what the model writes.
import { createHash } from 'node:crypto';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import type { BookingPart, DayName, Part, PartField } from './parts.js';
import { DAYS } from './parts.js';
import { isWholePage, putPart, readWork, workOfPage, WORK_ID, type Work } from './works.js';

const field = { type: 'object', additionalProperties: false, required: ['id', 'label', 'type', 'required'], properties: {
  id: { type: 'string', description: 'lower-case letters, digits and «-»' }, label: { type: 'string' },
  type: { type: 'string', enum: ['text', 'phone', 'email', 'long'] }, required: { type: 'boolean' } } };

export const pagePartTool: LLMToolSpec = {
  name: 'PagePart',
  description: 'Makes a page of this chat really take bookings (kind «booking»: a service, a day and a time) or requests (kind «request»: sign-ups, inquiries, contact messages). '
    + 'Elanous saves what visitors send, never gives one time to two people, and shows the list to the owner only. Use it EVERY time a page or an app is asked to take bookings, sign-ups, inquiries or messages from people; '
    + 'never write a server, a database, a form or a list for that yourself, and never use app_build for it. Without `html` it changes the last page of this chat. When there is no page yet, or a new one is asked for, give the whole new page as `html` '
    + '(<!doctype html> to </html>, everything inside it, no booking form in it: the part is placed for you) and do not also write it in your answer. '
    + 'Take services, prices, hours and words from what the person said and from the page. Do not ask first: what you leave out gets a usual value, and the answer names it, so say it in one line and offer to change it. '
    + 'Call it again with the changed values to change the part; what visitors already sent stays. It takes no payment, password, card or identity number.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['kind', 'title'],
    properties: {
      kind: { type: 'string', enum: ['booking', 'request'] },
      title: { type: 'string', description: 'Heading over the part, in the language of the page, for example «예약» or «모임 신청»' },
      html: { type: 'string', description: 'The whole page, only when this chat has none yet or a new one is asked for' },
      services: { type: 'array', description: 'booking: what can be booked', items: { type: 'object', additionalProperties: false, required: ['name', 'minutes'], properties: { name: { type: 'string' }, minutes: { type: 'integer' }, note: { type: 'string', description: 'for example the price in words' } } } },
      hours: { type: 'object', description: 'booking: opening times by day (sun mon tue wed thu fri sat), each a list of [from, to], for example {"tue":[["10:00","13:00"],["14:00","20:00"]]}; a day left out is closed' },
      slotMinutes: { type: 'integer', description: 'booking: a start is possible every so many minutes (default 30)' },
      atTheSameTime: { type: 'integer', description: 'booking: how many bookings one time can take, for example two chairs = 2 (default 1)' },
      closedDates: { type: 'array', items: { type: 'string' }, description: 'booking: days off, YYYY-MM-DD' },
      daysAhead: { type: 'integer', description: 'booking: how far ahead (default 30)' },
      capacity: { type: 'integer', description: 'request: closes when so many are in (leave out = no limit)' },
      closesAt: { type: 'string', description: 'request: last moment, with its zone, for example 2027-01-10T18:00+09:00' },
      timezone: { type: 'string', description: 'for example Asia/Seoul (default: this computer’s)' },
      fields: { type: 'array', items: field, description: 'What a visitor writes (default: name and phone number, and for an inquiry the message)' },
    },
  },
};

const isRow = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown, otherwise: number): number => typeof v === 'number' ? v : otherwise;

/** The id comes from the name, so a booking already made never reads as another service after the list was changed. */
function serviceIds(names: readonly unknown[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const id = `s-${createHash('sha256').update(String(name).trim()).digest('hex').slice(0, 10)}`;
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return n === 1 ? id : `${id}-${n}`;
  });
}

/** What the model gave, made whole. `assumed` = what nobody said and we filled in. */
export function wantedPart(args: Record<string, unknown>, korean: boolean, zone: string): { part: Record<string, unknown>; assumed: string[] } {
  const assumed: string[] = [];
  const say = (ko: string, en: string): void => { assumed.push(korean ? ko : en); };
  const usual: PartField[] = [
    { id: 'name', label: korean ? '이름' : 'Name', type: 'text', required: true, max: 40 },
    { id: 'phone', label: korean ? '전화번호' : 'Phone number', type: 'phone', required: true, max: 30 },
    ...(args.kind === 'request' ? [{ id: 'message', label: korean ? '남길 말' : 'Message', type: 'long' as const, required: false, max: 1_000 }] : []),
  ];
  const given = Array.isArray(args.fields) ? args.fields.filter(isRow) : [];
  const fields = given.length ? given.map((f) => ({ ...f, max: f.type === 'long' ? 1_000 : 100 })) : usual;
  const common = { kind: args.kind, title: args.title, timezone: typeof args.timezone === 'string' ? args.timezone : zone, fields, maxOpenPerVisitor: 3 };
  if (args.kind === 'request') return { part: { ...common, opensAt: null, closesAt: typeof args.closesAt === 'string' ? args.closesAt : null, capacity: typeof args.capacity === 'number' ? args.capacity : null }, assumed };
  const slotMinutes = count(args.slotMinutes, 30);
  let services = Array.isArray(args.services) ? args.services.filter(isRow) : [];
  if (!services.length) { services = [{ name: korean ? '예약' : 'Booking', minutes: 60 }]; say('한 번에 1시간', 'one hour each'); }
  const hours = isRow(args.hours) ? args.hours : {};
  let days = Object.fromEntries(DAYS.map((d) => [d, Array.isArray(hours[d]) ? hours[d] : []])) as Record<DayName, unknown[]>;
  if (!DAYS.some((d) => days[d].length)) {
    days = Object.fromEntries(DAYS.map((d) => [d, d === 'sun' ? [] : [['10:00', '19:00']]])) as Record<DayName, unknown[]>;
    say('월요일부터 토요일, 10시부터 19시까지', 'Monday to Saturday, 10:00 to 19:00');
  }
  const ids = serviceIds(services.map((s) => s.name));
  const longest = Math.max(slotMinutes, ...services.map((s) => count(s.minutes, 0)));
  return { part: { ...common, slotMinutes, hours: days, closedDates: Array.isArray(args.closedDates) ? args.closedDates : [], daysAhead: count(args.daysAhead, 30), minMinutesAhead: 60,
    resources: Array.from({ length: Math.min(20, Math.max(1, Math.trunc(count(args.atTheSameTime, 1)))) }, (_, i) => `r${i + 1}`),
    maxSlots: Math.ceil(longest / Math.max(1, slotMinutes)),
    services: services.map((s, i) => ({ id: ids[i], name: s.name, minutes: s.minutes, ...(typeof s.note === 'string' && s.note.trim() ? { note: s.note } : {}) })) }, assumed };
}

/** The page this chat is about: the last whole page an answer drew, or the work a later answer showed. */
export type ChatPage = { readonly work: string } | { readonly html: string };
const BLOCK = /^[ \t]*(`{3,}|~{3,})(elanous-work|html-page)[^\n]*\n([\s\S]*?)\n?^[ \t]*\1[ \t]*$/gmu;
export function pageOfChat(messages: readonly { readonly role: string; readonly content: unknown }[]): ChatPage | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const { role, content } = messages[i]!;
    if (role !== 'assistant') continue;
    const text = typeof content === 'string' ? content
      : Array.isArray(content) ? content.map((b) => (isRow(b) && typeof b.text === 'string' ? b.text : '')).join('\n') : '';
    for (const [, , kind, body = ''] of [...text.matchAll(BLOCK)].reverse()) {
      if (kind === 'elanous-work' && WORK_ID.test(body.trim())) return { work: body.trim() };
      if (kind === 'html-page' && isWholePage(body)) return { html: body };
    }
  }
  return null;
}

export type PagePartResult = { readonly output: string; readonly workId?: string };

export async function dispatchPagePart(args: Record<string, unknown>, deps: { readonly root: string; readonly page: () => ChatPage | null; readonly zone?: string }): Promise<PagePartResult> {
  if (args.kind !== 'booking' && args.kind !== 'request') return { output: 'kind must be «booking» or «request».' };
  let work: Work | null;
  if (typeof args.html === 'string' && args.html.trim()) {
    if (!isWholePage(args.html.trim())) return { output: 'html must be one whole page from <!doctype html> to </html>. Nothing was changed.' };
    work = workOfPage(deps.root, args.html.trim());
  } else {
    const page = deps.page();
    if (!page) return { output: 'This chat has no page yet. Write the whole page and give it as `html`.' };
    work = 'work' in page ? readWork(deps.root, page.work) : workOfPage(deps.root, page.html);
  }
  if (!work) return { output: 'The page of this chat is not on this computer any more. Write the whole page again and give it as `html`.' };
  const korean = /[가-힣]/u.test(`${String(args.title)} ${work.meta.title}`);
  const { part, assumed } = wantedPart(args, korean, deps.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const done = await putPart(deps.root, work.meta.id, part);
  if (!done.ok) return { output: `Nothing was changed. Repair this and call PagePart again:\n${done.problems.map((p) => `- ${p}`).join('\n')}` };
  const put = done.work.parts.find((p) => p.kind === args.kind)!;
  return { workId: work.meta.id, output: `Done. The page with «${put.title}» is shown under your answer by the chat itself: do not write the page, code, a folder or an address. `
    + `Say in one or two short sentences what it takes now (${told(put)})${assumed.length ? `, and that you chose this because it was not said: ${assumed.join('; ')}` : ''}. `
    + 'Then say that a try in the page appears in the owner’s list under it, and that it takes visitors after it is published.' };
}

function told(part: Part): string {
  return part.kind === 'request' ? part.fields.map((f) => f.label).join(', ') : (part as BookingPart).services.map((s) => `${s.name} ${s.minutes} min`).join(', ');
}

interface TurnLike {
  sessionId: string; isAborted(): boolean; push(chunk: string): Promise<void>;
  pushToolResult(call: { id: string; name: string; result: unknown }): Promise<void>;
}

/** After the turn the chat gets the block that shows the page with its part, whatever the model wrote. */
export function withWorkShown<T extends TurnLike>(run: (turn: T) => Promise<void>, keep?: (sessionId: string, text: string) => void): (turn: T) => Promise<void> {
  return async (turn) => {
    let id: string | null = null;
    await run(Object.assign(Object.create(turn) as T, {
      push: (chunk: string) => turn.push(chunk),
      pushToolResult: (call: Parameters<TurnLike['pushToolResult']>[0]) => {
        if (call.name === pagePartTool.name) id = workIdOf(call.result) ?? id;
        return turn.pushToolResult(call);
      },
    }));
    if (!id || turn.isAborted()) return;
    const text = `\`\`\`elanous-work\n${id}\n\`\`\``;
    await turn.push(`\n\n${text}\n`);
    keep?.(turn.sessionId, text);
  };
}

function workIdOf(result: unknown): string | null {
  let value = result;
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return null; } }
  return isRow(value) && typeof value.workId === 'string' && WORK_ID.test(value.workId) ? value.workId : null;
}
