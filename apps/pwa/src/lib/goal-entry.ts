// COPILOT-ABSORB ① — the page side of the goal entry (first screen «What do you want to do?» · the chat's first line).
// The rules are src/copilot/entry.ts (shared with the daemon door and the sim scene); this file only calls the daemon:
//   POST /v1/copilot/draft {goal, projectId?}  → the conductor's clarify once: a goal with draft checks, or «a chat line»
//   POST /v1/copilot/runs  {goal, projectId, doneWhen, deliverable}  → the run, with the checks the person accepted
// A daemon without the draft door (an older Elanous · 404/501) or any failure = the line goes to the chat as before.
import type { DaemonClient } from './daemon-client';
import type { DraftAnswer } from '../../../../src/copilot/entry';
import type { CopilotCheck } from '../../../../src/copilot/events';

export const COPILOT_DRAFT_PATH = '/v1/copilot/draft';
export const COPILOT_RUNS_PATH = '/v1/copilot/runs';

/** localStorage key prefix: this conversation already started a goal — its next lines are chat, never a second draft. */
export const GOAL_STARTED_KEY = 'elanous.goal.started.';
export function markGoalStarted(storage: Pick<Storage, 'setItem'> | null, sessionId: string): void {
  try { storage?.setItem(`${GOAL_STARTED_KEY}${sessionId}`, '1'); } catch { /* private mode: the page still knows */ }
}
export function goalStartedIn(storage: Pick<Storage, 'getItem'> | null, sessionId: string | null | undefined): boolean {
  try { return !!sessionId && storage?.getItem(`${GOAL_STARTED_KEY}${sessionId}`) === '1'; } catch { return false; }
}

/** What was started from this conversation: enough to say how it goes and to start it again (GoalRunCard). */
export type StartedGoal = { readonly run: string; readonly goal: string; readonly projectId: string } & (
  | { readonly practice: string } | { readonly doneWhen: readonly CopilotCheck[]; readonly deliverable: string });
export const GOAL_RUN_KEY = 'elanous.goal.run.';
export function rememberGoalRun(storage: Pick<Storage, 'setItem' | 'removeItem'> | null, sessionId: string, started: StartedGoal | null): void {
  try { if (started) storage?.setItem(`${GOAL_RUN_KEY}${sessionId}`, JSON.stringify(started)); else storage?.removeItem(`${GOAL_RUN_KEY}${sessionId}`); } catch { /* private mode */ }
}
export function goalRunOf(storage: Pick<Storage, 'getItem'> | null, sessionId: string | null | undefined): StartedGoal | null {
  try {
    const row = sessionId ? JSON.parse(storage?.getItem(`${GOAL_RUN_KEY}${sessionId}`) ?? 'null') as Partial<StartedGoal> & { practice?: unknown; doneWhen?: unknown } | null : null;
    return row && typeof row.run === 'string' && typeof row.goal === 'string' && typeof row.projectId === 'string' && (typeof row.practice === 'string' || Array.isArray(row.doneWhen)) ? row as StartedGoal : null;
  } catch { return null; }
}

/** The service gave this conversation another id (its first connection does): what it started goes with it. */
export function moveGoal(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null, from: string | null | undefined, to: string): void {
  if (!from || from === to) return;
  if (goalStartedIn(storage, from)) markGoalStarted(storage, to);
  const run = goalRunOf(storage, from);
  if (run) { rememberGoalRun(storage, to, run); rememberGoalRun(storage, from, null); }
}

const CLOSED_KEY = 'elanous.goal.closed';
const closedRuns = (storage: Pick<Storage, 'getItem'> | null): string[] => {
  try { const rows = JSON.parse(storage?.getItem(CLOSED_KEY) ?? '[]') as unknown; return Array.isArray(rows) ? rows.filter((row): row is string => typeof row === 'string') : []; } catch { return []; }
};
/** The person put this card away: it is not brought back by itself. */
export function closeGoalRun(storage: Pick<Storage, 'getItem' | 'setItem'> | null, run: string): void {
  try { storage?.setItem(CLOSED_KEY, JSON.stringify([...closedRuns(storage).filter((id) => id !== run), run].slice(-50))); } catch { /* private mode */ }
}

const FRESH_MS = 24 * 3_600_000;
/** After the app was closed the person comes back to another conversation than the one the goal ran in. The computer still has the
 *  run, so the newest one is shown again: in its project's chat, or (project null) one of the last day in the chat the app opens with. */
export async function lastGoalRun(client: Client, storage: Pick<Storage, 'getItem'> | null, project: string | null, now = Date.now()): Promise<StartedGoal | null> {
  let rows: Array<{ run?: unknown; goal?: unknown; project?: unknown; startedAt?: unknown }>;
  try { rows = (await client.fetchJson<{ runs?: typeof rows }>('/v1/copilot/runs')).runs ?? []; } catch { return null; }
  const row = rows.find((r) => typeof r.project === 'string' && r.project && (project === null || r.project === project));
  if (!row || typeof row.run !== 'string' || typeof row.goal !== 'string' || closedRuns(storage).includes(row.run)) return null;
  if (project === null && !(now - Date.parse(String(row.startedAt)) < FRESH_MS)) return null;
  return { run: row.run, goal: row.goal, projectId: row.project as string, doneWhen: [], deliverable: '' };
}

type Client = Pick<DaemonClient, 'fetchJson'>;
const post = <T,>(client: Client, path: string, body: unknown, signal?: AbortSignal) =>
  client.fetchJson<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });

/** The draft, or «chat» on any failure (the entry never blocks a line on the draft door). */
export async function draftGoal(client: Client, goal: string, projectId: string | null, signal?: AbortSignal): Promise<DraftAnswer> {
  try {
    const answer = await post<DraftAnswer>(client, COPILOT_DRAFT_PATH, { goal, ...(projectId ? { projectId } : {}) }, signal);
    return answer && (answer.kind === 'goal' || answer.kind === 'chat') ? answer : { kind: 'chat', why: 'unreadable draft' };
  } catch (error) {
    return { kind: 'chat', why: error instanceof Error ? error.message : String(error) };
  }
}

export async function startGoal(client: Client, input: { goal: string; projectId: string; doneWhen: readonly CopilotCheck[]; deliverable: string }):
  Promise<{ ok: true; run: string } | { ok: false; message: string }> {
  try {
    const body = await post<{ run?: unknown }>(client, COPILOT_RUNS_PATH, input);
    return typeof body?.run === 'string' ? { ok: true, run: body.run } : { ok: false, message: 'The daemon did not name the run.' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** One Practice goal (graphs/policies/copilot-practice.yaml · GET /v1/copilot/practice). */
export interface PracticeTrack {
  readonly id: string; readonly track: string; readonly label: string; readonly minutes: number; readonly goal: string;
  readonly deliverable: string; readonly seed: readonly string[]; readonly checks: number;
}
export const COPILOT_PRACTICE_PATH = '/v1/copilot/practice';

/** The Practice goals; [] on a daemon without them (the row is not drawn). */
export async function practiceTracks(client: Client): Promise<PracticeTrack[]> {
  try { return (await client.fetchJson<{ tracks?: PracticeTrack[] }>(COPILOT_PRACTICE_PATH)).tracks ?? []; } catch { return []; }
}

/** Seeds the track's files into the project's folder (never overwrites) and runs it with the track's own checks. */
export async function startPractice(client: Client, practice: string, projectId: string): Promise<{ ok: true; run: string } | { ok: false; message: string }> {
  try {
    const body = await post<{ run?: unknown }>(client, COPILOT_RUNS_PATH, { practice, projectId });
    return typeof body?.run === 'string' ? { ok: true, run: body.run } : { ok: false, message: 'The daemon did not name the run.' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** The same goal once more, in the same project (null = it was not taken). */
export async function startAgain(client: Client, started: StartedGoal): Promise<StartedGoal | null> {
  const got = 'practice' in started ? await startPractice(client, started.practice, started.projectId)
    : await startGoal(client, { goal: started.goal, projectId: started.projectId, doneWhen: started.doneWhen, deliverable: started.deliverable });
  return got.ok ? { ...started, run: got.run } : null;
}
