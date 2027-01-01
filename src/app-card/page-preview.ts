import { createHash } from 'node:crypto';
import { capturePagePictures } from './page-picture.js';
import { debug } from '../debug/log.js';
import { join } from 'node:path';
import { createInstantAppStore } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import type { AppChangeBuildInput, AppChangeBuildOutput } from './change.js';
import type { AppCardSources } from './list.js';

export async function buildPagePreview(input: AppChangeBuildInput, sources: AppCardSources): Promise<AppChangeBuildOutput> {
  if (!input.app.id.startsWith('page:')) throw new Error('App preview builder is unavailable for this app');
  const slug = input.app.id.slice(5);
  const store = createInstantAppStore(join(sources.root, 'instant-apps'), instantAppsPolicy());
  const before = store.read(slug);
  const page = store.page(slug);
  if (!before || !page || String(before.current) !== input.baseVersionId) throw new Error('The live app changed; try again');
  const generate = sources.changePage ?? (async ({ sentence, page }: { sentence: string; page: string }) => {
    const { streamLLM } = await import('../llm.js');
    return streamLLM([
      { role: 'system', content: 'Update the supplied HTML app according to the request. Preserve existing data access and return only the complete HTML document, with no markdown.' },
      { role: 'user', content: `Request: ${sentence}\n\nExisting HTML:\n${page}` },
    ], () => {});
  });
  const html = (await generate({ sentence: input.sentence, page })).trim();
  if (html === page) throw new Error('The app preview did not change');
  if (store.read(slug)?.current !== before.current || store.page(slug) !== page) throw new Error('The live app changed; try again');
  const saved = store.preview(slug, html, before.current);
  if (!saved.ok) throw new Error(`Cannot create app preview: ${saved.error}`);
  try { await capturePagePictures(sources.root, slug, saved.version, html); }
  catch (error) { debug.log('app-card', 'picture.capture-failed', { slug, version: saved.version, error: String(error) }, { level: 'warn' }); }
  return {
    previewVersionId: String(saved.version),
    previewFingerprint: createHash('sha256').update(html).digest('hex'),
    previewUrl: `/app/apps/run/?app=${encodeURIComponent(slug)}&version=${saved.version}`,
    touchedDocuments: [],
  };
}
