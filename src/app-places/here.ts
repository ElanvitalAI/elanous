import type { createInstantAppStore } from '../instant-apps/store.js';
import { buildPagePreview } from '../app-card/page-preview.js';
import type { PagePlace } from './place.js';

type PageStore = ReturnType<typeof createInstantAppStore>;

/** Page versions on this computer use the existing atomic store operations. */
export function herePage(store: PageStore, slug: string): PagePlace {
  return {
    check: (kind, act) => kind === 'page' && (act === 'preview' || act === 'publish' || act === 'rollback')
      ? { ok: true }
      : { ok: false, reason: 'This computer cannot perform this action for this kind of app yet.' },
    preview: (input, sources) => buildPagePreview(input, sources),
    publish: (version: number, base: number, sha: string) => store.publishPreview(slug, version, base, sha),
    rollback: (current: number, previous: number) => store.rollback(slug, current, previous),
  };
}
