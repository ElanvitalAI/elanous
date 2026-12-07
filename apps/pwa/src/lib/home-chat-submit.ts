import { generateSessionId } from './daemon-session';

const STORAGE_KEY = 'elanous.pwa.homeChatSubmit';
export const HOME_CHAT_SUBMIT_PARAM = 'homeSend';

interface HomeChatSubmission {
  id: string;
  text: string;
  projectId: string | null;
}

/** Stage the text before navigation. The address contains only the handoff ID. */
export function stageHomeChatSubmit(text: string, projectId: string | null): string {
  const id = generateSessionId();
  const submission: HomeChatSubmission = { id, text, projectId };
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
