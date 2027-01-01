// ROOMS-SENTENCE-BECOMES-AUTOMATION (내부 문서 `ELANOUS-ROOMS` §8-4) — a bot in the owner's own room answers «every Monday at 9»
// with a proposal. The proposal is judged by the one schedule door (`proposeSchedule`) and drawn by the chat's own card.
// Nothing is set here: the person's press on the card sets it, in the same ledger as every other Automation.
import { chatClockJobs } from '../domains/chat-clock.js';
import { openSchedulesDb } from '../domains/schedule-registry.js';
import { proposeSchedule } from '../domains/chat-schedule.js';
import type { ScheduleProposal } from '../domains/chat-schedule-types.js';

/** The one space where the caller and the bots' owner are the same person (rooms-nexus: this computer's owner). */
export const OWN_SPACE = 'personal:owner';
const FENCE = '```elanous-schedule';

/** The conversation of an Automation that lives in a room: which room, and which bot does it. */
export const roomConversation = (roomId: string, agent: string): string => `room:${roomId}:${agent}`;
export function roomOfConversation(id: string | null | undefined): { readonly room: string; readonly agent: `bot:${string}` } | undefined {
  const m = /^room:([\w-]+):(bot:[A-Za-z0-9_.-]+)$/.exec(id ?? '');
  return m ? { room: m[1]!, agent: m[2] as `bot:${string}` } : undefined;
}

export const SCHEDULE_IN_ROOM = [
  'One thing you can prepare: work that repeats. Only when the person asks in this line for something at a repeated time, end your answer with exactly one block:',
  `${FENCE}\n{"title":"<short name in the person's language>","text":"<what you will do each time, complete in itself, in the person's language>","rule":"<minute hour * * day>"}\n\`\`\``,
  'The rule is every day (day = *) or one day of the week (0 = Sunday to 6 = Saturday), from 06:00 to 22:59. "Monday at 9" is 0 9 * * 1. For anything else (several days, once, every hour) say what is possible and write no block. If the time is missing, ask for it and write no block.',
  'The block becomes a card. Nothing is set until the person presses it, so say that it is ready to be set, never that it is set. In that work you will again only write in this room: do not promise to look at the web, files or mail.',
].join('\n');

/** The words of an answer without its schedule block, and the proposal of that block. */
export function takeSchedule(answer: string, conversation: string, now = new Date()): { readonly body: string; readonly schedule?: ScheduleProposal; readonly refused?: string } {
  const start = answer.indexOf(FENCE);
  if (start < 0) return { body: answer.trim() };
  const inside = answer.slice(start + FENCE.length);
  const end = inside.indexOf('```');
  const body = `${answer.slice(0, start)}${end < 0 ? '' : inside.slice(end + 3)}`.trim();
  let asked: { title?: unknown; text?: unknown; rule?: unknown };
  try { asked = JSON.parse(end < 0 ? inside : inside.slice(0, end)) as typeof asked; } catch { return { body, refused: 'The bot did not write the time in a form Elanous can read.' }; }
  const found = proposeSchedule({ title: asked?.title, action: { kind: 'prompt', text: asked?.text }, rule: asked?.rule, conversation }, now);
  return 'error' in found ? { body, refused: found.error } : { body, schedule: found.proposal };
}

/** What a person sees while the answer grows: the block itself is never shown. */
export function withoutScheduleBlock(soFar: string): string {
  const start = soFar.indexOf(FENCE);
  if (start >= 0) return soFar.slice(0, start).trimEnd();
  const last = soFar.lastIndexOf('```');
  return last >= 0 && FENCE.startsWith(soFar.slice(last)) && soFar.slice(last).length > 3 ? soFar.slice(0, last).trimEnd() : soFar;
}

export interface RoomAutomation { readonly id: string; readonly title: string; readonly rule: string; readonly timezone: string; readonly agent: string }
/** The Automations that are on in one room, read from the one ledger they live in. */
export function roomAutomations(roomId: string, openDb: typeof openSchedulesDb = openSchedulesDb): RoomAutomation[] {
  const db = openDb();
  try {
    return chatClockJobs(db).flatMap((job) => {
      const at = roomOfConversation(job.session_id);
      return at?.room === roomId ? [{ id: job.id, title: job.title, rule: job.rule, timezone: job.timezone, agent: at.agent }] : [];
    });
  } finally { db.close(); }
}
