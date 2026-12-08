import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml, stringify as yamlStringify } from 'yaml';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { getGlobalWorkflowDir } from '../workflow-runtime/discovery.js';
import { nextRuns } from './next-runs.js';
import { buildCronLine, parseCronLine } from './schedule-registry.js';
import { dispatchScheduleManage } from './schedule-manage-tool.js';

type Action = { kind: 'organ'; organ: string; mission: string; project?: string } | { kind: 'prompt'; text: string };
export interface ScheduleProposal { id: string; title: string; action: Action; rule: string; timezone: string; humanRule: string; nextRuns: string[]; actionSummary: string }
type Policy = { allowed_timezones: string[]; allowed_actions: string[]; max_title_chars: number; max_prompt_chars: number; max_mission_chars: number; next_runs: number; min_hour: number; max_hour: number };
const policy = (): Policy => parseYaml(readFileSync(resolve(import.meta.dir, '../../graphs/policies/chat-schedule.yaml'), 'utf8')) as Policy;
const slug = (s: string): boolean => /^[a-z][a-z0-9-]*$/.test(s);
/** A project id is a slug or a UUID (UUIDs may start with a digit — 12-08 demo: «Organ action needs a valid … project» on 45e79f2a-…). */
const projectId = (s: string): boolean => /^[a-z0-9][a-z0-9-]*$/i.test(s);

export const PROPOSE_SCHEDULE_SPEC: LLMToolSpec = {
  name: 'propose_schedule',
  description: 'Propose an Automation in chat. Returns a confirmation card and next runs; it never registers anything. Use when the person asks to automate a recurring organ mission or prompt.',
  parameters: { type: 'object', properties: {
    title: { type: 'string' },
    action: { type: 'object', description: 'Either {kind:"organ",organ,mission,project?} or {kind:"prompt",text}.' },
    rule: { type: 'string', description: 'Five-field cron expression, e.g. 0 8 * * 1 for Monday 08:00.' },
    timezone: { type: 'string', description: 'IANA timezone.' },
  }, required: ['title', 'action', 'rule', 'timezone'] },
};

export function proposeSchedule(args: Record<string, unknown>, now = new Date()): { proposal: ScheduleProposal } | { error: string } {
  const p = policy();
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const rule = typeof args.rule === 'string' ? args.rule.trim() : '';
  const timezone = typeof args.timezone === 'string' ? args.timezone.trim() : '';
  const action = args.action as Record<string, unknown> | null;
  if (!title || title.length > p.max_title_chars) return { error: `Title must be 1–${p.max_title_chars} characters.` };
  if (!p.allowed_timezones.includes(timezone)) return { error: `Timezone ${timezone || '(missing)'} is not allowed by policy.` };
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
  if (fields.length !== 5 || !/^\d{1,2}$/.test(fields[0]!) || !/^\d{1,2}$/.test(fields[1]!) || fields[2] !== '*' || fields[3] !== '*' || !/^[0-6]$/.test(fields[4]!) || Number(fields[0]) > 59 || Number(fields[1]) < p.min_hour || Number(fields[1]) > p.max_hour) return { error: 'Use a weekly cron rule within the policy hours (minute hour * * weekday).' };
  const upcoming = nextRuns(rule, now, p.next_runs, { timeZone: timezone });
  if (upcoming.length !== p.next_runs) return { error: 'Rule has no valid upcoming runs.' };
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const humanRule = `Every ${days[Number(fields[4])]} ${fields[1]!.padStart(2, '0')}:${fields[0]!.padStart(2, '0')} ${timezone === 'Asia/Seoul' ? 'KST' : timezone}`;
  const id = createHash('sha256').update(JSON.stringify({ title, safeAction, rule, timezone })).digest('hex').slice(0, 20);
  return { proposal: { id, title, action: safeAction, rule, timezone, humanRule, nextRuns: upcoming, actionSummary: safeAction.kind === 'organ' ? `${safeAction.organ}: ${safeAction.mission}` : safeAction.text } };
}

const pending = new Map<string, Promise<{ id: string } | { error: string }>>();
/** Confirm through the same dispatch as `elanous schedule create`; the deterministic cron line is the retry key. */
export function confirmSchedule(args: Record<string, unknown>, dispatch = dispatchScheduleManage): Promise<{ id: string } | { error: string }> {
  const proposed = proposeSchedule(args);
  if ('error' in proposed) return Promise.resolve(proposed);
  const { proposal } = proposed;
  const active = pending.get(proposal.id);
  if (active) return active;
  const work = (async (): Promise<{ id: string } | { error: string }> => {
    // Cron itself follows the host clock. Project the validated KST instants
    // onto that clock so a UTC daemon still fires at 08:00 KST.
    const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (hostZone !== 'UTC' && hostZone !== proposal.timezone) return { error: `Host timezone ${hostZone} cannot safely run this Automation.` };
    const hostCron = hostZone === proposal.timezone ? proposal.rule : (() => {
      const instant = new Date(proposal.nextRuns[0]!);
      return `${instant.getUTCMinutes()} ${instant.getUTCHours()} * * ${instant.getUTCDay()}`;
    })();
    // The live organ chat door is not on main yet. Keep the structured action
    // in a workflow and fire it through the existing workflow prompt runner.
    const command = `bun bin/elanous.mjs workflow run chat-schedule-${proposal.id}`;
    const line = buildCronLine(hostCron, command);
    const find = async (): Promise<string | undefined> => {
      const listed = await dispatch({ action: 'list' }) as { schedules?: Array<{ id: string; cron?: string; command_full?: string }> };
      const parsed = parseCronLine(line)!;
      return listed.schedules?.find(row => row.cron === parsed.cron && row.command_full === parsed.command)?.id;
    };
    const existing = await find();
    if (existing) return { id: existing };
    const dir = getGlobalWorkflowDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, `chat-schedule-${proposal.id}.yaml`);
    const prompt = proposal.action.kind === 'organ'
      ? `Run the organ mission for ${proposal.action.organ}${proposal.action.project ? ` in project ${proposal.action.project}` : ''}: ${proposal.action.mission}`
      : proposal.action.text;
    if (!existsSync(file)) writeFileSync(file, yamlStringify({ name: `chat-schedule-${proposal.id}`, description: proposal.title, action: proposal.action, nodes: [{ id: 'run', prompt }] }), { flag: 'wx', mode: 0o600 });
    const made = await dispatch({ action: 'create', cron: hostCron, command }) as { error?: string };
    if (made.error) return { error: made.error };
    const id = await find();
    return id ? { id } : { error: 'Schedule was created but its registry id is unavailable.' };
  })().finally(() => pending.delete(proposal.id));
  pending.set(proposal.id, work);
  return work;
}
