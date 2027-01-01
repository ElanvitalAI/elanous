// SHARE-INTO-CHAT-AND-ROOM — what the phone's share sheet handed over, read as things of the share window.
import type { ShareItem } from './share-into';
import { sharedUrl } from './share-scraps';
import type { SharedPayload } from './share-target-store';
import { sharedPage } from '../../../../src/share/shared-thing';

/** What a phone's share sheet handed over, as things of the share window: each file, else the address, else the words. */
export function receivedItems(payload: SharedPayload): ShareItem[] {
  if (payload.files.length) return payload.files.map((file) => ({ kind: file.type.startsWith('image/') ? 'picture' : 'file', title: file.name, file }));
  const url = sharedUrl(payload);
  const words = payload.text.replace(url ?? '', '').trim();
  if (url) return [sharedPage(payload.title.trim() || words.split('\n')[0]?.slice(0, 120) || new URL(url).hostname, url, words)];
  const text = words || payload.title.trim();
  return text ? [{ kind: 'text', title: payload.title.trim() || text.split('\n')[0]!.slice(0, 80), text }] : [];
}
