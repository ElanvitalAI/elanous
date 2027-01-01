// ONE-DOOR-FOR-NOTICES — what a conversation says to the door. One conversation has one tag: an answer, its failure and an automation's result
// in it are one notice that changes.
import { loadSession, isHarnessSessionOrigin, isMissionSession, type SessionMeta } from '../session/index.js';
import { isPlaceholderSessionTitle } from '../session/title-sentinel.js';
import { isAnothersChat } from '../session/chat-owner.js';
import { noticeHappened, noticeOver } from './notice-door.js';
import { chatPlace } from './looking.js';
import { noticePolicy } from './notice-policy.js';

/** A conversation a person holds in the app. Runs of the machinery, a member's chat, a terminal, and a chat that answers in Telegram or
 *  Discord call nobody here: their person sees the answer where they asked. */
export function isAppChat(meta: SessionMeta | undefined): boolean {
  if (!meta) return true;
  if (isMissionSession(meta) || isHarnessSessionOrigin(meta.origin) || isAnothersChat(meta)) return false;
  return !['tui', 'telegram', 'discord', 'slack'].includes(meta.source) && !(meta.source === 'cli' && meta.sourceSource === 'declared');
}

export const chatUrl = (sessionId: string): string => `/app/chat/?session=${encodeURIComponent(sessionId)}`;
function metaOf(sessionId: string): SessionMeta | undefined { try { return loadSession(sessionId)?.meta; } catch { return undefined; } }
const nameOf = (meta: SessionMeta | undefined): string => meta && !isPlaceholderSessionTitle(meta.title) ? meta.title : '';

const toldElsewhere = new Set<string>();
/** The turn that runs in this conversation was begun by something that tells its end itself (a rule: only when the person asked for it there). Call the answer when the turn is over. */
export function endToldElsewhere(sessionId: string): () => void { toldElsewhere.add(sessionId); return () => { toldElsewhere.delete(sessionId); }; }

export function chatNotice(kind: 'answer_done' | 'answer_failed' | 'schedule_done' | 'schedule_failed', sessionId: string, name?: string): void {
  if (toldElsewhere.has(sessionId)) return;
  const meta = metaOf(sessionId);
  if (isAppChat(meta)) noticeHappened({ key: chatPlace(sessionId), kind, place: chatPlace(sessionId), url: chatUrl(sessionId), name: name ?? nameOf(meta) });
}

/** The end of an answer that was asked for on one phone: that phone is told, and the list has it. */
export function answerNotice(kind: 'share_answer_done' | 'share_answer_failed', sessionId: string, phone: string): void {
  noticeHappened({ key: chatPlace(sessionId), kind, place: chatPlace(sessionId), url: chatUrl(sessionId), name: nameOf(metaOf(sessionId)), only: 'phone', phone });
}

/** A repair the owner ordered in this chat is installed: the phone is told once, with the words of any finished task; the list shows its number. */
export function repairInstalled(fix: { readonly n: number; readonly sessionId: string }): void {
  noticeHappened({ key: `app-fix:${fix.n}`, kind: 'task_done', place: chatPlace(fix.sessionId), url: chatUrl(fix.sessionId), name: `고침 ${fix.n}번`, only: 'phone' });
}

/** The file a tool wants to change, by its own name. */
function fileOf(args: unknown): string {
  const { file_path, filePath, path, notebook_path } = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const at = [file_path, filePath, path, notebook_path].find(one => typeof one === 'string' && one);
  return typeof at === 'string' ? at.split(/[\\/]/).at(-1) ?? '' : '';
}

/** A tool waits for the person. The list may answer it only when what it does can be taken back and the list can say which file it is about.
 *  Returns «this question is over». */
export function approvalWaits(ask: { sessionId: string; toolCallId: string; toolName: string; args?: unknown; needsFinger?: boolean; answer: (yes: boolean) => void }): () => void {
  const meta = metaOf(ask.sessionId), key = `approval:${ask.toolCallId}`;
  if (!isAppChat(meta)) return () => undefined;
  // The list has no finger: what needs one is opened in the chat.
  const file = !ask.needsFinger && noticePolicy().answer_in_list.includes(ask.toolName.toLowerCase()) ? fileOf(ask.args) : '';
  noticeHappened({ key, kind: 'approval', place: chatPlace(ask.sessionId), url: chatUrl(ask.sessionId), name: [file, nameOf(meta)].filter(Boolean).join(' · '), ...(file ? { answer: ask.answer } : {}) });
  return () => noticeOver(key);
}
