// MISSION-RETURN-TO-BODY — an ended mission gets a red check back in the session that wrote the code, instead of a new body that has
// to read everything again. The continuation is a mission of its own (record, events, result), bound to the prior one's session.
// Observe = `session` and `continues` on the mission records. Judge = the prior record: ended, a body that keeps sessions, its folder.
// Hand over = a refusal that names what is missing; the caller then uses its ordinary repair.
import { existsSync, realpathSync } from 'node:fs';
import type { MissionOutRecord } from './mission-out.js';

/** One provider session: its id and the CODEX_HOME it was written under (null = the body's own default). The path is no secret. */
export interface MissionSession { readonly id: string; readonly home: string | null; readonly account: string | null }
export interface MissionContinues { readonly missionId: string; readonly session: MissionSession }

/** The session id a body prints in its first frame: codex `thread.started`, claude `system/init`. */
export function sessionIdOf(line: string): string | null {
  if (!line.startsWith('{')) return null;
  try {
    const e = JSON.parse(line) as { type?: unknown; subtype?: unknown; thread_id?: unknown; session_id?: unknown };
    const id = e.type === 'thread.started' ? e.thread_id : e.type === 'system' && e.subtype === 'init' ? e.session_id : null;
    return typeof id === 'string' && /^[\w-]{8,}$/.test(id) ? id : null;
  } catch { return null; }
}

/** The mission that holds the session now. A continuation that ended before its body opened the session never held it. */
function newestOf(read: (missionId: string) => MissionOutRecord | null, prior: MissionOutRecord): MissionOutRecord {
  const seen = new Set([prior.missionId]);
  let at = prior;
  while (at.continuedBy && !seen.has(at.continuedBy)) {
    const next = read(at.continuedBy);
    if (!next || (next.status !== 'running' && !next.session)) break;
    seen.add(next.missionId); at = next;
  }
  return at;
}

/** Why this mission cannot be continued, or null. */
export function continueRefusal(read: (missionId: string) => MissionOutRecord | null, missionId: string): string | null {
  const prior = read(missionId);
  if (!prior) return `continue-not-found: no mission ${missionId} on this host`;
  if (prior.status === 'running') return `continue-running: ${missionId} is still running; send it a correction`;
  if (prior.agent !== 'codex' && prior.agent !== 'claude') return `continue-no-session: a ${prior.agent} mission keeps no session to continue`;
  if (!prior.session) return `continue-no-session: ${missionId} has no session on its record`;
  const newest = newestOf(read, prior);
  if (newest !== prior) return `continue-moved: ${missionId} was continued, last by ${newest.missionId}; continue that one`;
  if (!existsSync(prior.cwd)) return `continue-folder-gone: ${prior.cwd}`;
  return null;
}

/** The body's own argv, turned into its resume form. The approval flags stay what they were. */
export function continuedArgs(agent: 'codex' | 'claude', args: readonly string[], sessionId: string): string[] {
  if (agent === 'claude') return ['--resume', sessionId, ...args];
  // codex: `exec <flags> resume <id> -`; the prompt still comes from stdin
  return [...args.slice(0, -1), 'resume', sessionId, '-'];
}

/** `mission run --continue-of` takes its folder and output kind from its caller; a continuation keeps those of the mission it goes on from. */
export function continueMismatch(prior: MissionOutRecord, cwd: string, deliverable?: string): string | null {
  if (realpathSync(prior.cwd) !== realpathSync(cwd)) return `continue-other-folder: ${prior.missionId} worked in ${prior.cwd}; use \`eln mission continue ${prior.missionId}\``;
  return prior.deliverable === deliverable ? null : `continue-other-output: ${prior.missionId} makes ${prior.deliverable ?? 'no declared kind'}; use \`eln mission continue ${prior.missionId}\``;
}

/** A session lives in one CODEX_HOME. Another account's home has no such session, and its quota was not chosen for this work. */
export function assertSessionHome(session: MissionSession, home: string | null): void {
  if (session.home !== home) throw new Error(`continue-other-account: the session's codex account${session.account ? ` ${session.account}` : ''} is not the one this host would use now`);
}

/** The goal a chain of continuations started from. */
export function firstGoalOf(read: (missionId: string) => MissionOutRecord | null, missionId: string): string {
  const seen = new Set<string>();
  let at = read(missionId);
  while (at?.continues && !seen.has(at.missionId)) { seen.add(at.missionId); at = read(at.continues.missionId); }
  return at?.prompt ?? '';
}
