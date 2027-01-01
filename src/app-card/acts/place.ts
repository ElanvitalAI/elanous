import { join } from 'node:path';
import { instantAppsPolicy } from '../../instant-apps/abilities.js';
import { createInstantAppStore } from '../../instant-apps/store.js';
import { herePage } from '../../app-places/here.js';
import type { PagePlace } from '../../app-places/place.js';
import type { AppCardSources } from '../list.js';

export function pagePlace(source: AppCardSources, slug: string): PagePlace {
  return source.pagePlace?.(slug) ?? herePage(createInstantAppStore(join(source.root, 'instant-apps'), instantAppsPolicy()), slug);
}
