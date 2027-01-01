// The stage in words of a person. The record of a run keeps its English facts (src/work-canvas/elan-stage.ts); here they are said
// in the language of the screen. What a member said itself is never touched.
import type { Words } from './screen-words';
import type { StageInteraction, StageState, TileStatus } from '../../../../src/work-canvas/elan-stage';
import { shortName } from '../../../../src/work-canvas/elan-stage';

const STATE: Readonly<Record<TileStatus, string>> = {
  running: 'Working', 'needs-you': 'Waits for you', rework: 'Doing it again', failed: 'Did not finish', stopped: 'Stopped', done: 'Done',
  down: 'Left the team', joining: 'Waiting for its turn', idle: 'Waiting for its turn',
};
export const stateSays = (status: TileStatus, t: Words): string => t(STATE[status]);

const FACTS: readonly (readonly [RegExp, string])[] = [
  [/^sent back — (.+)$/u, 'sent back — {part}'], [/^keeps (.+)$/u, 'keeps {part}'], [/^waits for (.+)$/u, 'waits for {part}'],
  [/^asks «(.+)»$/u, 'asks «{part}»'], [/^answers «(.+)»$/u, 'answers «{part}»'],
  [/^(.+) handed over$/u, '{part} handed over'], [/^(.+) → its next step$/u, '{part} → its next step'], [/^(.+) assigned$/u, '{part} assigned'],
];
const part = (what: string, t: Words): string => { const many = /^(\d+) tasks$/u.exec(what); return many ? t('{count} tasks', { count: many[1]! }) : what; };

/** What passed between two of the team, without their names. */
export function factSays(what: string, t: Words): string {
  for (const [form, words] of FACTS) { const found = form.exec(what); if (found) return t(words, { part: part(found[1]!, t) }); }
  return what;
}

/** One entry of the list at the foot of the stage. */
export function passedSays(state: Pick<StageState, 'tiles'>, one: StageInteraction, t: Words): string {
  const from = shortName(state, one.from), what = factSays(one.what, t);
  if (one.to === one.from) return `${from}: ${what}`;
  return `${from} ${one.kind === 'wait' ? '⋯' : '→'} ${one.to === null ? t('everyone') : shortName(state, one.to)}: ${what}`;
}

/** The last line of a member: its own words, or the part that it was given. */
export function lastSays(line: string | null, t: Words): string {
  const given = line && /^assigned (.+)$/u.exec(line);
  return given ? t('assigned {part}', { part: part(given[1]!, t) }) : line ?? '';
}

export function timeSays(ms: number, t: Words): string {
  const seconds = Math.floor(ms / 1_000), minutes = Math.floor(seconds / 60);
  if (seconds < 60) return t('{seconds} s', { seconds });
  return minutes < 60 ? t('{minutes} min', { minutes }) : t('{hours} h {minutes} min', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

const GAPS: readonly (readonly [RegExp, string])[] = [
  [/^(?:Task not completed|Task may not have been examined|Stage not completed|Open handoff): (.+)$/u, 'Not looked at to the end: {part}'],
  [/^Not confirmed: (.+)$/u, 'Not confirmed: {part}'],
  [/^Final independent verification was not completed\.$/u, 'The last check by another was not finished.'],
  [/^The debate stopped before a decision;.*$/u, 'It stopped before a decision.'],
  [/^Some divided parts or their reduction.*$/u, 'Some parts may not have been looked at.'],
];
/** What a stopped team had not finished (src/kit/union-spec/stop-gaps.ts), line by line. */
export const openSays = (open: string, t: Words): string => open.split('\n').map((line) => {
  for (const [form, words] of GAPS) { const found = form.exec(line); if (found) return t(words, { part: found[1] ?? '' }); }
  return line;
}).join('\n');

/** The answer of a member. A board hands it over as `{"answer": …}`; a person reads the answer only. */
export function answerSays(words: string): string {
  if (!/^\s*\{/u.test(words)) return words;
  try { const { answer } = JSON.parse(words) as { answer?: unknown }; return typeof answer === 'string' && answer.trim() ? answer : words; } catch { return words; }
}
