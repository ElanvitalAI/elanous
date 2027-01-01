import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml, stringify as yamlStringify } from 'yaml';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { getGlobalWorkflowDir } from '../workflow-runtime/discovery.js';
import { nextRuns } from './next-runs.js';
import { CHAT_CLOCK, changeChatClockJob, chatAutomationId, setChatClockJob } from './chat-clock.js';
import { openSchedulesDb } from './schedule-registry.js';
import { dispatchScheduleManage } from './schedule-manage-tool.js';

import type { ScheduleAction as Action, ScheduleProposal } from './chat-schedule-types.js';
export type { ScheduleProposal } from './chat-schedule-types.js';
type Policy = { allowed_timezones: string[]; allowed_actions: string[]; max_title_chars: number; max_prompt_chars: number; max_mission_chars: number; next_runs: number; min_hour: number; max_hour: number };
const policy = (): Policy => parseYaml(readFileSync(resolve(import.meta.dir, '../../graphs/policies/chat-schedule.yaml'), 'utf8')) as Policy;
const slug = (s: string): boolean => /^[a-z][a-z0-9-]*$/.test(s);
/** A project id is a slug or a UUID (UUIDs may start with a digit — 12-08 demo: «Organ action needs a valid … project» on 45e79f2a-…). */
const projectId = (s: string): boolean => /^[a-z0-9][a-z0-9-]*$/i.test(s);

export const PROPOSE_SCHEDULE_SPEC: LLMToolSpec = {
  name: 'propose_schedule',
  description: 'Use when someone asks in chat to schedule an automation, for example "every morning" or "매일 아침 9시에". Ask for a time if it is missing. Leave timezone out unless the person names one: the zone of this computer is used. This tool needs a title, an organ mission or prompt, and a five-field recurring cron rule. It returns a confirmation card and next runs; nothing is registered or runs until the person presses Set. While nobody is there a prompt Automation can only read, search and answer in the chat; if the request needs more (a file changed, something sent, bought or deleted), say that before they press Set and offer a version that only reports. That button reads «예약하기» on a Korean screen: name it in the language of the conversation. One-off requests such as "in two hours" or a past time cannot be represented by this recurring scheduler: a reminder for one date and time is remind_me when that tool is here; otherwise explain that rather than making a recurring schedule.',
  parameters: { type: 'object', properties: {
    title: { type: 'string' },
    action: { type: 'object', description: 'Either {kind:"organ",organ,mission,project?} or {kind:"prompt",text}.' },
    rule: { type: 'string', description: 'Five-field cron expression, e.g. 0 8 * * 1 for Monday 08:00.' },
    timezone: { type: 'string', description: 'IANA timezone, only when the person names one.' },
  }, required: ['title', 'action', 'rule'] },
};

export function proposeSchedule(args: Record<string, unknown>, now = new Date()): { proposal: ScheduleProposal } | { error: string } {
  const p = policy();
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const rule = typeof args.rule === 'string' ? args.rule.trim() : '';
  // The computer's own zone is always good: the clock that runs the Automation is that computer's.
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const timezone = (typeof args.timezone === 'string' && args.timezone.trim()) || own;
  const action = args.action as Record<string, unknown> | null;
  if (!title || title.length > p.max_title_chars) return { error: `Title must be 1–${p.max_title_chars} characters.` };
  if (timezone !== own && !p.allowed_timezones.includes(timezone)) return { error: `Timezone ${timezone} is not allowed by policy.` };
  if (!action || typeof action !== 'object' || !p.allowed_actions.includes(String(action.kind))) return { error: 'Action is not allowed by policy.' };
  let safeAction: Action;
  if (action.kind === 'organ') {
    if (typeof action.organ !== 'string' || !slug(action.organ) || typeof action.mission !== 'string' || !action.mission.trim() || action.mission.length > p.max_mission_chars || /[\r\n%]/.test(action.mission) || (action.project !== undefined && (typeof action.project !== 'string' || !projectId(action.project)))) return { error: 'Organ action needs a valid organ, one-line mission and optional project.' };
    safeAction = { kind: 'organ', organ: action.organ, mission: action.mission.trim(), ...(action.project ? { project: action.project as string } : {}) };
  } else {
    if (typeof action.text !== 'string' || !action.text.trim() || action.text.length > p.max_prompt_chars) return { error: `Prompt must be 1–${p.max_prompt_chars} characters.` };
    safeAction = { kind: 'prompt', text: action.text.trim() };
  }
  const fields = rule.split(/\s+/);
  const weekday = fields[4] ?? '';
  const range = /^([0-6])-([0-6])$/.exec(weekday);
  const validWeekday = /^([0-6]|\*)$/.test(weekday) || (range !== null && Number(range[1]) <= Number(range[2]));
  if (fields.length !== 5 || !/^\d{1,2}$/.test(fields[0]!) || !/^\d{1,2}$/.test(fields[1]!) || fields[2] !== '*' || fields[3] !== '*' || !validWeekday || Number(fields[0]) > 59 || Number(fields[1]) < p.min_hour || Number(fields[1]) > p.max_hour) return { error: 'Use a daily or weekly cron rule within the policy hours (minute hour * * weekday).' };
  const upcoming = nextRuns(rule, now, p.next_runs, { timeZone: timezone });
  if (upcoming.length !== p.next_runs) return { error: 'Rule has no valid upcoming runs.' };
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayLabel = weekday === '*' ? 'day' : range ? `${days[Number(range[1])]}–${days[Number(range[2])]}` : days[Number(weekday)];
  const humanRule = `Every ${dayLabel} ${fields[1]!.padStart(2, '0')}:${fields[0]!.padStart(2, '0')} ${timezone === 'Asia/Seoul' ? 'KST' : timezone}`;
  const conversation = typeof args.conversation === 'string' && /^[\w:.-]{1,200}$/.test(args.conversation) ? args.conversation : undefined;
  // The same work asked in two rooms is two Automations: each answers in its own room.
  const id = createHash('sha256').update(JSON.stringify({ title, safeAction, rule, timezone, ...(conversation?.startsWith('room:') ? { conversation } : {}) })).digest('hex').slice(0, 20);
  return { proposal: { id, title, action: safeAction, rule, timezone, humanRule, nextRuns: upcoming, actionSummary: safeAction.kind === 'organ' ? `${safeAction.organ}: ${safeAction.mission}` : safeAction.text, ...(conversation ? { conversation } : {}) } };
}

const pending = new Map<string, Promise<{ id: string } | { error: string }>>();
export interface ConfirmScheduleDeps { dispatch?: typeof dispatchScheduleManage; openDb?: typeof openSchedulesDb }
/** Set, Start again and a changed time. The Automation goes on the clock of the Elanous service (chat-clock.ts), the same on Mac and Windows.
 *  One set before that clock stays on the system's own scheduler until the person changes or stops it, so nothing runs twice.
 *  `replaces` = the schedule id whose time the person changed. */
export function confirmSchedule(args: Record<string, unknown>, deps: ConfirmScheduleDeps = {}): Promise<{ id: string } | { error: string }> {
  const dispatch = deps.dispatch ?? dispatchScheduleManage;
  const proposed = proposeSchedule(args);
  if ('error' in proposed) return Promise.resolve(proposed);
  const { proposal } = proposed;
  const replaces = typeof args.replaces === 'string' ? args.replaces : null;
  const card = typeof args.card === 'string' && /^[0-9a-f]{20}$/.test(args.card) ? args.card : undefined;
  const active = pending.get(proposal.id);
  if (active) return active;
  const work = (async (): Promise<{ id: string } | { error: string }> => {
    const listed = await dispatch({ action: 'list' }) as { schedules?: Array<{ id: string; enabled?: boolean; run_via?: string; command_full?: string }>; error?: string };
    if (!listed.schedules) return { error: listed.error ?? 'The list of Automations could not be read.' };
    const mine = listed.schedules.filter(row => chatAutomationId(row.command_full) === proposal.id);
    const old = mine.filter(row => row.run_via !== CHAT_CLOCK);
    const running = old.find(row => row.enabled !== false);
    if (running && !replaces) return { id: running.id };
    const changed = replaces ? listed.schedules.find(row => row.id === replaces) : undefined;
    if (replaces && (!changed || !chatAutomationId(changed.command_full))) return { error: 'The Automation to change was not found.' };
    const dir = getGlobalWorkflowDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, `chat-schedule-${proposal.id}.yaml`);
    const prompt = proposal.action.kind === 'organ'
      ? `Run the organ mission for ${proposal.action.organ}${proposal.action.project ? ` in project ${proposal.action.project}` : ''}: ${proposal.action.mission}`
      : proposal.action.text;
    if (!existsSync(file)) writeFileSync(file, yamlStringify({ name: `chat-schedule-${proposal.id}`, description: proposal.title, action: proposal.action, nodes: [{ id: 'run', prompt }] }), { flag: 'wx', mode: 0o600 });
    const onClock = mine.find(row => row.run_via === CHAT_CLOCK);
    const db = (deps.openDb ?? openSchedulesDb)();
    try {
      // Pressed twice: it is set already, and its missed times stay as they are.
      const id = onClock?.enabled ? onClock.id : setChatClockJob(db, { automationId: proposal.id, title: proposal.title, prompt, rule: proposal.rule, timezone: proposal.timezone, session_id: proposal.conversation ?? null, organ: proposal.action.kind === 'organ', ...(card ? { card } : {}) });
      for (const row of [...old, ...(changed && changed.id !== id && !old.includes(changed) ? [changed] : [])]) {
        const gone = await dispatch({ action: 'delete', id: row.id }) as { error?: string };
        if (!gone.error) continue;
        if (!onClock?.enabled) changeChatClockJob(db, id, 'delete');
        return { error: gone.error };
      }
      return { id };
    } finally { db.close(); }
  })().catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) })).finally(() => pending.delete(proposal.id));
  pending.set(proposal.id, work);
  return work;
}
