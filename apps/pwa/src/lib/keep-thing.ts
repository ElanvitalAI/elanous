// SHARE-INTO-CHAT-AND-ROOM — «Saved» (갈무리): keep a thing for oneself, without any chat. The one place of this window that knows the door;
// today the door of the scraps. When `saveThing(…)` of SAVED-THINGS is in, only this file changes.
import type { DaemonConfig } from './daemon-config';
import type { ShareItem } from './share-into';
import { saveSharedScraps, ScrapsUnavailableError } from './share-scraps';
import { withoutSecrets } from '../../../../src/share/shared-thing';

export const KEPT_HREF = '/scraps';
/** Words, an address (X and YouTube too), a picture, sound, film or text file. */
const keepable = (i: ShareItem): boolean => (i.file ? /^(?:image|audio|video|text)\//.test(i.file.type) || /\.(?:txt|md)$/i.test(i.file.name) : !i.href && Boolean(i.url || i.text));
export const canKeep = (items: readonly ShareItem[]): boolean => items.length > 0 && items.every(keepable);

/** Keeps them. The same `id` again keeps nothing twice, so a press after a lost answer is safe. */
export async function keepThing(config: DaemonConfig, id: string, items: readonly ShareItem[]): Promise<void> {
  const files = items.flatMap((i) => (i.file ? [i.file] : [])), rest = items.filter((i) => !i.file);
  const parts = [...(files.length ? [{ title: '', text: '', url: '', files }] : []), ...rest.map((i) => ({
    title: i.url || !(i.text ?? '').startsWith(i.title.replace(/…$/, '')) ? i.title : '', text: i.text ?? '', url: i.url ? withoutSecrets(i.url)?.url ?? '' : '', files: [] as File[] }))];
  for (const [n, part] of parts.entries()) {
    const done = await saveSharedScraps({ ...part, id: `${id}-${n}`, ts: Date.now(), fileKeys: [] } as never, { baseUrl: config.baseUrl, ...(config.token ? { daemonToken: config.token } : {}) });
    if (done.failed.length) throw new Error(done.failed.join(' · '));
  }
}
export const needsSignIn = (error: unknown): boolean => error instanceof ScrapsUnavailableError;
