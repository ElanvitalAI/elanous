'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useDaemon } from '@/components/providers/DaemonProvider';
import {
  computeStorageMeter,
  computeTrialBadge,
  fallbackPersonalSpaceFromApps,
  normalizeSpaceHomeSnapshot,
  selectActiveSpace,
  type FallbackDaemonAppRow,
  type SpaceEntry,
  type SpaceHomeSnapshot,
} from '@/lib/space-home';

const badgeToneClass: Record<'info' | 'warning' | 'danger', string> = {
  info: 'border-primary/30 bg-primary/10 text-primary',
  warning: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  danger: 'border-destructive/40 bg-destructive/10 text-destructive',
};

const barToneClass: Record<'normal' | 'warning' | 'full' | 'unbounded', string> = {
  normal: 'bg-primary',
  warning: 'bg-amber-500',
  full: 'bg-destructive',
  unbounded: 'bg-muted-foreground/40',
};

function appStatusLabel(status: 'live' | 'simulation' | 'draft' | undefined): string {
  if (status === 'live') return 'Live';
  if (status === 'simulation') return 'Simulation';
  return 'Draft';
}

export default function SpaceHomePage() {
  const { client } = useDaemon();
  const [snapshot, setSnapshot] = useState<SpaceHomeSnapshot | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'offline'>('loading');

  useEffect(() => {
    let active = true;
    setLoadState('loading');
    const load = async () => {
      try {
        const raw = await client.fetchJson<unknown>('/v1/space/home');
        const normalized = normalizeSpaceHomeSnapshot(raw);
        if (!active) return;
        if (normalized && normalized.spaces.length > 0) {
          setSnapshot(normalized);
          setSelectedId(normalized.defaultSpaceId ?? normalized.spaces[0]!.id);
          setLoadState('ready');
          return;
        }
      } catch {
        // Fall through to /v1/apps so Personal Space works on daemons before org ledger lands.
      }
      try {
        const { apps } = await client.fetchJson<{ apps?: FallbackDaemonAppRow[] }>('/v1/apps');
        if (!active) return;
        const fallback = fallbackPersonalSpaceFromApps(Array.isArray(apps) ? apps : []);
        setSnapshot(fallback);
        setSelectedId(fallback.defaultSpaceId ?? 'personal');
        setLoadState('ready');
      } catch {
        if (!active) return;
        setSnapshot(null);
        setLoadState('offline');
      }
    };
    void load();
    return () => { active = false; };
  }, [client]);

  const spaces: readonly SpaceEntry[] = snapshot?.spaces ?? [];
  const activeSpace = selectActiveSpace(spaces, selectedId, snapshot?.defaultSpaceId);
  const storageMeter = computeStorageMeter(activeSpace?.storage);
  const trialBadge = activeSpace ? computeTrialBadge(activeSpace) : null;

  return (
    <main data-testid="space-home" className="mx-auto w-full max-w-5xl space-y-6 px-5 py-10 sm:py-16">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.18em] text-primary">Elanous · Space Home</p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">
            {activeSpace ? activeSpace.displayName : 'Space Home'}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Switch between your personal workspace and organization spaces, review shared apps, and monitor storage and trial status.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {activeSpace?.role && (
            <span
              data-testid="space-role-badge"
              className="rounded-full border border-border bg-muted px-3 py-1 text-xs font-medium text-foreground"
            >
              {activeSpace.role === 'org-admin' ? 'Org Admin' : 'Member'}
            </span>
          )}
          {trialBadge && (
            <span
              data-testid="space-trial-badge"
              className={`rounded-full border px-3 py-1 text-xs font-medium ${badgeToneClass[trialBadge.tone]}`}
            >
              {trialBadge.label}
            </span>
          )}
        </div>
      </header>

      {loadState === 'loading' && (
        <p role="status" className="text-sm text-muted-foreground">Loading space…</p>
      )}

      {loadState === 'offline' && (
        <section role="status" className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
          <h2 className="font-semibold text-foreground">Daemon not connected</h2>
          <p className="mt-1">Connect your local daemon to load personal and organization spaces, apps, and storage usage.</p>
          <div className="mt-4">
            <Link href="/settings" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
              Open Settings
            </Link>
          </div>
        </section>
      )}

      {loadState === 'ready' && activeSpace && (
        <>
          <section aria-label="Space switcher" className="flex flex-wrap gap-2" role="tablist">
            {spaces.map((space) => {
              const selected = space.id === activeSpace.id;
              return (
                <button
                  key={space.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`space-tab-${space.id}`}
                  onClick={() => setSelectedId(space.id)}
                  className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-medium transition-colors ${
                    selected
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-card text-foreground hover:bg-muted'
                  }`}
                >
                  <span>{space.displayName}</span>
                  <span className={`text-xs ${selected ? 'text-primary-foreground/80' : 'text-muted-foreground'}`}>
                    {space.kind === 'org' ? 'Org' : 'Personal'}
                  </span>
                </button>
              );
            })}
          </section>

          {trialBadge?.detail && (activeSpace.status === 'grace' || activeSpace.status === 'suspended') && (
            <section
              role="alert"
              data-testid="space-status-banner"
              className={`rounded-xl border p-4 text-sm ${badgeToneClass[trialBadge.tone]}`}
            >
              <p className="font-semibold">{trialBadge.label}</p>
              <p className="mt-1">{trialBadge.detail}</p>
            </section>
          )}

          <section data-testid="space-storage-card" className="rounded-xl border border-border bg-card p-5 shadow-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold">Storage Usage</h2>
                <p className="text-xs text-muted-foreground">
                  {activeSpace.kind === 'org' ? 'Shared organization bucket usage' : 'Personal space storage usage'}
                </p>
              </div>
              <p data-testid="space-storage-summary" className="text-sm font-medium text-foreground">
                {storageMeter.limitLabel
                  ? `${storageMeter.usedLabel} / ${storageMeter.limitLabel} (${storageMeter.percent}%)`
                  : `${storageMeter.usedLabel} · Quota managed by plan`}
              </p>
            </div>
            <div
              role="progressbar"
              aria-label="Storage usage"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={storageMeter.percent ?? 0}
              className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                className={`h-full rounded-full transition-all ${barToneClass[storageMeter.level]}`}
                style={{ width: `${storageMeter.percent ?? 0}%` }}
              />
            </div>
            {storageMeter.level === 'warning' && (
              <p data-testid="space-storage-warning" className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                Storage usage is at or above 90%. Review files or contact your organization admin.
              </p>
            )}
            {storageMeter.level === 'full' && (
              <p data-testid="space-storage-full" className="mt-2 text-xs text-destructive">
                Storage limit reached. Existing files stay readable, but new uploads are paused until space is freed.
              </p>
            )}
            {trialBadge?.detail && activeSpace.status !== 'grace' && activeSpace.status !== 'suspended' && (
              <p className="mt-2 text-xs text-muted-foreground">
                {trialBadge.label} · {trialBadge.detail}
              </p>
            )}
          </section>

          <section data-testid="space-apps-section" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">
                  {activeSpace.kind === 'org' ? 'Shared Organization Apps' : 'My Apps'}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {activeSpace.kind === 'org'
                    ? 'Web apps open directly without installation; local plugins install once on desktop.'
                    : 'Apps deployed to your personal space under elanous.app.'}
                </p>
              </div>
              <Link
                href="/apps"
                className="rounded-lg border border-border bg-card px-3.5 py-2 text-sm font-medium hover:bg-muted"
              >
                Open App Studio
              </Link>
            </div>

            {activeSpace.apps.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                {activeSpace.kind === 'org'
                  ? 'No apps have been shared with this organization yet.'
                  : 'No personal apps yet. Create and deploy one from App Studio.'}
              </p>
            ) : (
              <ul aria-label="Space apps" className="grid gap-4 md:grid-cols-2">
                {activeSpace.apps.map((app) => (
                  <li key={app.slug}>
                    <article className="flex h-full flex-col justify-between gap-4 rounded-xl border border-border bg-card p-5 shadow-sm">
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-base font-semibold">{app.name}</h3>
                          <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                            {app.kind === 'plugin' ? 'Plugin' : 'Web App'}
                          </span>
                        </div>
                        <p className="mt-1 text-sm text-muted-foreground">{app.description || `/${app.slug}`}</p>
                        {app.author && (
                          <p className="mt-2 text-xs text-muted-foreground">By {app.author}</p>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-border pt-3 text-xs">
                        <span className="font-medium text-muted-foreground">{appStatusLabel(app.status)}</span>
                        {app.href ? (
                          <a
                            href={app.href}
                            className="font-medium text-primary underline-offset-4 hover:underline"
                          >
                            {app.kind === 'plugin' ? 'Install on Desktop' : 'Open App'}
                          </a>
                        ) : (
                          <Link
                            href="/apps"
                            className="font-medium text-primary underline-offset-4 hover:underline"
                          >
                            View in Studio
                          </Link>
                        )}
                      </div>
                    </article>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Space sections" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <article className="rounded-xl border border-border bg-card p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Space Market</p>
              <p className="mt-1 text-sm text-foreground">
                {activeSpace.kind === 'org' ? 'Browse public & internal plugins' : 'Browse public plugins'}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">/space/market</p>
            </article>
            <article className="rounded-xl border border-border bg-card p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Publish</p>
              <p className="mt-1 text-sm text-foreground">
                {activeSpace.kind === 'org' ? 'List to org or submit publicly' : 'Submit to public market'}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">/space/publish</p>
            </article>
            <article className="rounded-xl border border-border bg-card p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Shared Files</p>
              <p className="mt-1 text-sm text-foreground">
                {activeSpace.kind === 'org' ? 'Organization shared bucket' : 'Personal storage folder'}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">/space/files</p>
            </article>
            {activeSpace.role === 'org-admin' && (
              <article data-testid="space-admin-card" className="rounded-xl border border-border bg-card p-4">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Org Admin</p>
                <p className="mt-1 text-sm text-foreground">Members, signup codes, quota & trial</p>
                <p className="mt-2 text-xs text-muted-foreground">/space/admin</p>
              </article>
            )}
          </section>
        </>
      )}
    </main>
  );
}
