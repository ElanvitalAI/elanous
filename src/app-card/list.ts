// A read-only projection. None of the stores is repaired by viewing this list.
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { createInstantAppStore } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import type { AppLifecycleStore } from '../nexus/apps/app-db.js';
import type { AppLifecycleSnapshot } from '../nexus/apps/app-lifecycle-ledger.js';
import type { AppSimulationStore } from '../nexus/apps/app-simulation-db.js';
import type { AppVersionStore } from '../nexus/apps/app-versions.js';
import type { NexusAppHost } from '../nexus/apps/app-host.js';
import type { AppScheduledJobsService } from '../nexus/apps/app-scheduled-jobs.js';
import type { ObjectStore } from '../storage/object-store.js';
import { publicAppAddress, simulationPreviewAddress } from '../nexus/apps/console-address.js';
import type { AppCard, AppKind, AppState } from './card.js';
import type { AppCardJobsService } from './acts/jobs.js';
import type { PagePlace } from '../app-places/place.js';
import { actionsForKind } from './acts.js';
import { observedState } from '../app-run/state.js';
import { readInstantAiUsage, shownInstantAiUsage } from '../instant-apps/ai-usage.js';
import { readAppCommitBuilds } from './on-commit.js';
import { appLinkGrade } from '../nexus/api/design-link.js';
import { gradeDisplay } from './grade.js';
import { planLines, type PlanUsage } from './plan-lines.js';

export interface AppCardSources {
  readonly root: string;
  /** Optional isolated link directory; production uses the configured directory. */
  readonly linkDir?: string;
  readonly appsDir?: string;
  /** Trusted origin of the local Nexus listener for commit hooks. */
  readonly commitOrigin?: string;
  readonly host: Pick<NexusAppHost, 'slugs' | 'getManifest'> & Partial<Pick<NexusAppHost, 'protectionStatus' | 'setProtection' | 'clearProtection' | 'createPerson' | 'listPeople' | 'removePerson' | 'mountDirectory' | 'limitSnapshot' | 'blockVisitorForDay' | 'readNumbers' | 'readRunLogs' | 'sleepState'>>;
  readonly lifecycles: () => readonly AppLifecycleSnapshot[];
  readonly versions: () => AppVersionStore;
  readonly lifecycleStore?: () => AppLifecycleStore;
  readonly simulations?: () => AppSimulationStore;
  readonly thumbnails?: ObjectStore;
  readonly projectApps?: (projectId: string) => readonly string[];
  readonly userSlug?: string;
  readonly scheduledJobs?: AppScheduledJobsService;
  readonly jobs?: AppCardJobsService;
  readonly changePage?: (input: { readonly sentence: string; readonly page: string }) => Promise<string>;
  readonly pagePlace?: (slug: string) => PagePlace;
  readonly workCounts?: (slug: string) => { readonly remaining: number; readonly failed: number } | undefined;
  /** Read-only server facts; omitted values fall back to local observations. */
  readonly planUsage?: () => PlanUsage | null | undefined;
  /** Read-only local facts collected by the app's own computer. */
  readonly localPlanUsage?: () => PlanUsage;
}

const stateFor = (status: AppLifecycleSnapshot['status']): AppState => {
  switch (status) {
    case 'draft': return 'draft';
    case 'live': return 'checking'; // A lifecycle event is not a health observation.
    case 'paused': return 'asleep';
    case 'trashed': case 'purged': return 'put-away';
  }
};

export function listAppCards(source: AppCardSources, origin: string): AppCard[] {
  const snapshots = source.lifecycles();
  const localPlanUsage: PlanUsage = source.localPlanUsage?.() ?? { appSlotsUsed: snapshots.length };
  const serverPlanUsage = source.planUsage?.() ?? null;
  const publicationPlanLines = planLines(serverPlanUsage, localPlanUsage, true);
  const byId = new Map(snapshots.map(snapshot => [snapshot.appId, snapshot]));
  const ids = new Set([...source.host.slugs, ...byId.keys()]);
  const pages = createInstantAppStore(join(source.root, 'instant-apps'), instantAppsPolicy());
  const pageCards: AppCard[] = pages.list().filter(app => !ids.has(app.slug)).map(app => {
    const version = app.versions.find(v => v.n === app.current);
    const readable = !!version && pages.page(app.slug) !== null;
    const previewVersions = app.versions.filter(v => v.preview === true && v.n !== app.current && v.base !== undefined && pages.page(app.slug, v.n) !== null)
      .map(v => ({ version: v.n, base: v.base!, sha: v.sha, address: new URL(`/app/apps/run/?app=${encodeURIComponent(app.slug)}&version=${v.n}`, origin).href }));
    const preview = [...previewVersions].reverse().find(v => v.base === app.current);
    const previewPage = !!preview;
    // a build made on a commit of the person's own hand has its own preview address (APPS-BUILD-ON-PUSH)
    const commitBuild = preview ? readAppCommitBuilds(source.root, app.slug).find(b => b.versionId === String(preview.version) && b.status === 'preview') : undefined;
    const instantAiUsage = shownInstantAiUsage(readInstantAiUsage(join(source.root, 'instant-apps'), app.slug));
    return {
      id: `page:${app.slug}`, title: app.title, kind: 'page', state: readable ? previewPage ? 'preview' : 'live' : 'failing',
      liveVersion: String(app.current), address: new URL(`/app/apps/run/?app=${encodeURIComponent(app.slug)}`, origin).href,
      previewAddress: commitBuild?.previewAddress ? new URL(commitBuild.previewAddress, origin).href : preview?.address ?? null,
      ...(preview ? { previewVersion: { version: preview.version, base: preview.base, sha: preview.sha } } : {}),
      previewVersions,
      runtimeLocation: 'this computer', changedAt: app.versions.at(-1)?.at ?? null,
      availableActions: [...actionsForKind('page'), 'grade'], versionCount: app.versions.length,
      grade: gradeDisplay(appLinkGrade(app.slug, source.linkDir)),
      instantAiUsage,
      planLines: publicationPlanLines,
      ...(!readable ? { reason: `Instant app store says current version is ${app.current}; its version file is missing or not recorded.` } : {}),
    };
  });
  const store = source.versions();
  try {
    const hosted: AppCard[] = [...ids].map(slug => {
      const manifest = source.host.getManifest(slug);
      const lifecycle = byId.get(slug);
      const versions = store.list(slug);
      const liveVersion = lifecycle?.currentVersion ?? null;
      const checkpoint = liveVersion === null ? undefined : versions.find(v => v.versionId === liveVersion && v.environment === 'live');
      const conflicts: string[] = [];
      const gitWarning = existsSync(join(source.appsDir ?? join(source.root, 'apps'), slug, '.elanous-git-unavailable'))
        ? 'Git is unavailable here; manual commits cannot trigger builds on this computer.' : undefined;
      if (!manifest) conflicts.push(`App host has no manifest; lifecycle ledger ${lifecycle ? `says ${lifecycle.status}` : 'has no record'}.`);
      if (!lifecycle) conflicts.push(`App host ${manifest ? 'has a manifest' : 'has no manifest'}; lifecycle ledger has no record.`);
      if (!liveVersion && versions.some(v => v.environment === 'live')) conflicts.push('Lifecycle ledger has no live version; version store has live checkpoints.');
      if (liveVersion && !checkpoint) conflicts.push(`Lifecycle ledger says live version ${liveVersion}; version store has no matching live checkpoint.`);
      if (manifest?.version && liveVersion && manifest.version !== liveVersion) conflicts.push(`App host says version ${manifest.version}; lifecycle ledger says ${liveVersion}.`);
      const grewFromPage = pages.read(slug) !== null;
      let address: string | null = null, previewAddress: string | null = null;
      if (grewFromPage) {
        address = new URL(`/app/apps/run/?app=${encodeURIComponent(slug)}`, origin).href;
      } else if (manifest && source.userSlug) {
        try { address = publicAppAddress({ appSlug: slug, userSlug: source.userSlug }); } catch { /* no valid public address */ }
        try { previewAddress = simulationPreviewAddress({ appSlug: slug, userSlug: source.userSlug }); } catch { /* no valid preview address */ }
      } else if (manifest) {
        const url = new URL(origin);
        if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
          address = `http://${slug}.app.localhost${url.port ? `:${url.port}` : ''}`;
        }
      }
      const protectionStatus = source.host.protectionStatus;
      const protection = manifest && protectionStatus ? {
        preview: protectionStatus(slug, 'preview'),
        live: protectionStatus(slug, 'live'),
      } : undefined;
      const hasDatabase = !!manifest && ('tables' in manifest || 'rpc' in manifest);
      const kind: AppKind = manifest?.kind ?? (grewFromPage && hasDatabase ? 'service' : 'site');
      const observation = lifecycle?.status === 'live' ? observedState(source.root, slug) : undefined;
      const hostSleep = lifecycle?.status === 'live' ? source.host.sleepState?.(slug) : undefined;
      const health = observation?.lastHealth;
      const now = Date.now();
      const healthFresh = observation && health && (observation.aliveSince === undefined || health.at >= observation.aliveSince)
        && now >= health.at && now - health.at < observation.healthPeriodMs;
      const observed = hostSleep?.asleep ? 'asleep'
        : observation?.state === 'alive'
          ? !healthFresh ? 'checking' : health.ok ? 'live' : 'failing'
          : observation?.state;
      const since = hostSleep?.asleep ? hostSleep.since ?? observation?.asleepSince ?? observation?.observedAt
        : observation?.state === 'alive' && healthFresh && !health.ok ? health.at
          : observation?.state === 'alive' && healthFresh ? observation.aliveSince ?? observation.observedAt
            : observation?.state === 'asleep' ? observation.asleepSince ?? observation.observedAt
              : observation?.observedAt;
      const workCounts = source.workCounts?.(slug);
      return {
        id: `hosted:${slug}`, title: manifest?.title ?? slug, kind,
        state: conflicts.length ? 'failing' : observed ?? stateFor(lifecycle!.status), liveVersion, address, previewAddress,
        runtimeLocation: manifest ? 'this computer' : null, changedAt: since === undefined ? lifecycle?.latestEvent.occurredAt ?? null : new Date(since).toISOString(),
        ...(observation ? { restartsToday: new Date(observation.observedAt).toDateString() === new Date(Date.now()).toDateString() ? observation.restartsToday : 0 } : {}),
        ...(workCounts ? { workCounts } : {}),
        availableActions: actionsForKind(kind), versionCount: versions.length,
        ...(protection ? { protection } : {}),
        planLines: publicationPlanLines,
        ...(conflicts.length || gitWarning ? { reason: [...conflicts, ...(gitWarning ? [gitWarning] : [])].join(' ') } : {}),
      };
    });
    return [...pageCards, ...hosted];
  } finally { store.close(); }
}
