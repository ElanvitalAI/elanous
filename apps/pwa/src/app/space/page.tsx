'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { CompanySpaceJoinForm } from './CompanySpaceJoinForm';
import { SpaceDesignLock } from '@/components/space/SpaceDesignLock';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords, type Words } from '@/lib/screen-words';
import { PageFrame } from '@/components/shell/PageFrame';
import { PlainError } from '@/components/shell/PlainError';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
import {
  createSpaceGoal,
  decideSpaceGoalApproval,
  DELIVERABLE_LABELS,
  fetchSpaceGoals,
  GOAL_DELIVERABLE_KINDS,
  type GoalDeliverableKind,
  type MemberGoalTabView,
} from '@/lib/space-goal';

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

/** A sentence of lib/space-home with a number or a date inside («Free Trial · 3 days left», «Ends 2027-01-04»), in the person's language. */
function trialWords(text: string, t: Words): string {
  const days = /^Free Trial · (\d+) days left$/u.exec(text);
  if (days) return t('Free Trial · {count} days left', { count: days[1]! });
  const date = /^(Ended|Ends) (.+)$/u.exec(text);
  if (date) return t(`${date[1]} {date}`, { date: date[2]! });
  return t(text);
}

export default function SpaceHomePage() {
  const t = useWords();
  const { client } = useDaemon();
  const { desktop } = useDesktopShell();
  const [confirmedSpaces, setConfirmedSpaces] = useState<readonly SpaceEntry[]>([]);
  const [snapshot, setSnapshot] = useState<SpaceHomeSnapshot | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    try { setSelectedId(window.localStorage.getItem('elanous.active-space')); } catch { /* storage is optional */ }
  }, []);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'offline'>('loading');
  const [activeViewTab, setActiveViewTab] = useState<'overview' | 'goal'>('overview');
  const [goalView, setGoalView] = useState<MemberGoalTabView | null>(null);
  const [goalLoading, setGoalLoading] = useState(false);
  const [goalError, setGoalError] = useState<string | null>(null);
  const [goalLineInput, setGoalLineInput] = useState('');
  const [goalDeliverable, setGoalDeliverable] = useState<'auto' | GoalDeliverableKind>('auto');
  const [goalPilot, setGoalPilot] = useState(false);
  const [goalSubmitting, setGoalSubmitting] = useState(false);
  const [goalBusyRunId, setGoalBusyRunId] = useState<string | null>(null);
  const [appLaunchStatus, setAppLaunchStatus] = useState<Record<string, 'success' | 'error'>>({});

  const handleRunApp = (slug: string, href: string) => {
    let opened: Window | null = null;
    try {
      opened = window.open(href, '_blank', 'noopener,noreferrer');
    } catch {
      opened = null;
    }
    setAppLaunchStatus((prev) => ({ ...prev, [slug]: opened ? 'success' : 'error' }));
  };

  useEffect(() => {
    let active = true;
    setLoadState('loading');
    const load = async () => {
      try {
        const raw = await client.fetchJson<unknown>('/v1/space/home', { credentials: 'include' });
        const normalized = normalizeSpaceHomeSnapshot(raw);
        if (!active) return;
        if (normalized && normalized.spaces.length > 0) {
          setSnapshot(normalized);
          setSelectedId(current => current ?? normalized.defaultSpaceId ?? normalized.spaces[0]!.id);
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
        setSelectedId(current => current ?? fallback.defaultSpaceId ?? 'personal');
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

  const homeSpaces = snapshot?.spaces ?? [];
  const spaces = [
    ...homeSpaces.map(space => {
      const confirmed = confirmedSpaces.find(org => org.id === space.id && space.kind === 'org');
      return confirmed ? { ...space, ...confirmed, apps: space.apps } : space;
    }),
    ...confirmedSpaces.filter(org => !homeSpaces.some(space => space.id === org.id)),
  ];
  const activeSpace = selectActiveSpace(spaces, selectedId, snapshot?.defaultSpaceId);
  useEffect(() => {
    if (!snapshot || !activeSpace) return;
    try {
      if (activeSpace.kind === 'org') window.localStorage.setItem('elanous.active-space', activeSpace.id);
      else window.localStorage.removeItem('elanous.active-space');
    } catch { /* storage is optional */ }
  }, [snapshot, activeSpace?.id]);
  const membershipOnly = activeSpace?.kind === 'org' && !homeSpaces.some(space => space.id === activeSpace.id);
  const storageMeter = computeStorageMeter(activeSpace?.storage);
  const trialBadge = activeSpace ? computeTrialBadge(activeSpace) : null;
  const isReadOnlySpace = activeSpace?.status === 'grace' || activeSpace?.status === 'suspended';

  useEffect(() => {
    if (activeViewTab !== 'goal' || !activeSpace || membershipOnly) return;
    let active = true;
    setGoalLoading(true);
    setGoalError(null);
    void fetchSpaceGoals(client, activeSpace.id)
      .then((view) => {
        if (active) setGoalView(view);
      })
      .catch((error) => {
        if (active) setGoalError(error instanceof Error ? error.message : 'Unable to load goals');
      })
      .finally(() => {
        if (active) setGoalLoading(false);
      });
    return () => { active = false; };
  }, [activeViewTab, activeSpace?.id, client, membershipOnly]);

  const handleGoalSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeSpace) return;
    const goalLine = goalLineInput.trim();
    if (!goalLine || goalSubmitting) return;
    setGoalSubmitting(true);
    setGoalError(null);
    try {
      const created = await createSpaceGoal(client, {
        spaceId: activeSpace.id,
        goalLine,
        ...(goalDeliverable !== 'auto' ? { deliverable: goalDeliverable } : {}),
        pilot: isReadOnlySpace ? true : goalPilot,
      });
      setGoalView(created.view);
      setGoalLineInput('');
    } catch (error) {
      setGoalError(error instanceof Error ? error.message : 'Failed to start goal');
    } finally {
      setGoalSubmitting(false);
    }
  };

  const handleApprovalDecision = async (runId: string, decision: 'approved' | 'rejected') => {
    if (!activeSpace || goalBusyRunId) return;
    setGoalBusyRunId(runId);
    setGoalError(null);
    try {
      const updated = await decideSpaceGoalApproval(client, {
        spaceId: activeSpace.id,
        runId,
        decision,
      });
      setGoalView(updated.view);
    } catch (error) {
      setGoalError(error instanceof Error ? error.message : 'Failed to update approval');
    } finally {
      setGoalBusyRunId(null);
    }
  };

  // Only the program's own name for the personal space is a word of ours; a company's name stays as it was typed.
  const spaceName = (space: { readonly kind: string; readonly displayName: string }) => (space.kind === 'personal' ? t(space.displayName) : space.displayName);
  return (
    <main data-testid="space-home">
      <PageFrame
        width="wide"
        title={activeSpace ? spaceName(activeSpace) : t('Space Home')}
        lead={t('The apps, files and goals of this space.')}
        actions={(
          <>
            {activeSpace?.role && (
              <span data-testid="space-role-badge" className="text-xs text-muted-foreground">
                {activeSpace.role === 'org-admin' ? t('Org Admin') : t('Member')}
              </span>
            )}
            {trialBadge && (
              <span
                data-testid="space-trial-badge"
                className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${badgeToneClass[trialBadge.tone]}`}
              >
                {trialWords(trialBadge.label, t)}
              </span>
            )}
          </>
        )}
      >

      {snapshot?.companySignInRequired && <p role="status" className="rounded-lg border border-border bg-card p-4 text-sm">
        {t('Sign in with Google to open company spaces.')}
      </p>}

      {loadState === 'loading' && !activeSpace && (
        <p role="status" className="text-sm text-muted-foreground">{t('Loading…')}</p>
      )}

      {loadState === 'offline' && !activeSpace && (
        <section role="status" className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
          <h2 className="font-semibold text-foreground">{t('Daemon not connected')}</h2>
          <p className="mt-1">{t('Elanous is not answering, so your spaces cannot be shown. Start Elanous, or check the connection in Settings.')}</p>
          <Link href="/settings#bearer-token" className="mt-2 inline-block text-sm text-link underline underline-offset-4">
            {t('Open Settings')}
          </Link>
        </section>
      )}

      {activeSpace && (
        <>
          <section aria-label={t('Space switcher')} className="flex flex-wrap gap-2" role="tablist">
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
                  className={`inline-flex h-8 items-center gap-2 rounded-lg border px-2.5 text-[13px] font-medium transition-colors ${
                    selected
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-card text-foreground hover:bg-muted'
                  }`}
                >
                  <span>{spaceName(space)}</span>
                  <span className={`text-xs ${selected ? 'text-primary-foreground/80' : 'text-muted-foreground'}`}>
                    {space.kind === 'org' ? t('Company') : t('Personal')}
                  </span>
                </button>
              );
            })}
          </section>

          {activeSpace.kind === 'org' && <SpaceDesignLock key={activeSpace.id} client={client} spaceId={activeSpace.id} />}
          {membershipOnly ? (
            <p className="text-sm text-muted-foreground">{t('You are a member of this company space. What is in it cannot be shown yet.')}</p>
          ) : (
            <>
          <nav aria-label={t('Parts of this space')} className="flex flex-wrap gap-2 border-b border-border pb-2" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeViewTab === 'overview'}
              data-testid="space-view-tab-overview"
              onClick={() => setActiveViewTab('overview')}
              className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                activeViewTab === 'overview'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              {t('Overview')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeViewTab === 'goal'}
              data-testid="space-view-tab-goal"
              onClick={() => setActiveViewTab('goal')}
              className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                activeViewTab === 'goal'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              {t('Goal')}
            </button>
          </nav>

          {trialBadge?.detail && (activeSpace.status === 'grace' || activeSpace.status === 'suspended') && (
            <section
              role="alert"
              data-testid="space-status-banner"
              className={`rounded-lg border p-4 text-sm ${badgeToneClass[trialBadge.tone]}`}
            >
              <p className="font-semibold">{trialWords(trialBadge.label, t)}</p>
              <p className="mt-1">{trialWords(trialBadge.detail, t)}</p>
            </section>
          )}

          {activeViewTab === 'goal' ? (
            <section data-testid="space-goal-tab" className="space-y-4">
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold">{t('Give this space a goal')}</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t('One sentence is enough. Elanous plans it, does it and shows the proof.')}
                    </p>
                  </div>
                  <p className="text-xs text-muted-foreground">{GOAL_DELIVERABLE_KINDS.map((kind) => t(DELIVERABLE_LABELS[kind])).join(' · ')}</p>
                </div>

                <form data-testid="goal-composer-form" onSubmit={handleGoalSubmit} className="mt-4 space-y-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      data-testid="goal-line-input"
                      type="text"
                      value={goalLineInput}
                      onChange={(e) => setGoalLineInput(e.target.value)}
                      aria-label={t('Goal')}
                      placeholder={t('For example: write the launch post')}
                      className="flex-1"
                    />
                    <select
                      data-testid="goal-deliverable-select"
                      aria-label={t('What should come out')}
                      value={goalDeliverable}
                      onChange={(e) => setGoalDeliverable(e.target.value as 'auto' | GoalDeliverableKind)}
                      className="h-8 rounded-lg border border-input bg-card px-2.5 text-sm"
                    >
                      <option value="auto">{t('Let Elanous choose')}</option>
                      {GOAL_DELIVERABLE_KINDS.map((kind) => (
                        <option key={kind} value={kind}>{t(DELIVERABLE_LABELS[kind])}</option>
                      ))}
                    </select>
                    <Button
                      data-testid="goal-submit-button"
                      type="submit"
                      disabled={goalSubmitting || !goalLineInput.trim()}
                    >
                      {goalSubmitting ? t('Running…') : t('Start')}
                    </Button>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                    <input
                      data-testid="goal-pilot-checkbox"
                      type="checkbox"
                      checked={isReadOnlySpace ? true : goalPilot}
                      disabled={isReadOnlySpace}
                      onChange={(e) => setGoalPilot(e.target.checked)}
                    />
                    <span>
                      {isReadOnlySpace
                        ? t('Only a rehearsal is possible now, because this space is read-only. Nothing outside is changed.')
                        : t('Rehearsal only: nothing outside is changed')}
                    </span>
                  </label>
                </form>

                {goalError && (
                  <PlainError data-testid="goal-error" className="mt-3" raw={goalError}>{t('That did not work. Your goal is still in the box; try again in a moment.')}</PlainError>
                )}
                {goalView && (
                  <p data-testid="goal-summary-line" className="mt-3 text-xs font-medium text-muted-foreground">
                    {t(goalView.summaryLine)}
                  </p>
                )}
              </div>

              {goalLoading && !goalView && (
                <p role="status" className="text-sm text-muted-foreground">{t('Loading…')}</p>
              )}

              {goalView && goalView.runs.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {t('No goal yet. Write one above to start.')}
                </p>
              )}

              {goalView && goalView.runs.length > 0 && (
                <ul aria-label={t('Goals so far')} className="space-y-3">
                  {[...goalView.runs].reverse().map((run) => (
                    <li
                      key={run.runId}
                      data-testid={`goal-run-${run.runId}`}
                      className="space-y-3 rounded-lg border border-border bg-card p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-foreground">{run.graph.goalLine}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {run.runId} · {t(DELIVERABLE_LABELS[run.graph.deliverable])} · {t('external effects: {count}', { count: run.externalEffectsExecuted })}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {run.graph.pilot && (
                            <span className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
                              {t('Rehearsal')}
                            </span>
                          )}
                          <span
                            data-testid={`goal-status-${run.runId}`}
                            className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                              run.status === 'completed'
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : run.status === 'cancelled'
                                  ? 'border-destructive/40 bg-destructive/10 text-destructive'
                                  : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {t(run.status)}
                          </span>
                        </div>
                      </div>

                      <div aria-label={t('Steps')} className="flex flex-wrap items-center gap-1.5 text-xs">
                        {run.graph.nodes.map((node, index) => {
                          const done = run.completedNodes.includes(node.id);
                          return (
                            <span key={node.id} className="inline-flex items-center gap-1">
                              <span
                                className={`rounded border px-2 py-0.5 ${
                                  done
                                    ? 'border-primary/30 bg-primary/10 text-foreground'
                                    : 'border-border bg-muted text-muted-foreground'
                                }`}
                              >
                                {node.stage}
                              </span>
                              {index < run.graph.nodes.length - 1 && (
                                <span className="text-muted-foreground">→</span>
                              )}
                            </span>
                          );
                        })}
                      </div>

                      <div
                        data-testid={`goal-evidence-card-${run.runId}`}
                        className="rounded-lg bg-muted/40 p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">{run.evidenceCard.title}</span>
                          <span className="font-medium text-primary">
                            {run.evidenceCard.verified ? t('Verified Evidence') : t('Not checked yet')}
                          </span>
                        </div>
                        <p className="mt-1 text-muted-foreground">{run.evidenceCard.summary}</p>
                        <p className="mt-1 text-muted-foreground">
                          {t('Results:')} {run.evidenceCard.artifacts.join(', ')}
                        </p>
                      </div>

                      {run.approvalCard && (
                        <div
                          data-testid={`goal-approval-card-${run.runId}`}
                          className="rounded-lg bg-amber-500/10 p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-medium text-foreground">{run.approvalCard.summary}</p>
                            <span className="font-semibold text-foreground">
                              {t(run.approvalCard.decision)}
                              {run.approvalCard.decidedBy ? ` (${run.approvalCard.decidedBy})` : ''}
                            </span>
                          </div>
                          {run.status === 'awaiting-approval' && (
                            <div className="mt-2.5 flex flex-wrap gap-2">
                              <Button
                                type="button"
                                data-testid={`goal-approve-${run.runId}`}
                                disabled={goalBusyRunId === run.runId || isReadOnlySpace}
                                onClick={() => void handleApprovalDecision(run.runId, 'approved')}
                              >
                                {t('Approve')}
                              </Button>
                              <Button
                                type="button"
                                data-testid={`goal-reject-${run.runId}`}
                                disabled={goalBusyRunId === run.runId}
                                onClick={() => void handleApprovalDecision(run.runId, 'rejected')}
                                variant="outline"
                              >
                                {t('Reject')}
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : (
            <>
<section data-testid="space-apps-section" className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">
                  {activeSpace.kind === 'org' ? t('Shared Organization Apps') : t('My Apps')}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {activeSpace.kind === 'org'
                    ? t('Web apps open right away. Plugins are installed once on this computer.')
                    : t('Apps you made and put on elanous.app.')}
                </p>
              </div>
              <Link
                href="/apps"
                className={buttonVariants({ variant: 'outline' })}
              >
                {t('Open App Studio')}
              </Link>
            </div>

            {activeSpace.apps.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {activeSpace.kind === 'org'
                  ? t('No apps have been shared with this organization yet.')
                  : t('No apps yet. Make one in App Studio.')}
              </p>
            ) : (
              <ul aria-label={t('Apps of this space')} className="grid gap-3 md:grid-cols-2">
                {activeSpace.apps.map((app) => (
                  <li key={app.slug}>
                    <article className="flex h-full flex-col justify-between gap-3 rounded-lg border border-border bg-card p-4">
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm font-semibold">{app.name}</h3>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {app.kind === 'plugin' ? t('Plugin') : t('Web App')}
                          </span>
                        </div>
                        <p className="mt-1 text-sm text-muted-foreground">{app.description || `/${app.slug}`}</p>
                        {app.author && (
                          <p className="mt-2 text-xs text-muted-foreground">{t('By {name}', { name: app.author })}</p>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-muted-foreground">{t(appStatusLabel(app.status))}</span>
                        {app.href ? (
                          app.kind === 'plugin' ? (
                            <a
                              href={app.href}
                              className="text-link underline-offset-4 hover:underline"
                            >
                              {t('Install on this computer')}
                            </a>
                          ) : (
                            <div className="flex flex-col items-end gap-1">
                              <Button
                                type="button"
                                variant="outline"
                                data-testid={`app-run-${app.slug}`}
                                onClick={() => handleRunApp(app.slug, app.href!)}
                              >
                                {t('Run')}
                              </Button>
                              {appLaunchStatus[app.slug] === 'success' && (
                                <span
                                  data-testid={`app-run-status-${app.slug}`}
                                  className="text-xs text-emerald-600 dark:text-emerald-400"
                                >
                                  {t('Opened')}
                                </span>
                              )}
                              {appLaunchStatus[app.slug] === 'error' && (
                                <span
                                  data-testid={`app-run-status-${app.slug}`}
                                  className="text-xs text-destructive"
                                >
                                  {t('Couldn\'t open.')}{' '}
                                  <button
                                    type="button"
                                    data-testid={`app-run-retry-${app.slug}`}
                                    onClick={() => handleRunApp(app.slug, app.href!)}
                                    className="underline"
                                  >
                                    {t('Retry')}
                                  </button>
                                </span>
                              )}
                            </div>
                          )
                        ) : (
                          <Link
                            href="/apps"
                            className="text-link underline-offset-4 hover:underline"
                          >
                            {t('View in Studio')}
                          </Link>
                        )}
                      </div>
                    </article>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section data-testid="space-storage-card" className="rounded-lg border border-border bg-card p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">{t('Storage Usage')}</h2>
                <p className="text-xs text-muted-foreground">
                  {activeSpace.kind === 'org' ? t('What this company keeps together') : t('What you keep here')}
                </p>
              </div>
              <p data-testid="space-storage-summary" className="text-sm">
                {storageMeter.limitLabel
                  ? `${storageMeter.usedLabel} / ${storageMeter.limitLabel} (${storageMeter.percent}%)`
                  : `${storageMeter.usedLabel} · ${t('Quota managed by plan')}`}
              </p>
            </div>
            <div
              role="progressbar"
              aria-label={t('Storage Usage')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={storageMeter.percent ?? 0}
              className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                className={`h-full rounded-full transition-all ${barToneClass[storageMeter.level]}`}
                style={{ width: `${storageMeter.percent ?? 0}%` }}
              />
            </div>
            {storageMeter.level === 'warning' && (
              <p data-testid="space-storage-warning" className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                {t('More than 90% is used. Remove files, or ask your company admin for more.')}
              </p>
            )}
            {storageMeter.level === 'full' && (
              <p data-testid="space-storage-full" className="mt-2 text-xs text-destructive">
                {t('Storage limit reached. Files can still be read, but nothing new can be added until you free some space.')}
              </p>
            )}
            {trialBadge?.detail && activeSpace.status !== 'grace' && activeSpace.status !== 'suspended' && (
              <p className="mt-2 text-xs text-muted-foreground">
                {trialWords(trialBadge.label, t)} · {trialWords(trialBadge.detail, t)}
              </p>
            )}
          </section>

          <section aria-label={t('Also in this space')} className="space-y-2">
            <h2 className="text-sm font-semibold">{t('Also in this space')}</h2>
            <ul className="divide-y divide-border rounded-lg border border-border bg-card text-sm">
              <li className="flex flex-wrap items-baseline gap-x-3 px-4 py-2.5">
                <span className="w-28 shrink-0 font-medium">{t('Market')}</span>
                <span className="text-muted-foreground">{activeSpace.kind === 'org' ? t('Public add-ons and the ones of your company') : t('Public add-ons')}</span>
              </li>
              <li className="flex flex-wrap items-baseline gap-x-3 px-4 py-2.5">
                <span className="w-28 shrink-0 font-medium">{t('Publish')}</span>
                <span className="text-muted-foreground">{activeSpace.kind === 'org' ? t('Share with your company, or with everyone') : t('Share with everyone')}</span>
              </li>
              <li className="flex flex-wrap items-baseline gap-x-3 px-4 py-2.5">
                <span className="w-28 shrink-0 font-medium">{t('Shared Files')}</span>
                <span className="text-muted-foreground">{activeSpace.kind === 'org' ? t('Files your company shares') : t('Files you keep here')}</span>
              </li>
              {activeSpace.role === 'org-admin' && (
                <li data-testid="space-admin-card" className="flex flex-wrap items-baseline gap-x-3 px-4 py-2.5">
                  <span className="w-28 shrink-0 font-medium">{t('Org Admin')}</span>
                  <span className="text-muted-foreground">{t('Members, sign-up codes, storage and trial')}</span>
                </li>
              )}
            </ul>
          </section>
            </>
          )}
            </>
          )}
        </>
      )}
      {desktop && (
        <CompanySpaceJoinForm client={client} onConfirmed={space => {
          setConfirmedSpaces(current => [...current.filter(org => org.id !== space.id), space]);
          setSelectedId(space.id);
          setActiveViewTab('overview');
        }} />
      )}
      </PageFrame>
    </main>
  );
}
