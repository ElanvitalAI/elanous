// SAVED-THINGS — puts files into the next chat's input, the same shelf a phone's share uses (ChatLayout reads it on arrival and on this event).
import type { DaemonConfig } from './daemon-config';
import { uploadAttachments, type AttachmentMeta } from './upload-attachment';

const SHELF = 'elanous.pwa.shareAttachments';

export async function stageShared(config: Pick<DaemonConfig, 'baseUrl' | 'token'>, files: readonly File[]): Promise<void> {
  const sent = await uploadAttachments(files.map((file) => ({ file, filename: file.name })), { baseUrl: config.baseUrl, ...(config.token ? { token: config.token } : {}) });
  const kept = sent.flatMap((one) => (one.ok ? [one.meta] : []));
  if (kept.length !== files.length) throw new Error('attach-failed');
  let old: AttachmentMeta[] = [];
  try { const read: unknown = JSON.parse(window.sessionStorage.getItem(SHELF) ?? '[]'); if (Array.isArray(read)) old = read as AttachmentMeta[]; } catch { /* an unreadable shelf is empty */ }
  window.sessionStorage.setItem(SHELF, JSON.stringify([...old, ...kept]));
  window.dispatchEvent(new Event('elanous:pwa-share-attachments'));
}
