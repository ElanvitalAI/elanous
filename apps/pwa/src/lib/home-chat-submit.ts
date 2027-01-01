import { generateSessionId } from './daemon-session';

const STORAGE_KEY = 'elanous.pwa.homeChatSubmit';
export const HOME_CHAT_SUBMIT_PARAM = 'homeSend';

interface HomeChatSubmission {
  id: string;
  text: string;
  projectId: string | null;
  typedAt?: number;
}

/** Stage the text before navigation. The address contains only the handoff ID. */
export function stageHomeChatSubmit(text: string, projectId: string | null): string {
  const id = generateSessionId();
  const submission: HomeChatSubmission = { id, text, projectId, typedAt: Date.now() };
  const params = new URLSearchParams({ [HOME_CHAT_SUBMIT_PARAM]: id });
  if (projectId) params.set('project', projectId);
  window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(submission));
  return `/app/chat/?${params}`;
}

/** Consume only on the intended arrival, once even if Chat remounts or reloads. */
export function takeHomeChatSubmit(id: string, projectId: string | null): string | undefined {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const submission = JSON.parse(raw) as Partial<HomeChatSubmission> | null;
    if (submission?.id !== id || submission.projectId !== projectId ||
        typeof submission.text !== 'string' || !submission.text.trim()) return;
    window.sessionStorage.removeItem(STORAGE_KEY);
    return submission.text;
  } catch {
    return;
  }
}

/** When Home sent it; read before it is taken. */
export function homeChatSentAt(id: string): number | undefined {
  try {
    const submission = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<HomeChatSubmission> | null;
    return submission?.id === id && typeof submission.typedAt === 'number' ? submission.typedAt : undefined;
  } catch { return undefined; }
}
