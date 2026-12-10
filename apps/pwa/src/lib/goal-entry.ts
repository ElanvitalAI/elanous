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

type Client = Pick<DaemonClient, 'fetchJson'>;
const post = <T,>(client: Client, path: string, body: unknown) =>
  client.fetchJson<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** The draft, or «chat» on any failure (the entry never blocks a line on the draft door). */
export async function draftGoal(client: Client, goal: string, projectId: string | null): Promise<DraftAnswer> {
  try {
    const answer = await post<DraftAnswer>(client, COPILOT_DRAFT_PATH, { goal, ...(projectId ? { projectId } : {}) });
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
