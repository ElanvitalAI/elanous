// PROGRAM-CHATS-END — S: on one day of trials programs left 207 chats in the store, each one call whose answer the program had already read.
// Q: which of them may go by themselves? A: a chat made for a program keeps its days (`keptDays`, given when it is made); when nobody used it for
// that long and it still holds only the program's one call, the next program that finishes removes it. A caller that reads the answer from the
// output and never comes back says so (ONE_CALL_ENV): that chat goes when the call ends. A chat without `keptDays` (a person's, a seat's, everything
// from before) is never touched. The store takes the days away at the first sign of a person: a name, a project, a bot, a second line, a channel or a
// screen it is opened on, another chat made from it (updateSessionMeta and its neighbours in index.ts).
// Observation: one `session.program ended` row with the count. A call that fails keeps its chat for the days, so its failure can be read.
import { debug } from '../debug/log.js';
import { deleteSession, listSessions, loadSession, ownLine, type CreateSessionOpts, type SessionMeta } from './index.js';

/** The caller reads the answer once and never continues this chat. An older program that does not know the word keeps its chat, as before. */
export const ONE_CALL_ENV = 'ELANOUS_ONE_CALL';
const KEPT_DAYS = 30; // not-policy: DIRECTOR 12-30: on every computer, also where a person's own script made the chat
const AT_ONCE = 50; // not-policy: the calling program waits for this
const DAY_MS = 86_400_000;

export const programChat: Pick<CreateSessionOpts, 'begunBy' | 'keptDays'> = { begunBy: 'program', keptDays: KEPT_DAYS };

/** Read once: what this call starts is not one call because its caller was. */
export function takeOneCall(env: NodeJS.ProcessEnv = process.env): boolean { const one = env[ONE_CALL_ENV] === '1'; delete env[ONE_CALL_ENV]; return one; }

/** Still only what a program said once: read again now, somebody can have named it since the list was read. */
function onlyOneCall(id: string, root?: string): boolean {
  const chat = loadSession(id, root);
  return chat !== null && chat.meta.begunBy === 'program' && chat.meta.keptDays !== undefined && !chat.meta.projectId && chat.messages.filter(ownLine).length <= 1;
}

/** The chat of a finished one call goes; so do those whose days are over. Never fails its caller. */
export function endProgramChats(finished: string | null, now = Date.now(), root?: string): number {
  let ended = 0;
  try {
    const all = listSessions({}, root), parents = new Set(all.map((meta) => meta.forkedFromId));
    const over = all.filter((meta) => !parents.has(meta.id) && (meta.id === finished || (meta.keptDays !== undefined && now - Date.parse(meta.updatedAt) > meta.keptDays * DAY_MS)));
    for (const meta of over.slice(0, AT_ONCE)) if (onlyOneCall(meta.id, root) && deleteSession(meta.id, root)) ended++;
    if (ended) debug.log('session.program', 'ended', { ended, finished: finished !== null });
  } catch (error) { debug.log('session.program', 'end-failed', { error: String(error) }, { level: 'warn' }); }
  return ended;
}
