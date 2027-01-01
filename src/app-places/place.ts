import type { createInstantAppStore } from '../instant-apps/store.js';
import type { AppChangeBuildInput, AppChangeBuildOutput } from '../app-card/change.js';
import type { AppCardSources } from '../app-card/list.js';
import type { AppKind } from '../app-card/card.js';

export type PlaceAct = 'preview' | 'publish' | 'rollback' | 'stop' | 'start' | 'logs' | 'values' | 'numbers' | 'address' | 'cost';
export type PlaceCapability = { readonly ok: true } | { readonly ok: false; readonly reason: string };

type PageStore = ReturnType<typeof createInstantAppStore>;

/** Version operations on one page app, preserving the backing store's results. */
export interface PagePlace {
  check(kind: AppKind, act: PlaceAct): PlaceCapability;
  preview(input: AppChangeBuildInput, sources: AppCardSources): Promise<AppChangeBuildOutput>;
  publish(version: number, base: number, sha: string): ReturnType<PageStore['publishPreview']>;
  rollback(current: number, previous: number): ReturnType<PageStore['rollback']>;
}
