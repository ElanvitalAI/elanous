// The name of a shared thing or a conversation as a person says it.
import { cameraName } from '../../../../src/share/camera-name';
import { TELEGRAM_CHAT } from '../../../../src/session/chat-title';

const clock = (iso: string | undefined): string => {
  const at = new Date(iso ?? '');
  return Number.isNaN(at.getTime()) ? '' : `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};

/** The name of a chat or a card as a person says it: «사진 · 17:18» for a camera's file name, any other name as it is. */
export function namedByCamera(title: string, words: (text: string) => string, at?: string): string {
  if (!cameraName(title)) return title;
  const time = clock(at);
  return time ? `${words('Photo')} · ${time}` : words('Photo');
}

/** The name of a conversation. The ones the app names itself follow the screen language. */
export const chatName = (title: string, words: (text: string) => string, begunAt?: string): string =>
  title === 'Secretary' || title === TELEGRAM_CHAT ? words(title) : namedByCamera(title, words, begunAt);
