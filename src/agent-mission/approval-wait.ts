// MISSION-APPROVAL-WAIT — a mission whose push the approval review refused ended as «done», so nobody saw that it needed a person
// (12-22: two of 717 sat that way). Observe = `eln mission waiting` and a needs-approval worker event. Judge = the refusal the agent's
// own reviewer wrote to stderr in the last try, and a RESULT that names no PR; words in the answer alone prove nothing. Hand over = the
// reviewer's exact reason goes to a person. Nothing here approves, retries or pushes.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { MissionOutRecord } from './mission-out.js';

const REFUSED = /rejected due to unacceptable risk\.(?:\s|\\+n)*Reason:\s*(.*?)(?:\\+n|\n|\\*"\)|$)/gs;

/** The reason of the last refusal a body's own reviewer wrote to stderr, else null. */
export const approvalRefusal = (stderr: string | undefined): string | null => [...(stderr ?? '').matchAll(REFUSED)].at(-1)?.[1]?.trim() || null;

/** The reviewer's reason when this ended mission stopped on it, else null. */
export function approvalWait(m: Pick<MissionOutRecord, 'status' | 'tried' | 'result'>): string | null {
  if (m.status !== 'completed') return null;
  const result = (m.result ?? '').split(/\r?\n/).filter(line => line.startsWith('RESULT:')).at(-1);
  if (!result || !/\sblocked=\s*\S/.test(result)) return null;
  return approvalRefusal(m.tried?.at(-1)?.why);
}

export interface WaitingMission { missionId: string; at: string; cwd: string; result: string; why: string }

/** Every mission of this instance that waits for an approval, oldest first. `unread` = records that could not be read. */
export function waitingMissions(root: string, sinceMs: number): { waiting: WaitingMission[]; unread: number } {
  const dir = join(root, 'agent-missions'), waiting: WaitingMission[] = [];
  let names: string[], unread = 0;
  try { names = readdirSync(dir).filter(name => /^[0-9a-f-]{36}\.json$/.test(name)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { waiting, unread }; throw error; }
  for (const name of names) {
    try {
      if (statSync(join(dir, name)).mtimeMs < sinceMs) continue;
      const m = JSON.parse(readFileSync(join(dir, name), 'utf8')) as MissionOutRecord, why = approvalWait(m);
      if (why) waiting.push({ missionId: m.missionId, at: m.updatedAt, cwd: m.cwd, why,
        result: m.result!.split(/\r?\n/).filter(line => line.startsWith('RESULT:')).at(-1)! });
    } catch { unread++; }
  }
  return { waiting: waiting.sort((a, b) => a.at.localeCompare(b.at)), unread };
}
