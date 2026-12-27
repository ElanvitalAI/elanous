'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { CompanySpaceJoinForm } from './CompanySpaceJoinForm';
import { SpaceDesignLock } from '@/components/space/SpaceDesignLock';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useKorean } from '@/lib/screen-words';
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

export default function SpaceHomePage() {
  const korean = useKorean();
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

      {snapshot?.companySignInRequired && <p role="status" className="rounded-xl border border-border bg-card p-4 text-sm">
        {korean ? '회사 공간을 열려면 Google로 로그인해 주세요.' : 'Sign in with Google to open company spaces.'}
      </p>}

      {desktop && (
        <CompanySpaceJoinForm client={client} onConfirmed={space => {
          setConfirmedSpaces(current => [...current.filter(org => org.id !== space.id), space]);
          setSelectedId(space.id);
          setActiveViewTab('overview');
        }} />
      )}

      {loadState === 'loading' && !activeSpace && (
        <p role="status" className="text-sm text-muted-foreground">Loading space…</p>
      )}

      {loadState === 'offline' && !activeSpace && (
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

      {activeSpace && (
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

          {activeSpace.kind === 'org' && <SpaceDesignLock key={activeSpace.id} client={client} spaceId={activeSpace.id} />}
          {membershipOnly ? (
            <p className="text-sm text-muted-foreground">Company membership confirmed. Space details are unavailable.</p>
          ) : (
            <>
          <nav aria-label="Space view tabs" className="flex flex-wrap gap-2 border-b border-border pb-2" role="tablist">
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
              Overview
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
              Goal
            </button>
          </nav>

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

          {activeViewTab === 'goal' ? (
            <section data-testid="space-goal-tab" className="space-y-5">
              <div className="rounded-xl border border-border bg-card p-5 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold">Goal · One-line TA Execution</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      One-line goal → TA graph → verified deliverable across 5 completion types (Code PR, Doc, Research, Ops Action, Content).
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {GOAL_DELIVERABLE_KINDS.map((kind) => (
                      <span
                        key={kind}
                        className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground"
                      >
                        {DELIVERABLE_LABELS[kind]}
                      </span>
                    ))}
                  </div>
                </div>

                <form data-testid="goal-composer-form" onSubmit={handleGoalSubmit} className="mt-4 space-y-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      data-testid="goal-line-input"
                      type="text"
                      value={goalLineInput}
                      onChange={(e) => setGoalLineInput(e.target.value)}
                      placeholder="Enter a one-line goal (e.g. Fix flaky retry test, Draft launch post, Restart staging cache)"
                      className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                    <select
                      data-testid="goal-deliverable-select"
                      aria-label="Deliverable type"
                      value={goalDeliverable}
                      onChange={(e) => setGoalDeliverable(e.target.value as 'auto' | GoalDeliverableKind)}
                      className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                    >
                      <option value="auto">Auto deliverable</option>
                      {GOAL_DELIVERABLE_KINDS.map((kind) => (
                        <option key={kind} value={kind}>{DELIVERABLE_LABELS[kind]}</option>
                      ))}
                    </select>
                    <button
                      data-testid="goal-submit-button"
                      type="submit"
                      disabled={goalSubmitting || !goalLineInput.trim()}
                      className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:opacity-90 disabled:opacity-50"
                    >
                      {goalSubmitting ? 'Running…' : 'Run Goal'}
                    </button>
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
                        ? 'Pilot dry-run enforced while space is in read-only grace or suspended state (0 external writes).'
                        : 'Pilot dry-run mode (simulates TA graph & evidence with 0 external effects)'}
                    </span>
                  </label>
                </form>

                {goalError && (
                  <p role="alert" data-testid="goal-error" className="mt-3 text-xs text-destructive">
                    {goalError}
                  </p>
                )}
                {goalView && (
                  <p data-testid="goal-summary-line" className="mt-3 text-xs font-medium text-muted-foreground">
                    {goalView.summaryLine}
                  </p>
                )}
              </div>

              {goalLoading && !goalView && (
                <p role="status" className="text-sm text-muted-foreground">Loading goal runs…</p>
              )}

              {goalView && goalView.runs.length === 0 && (
                <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                  No goal runs yet for {activeSpace.displayName}. Enter a one-line goal above to plan and verify a TA graph run.
                </p>
              )}

              {goalView && goalView.runs.length > 0 && (
                <ul aria-label="Goal runs" className="space-y-4">
                  {[...goalView.runs].reverse().map((run) => (
                    <li
                      key={run.runId}
                      data-testid={`goal-run-${run.runId}`}
                      className="space-y-3 rounded-xl border border-border bg-card p-5 shadow-sm"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-foreground">{run.graph.goalLine}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {run.runId} · {DELIVERABLE_LABELS[run.graph.deliverable]} · external effects: {run.externalEffectsExecuted}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {run.graph.pilot && (
                            <span className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
                              Pilot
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
                            {run.status}
                          </span>
                        </div>
                      </div>

                      <div aria-label="TA graph" className="flex flex-wrap items-center gap-1.5 text-xs">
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
                        className="rounded-lg border border-border bg-muted/40 p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">{run.evidenceCard.title}</span>
                          <span className="font-medium text-primary">
                            {run.evidenceCard.verified ? 'Verified Evidence' : 'Unverified'}
                          </span>
                        </div>
                        <p className="mt-1 text-muted-foreground">{run.evidenceCard.summary}</p>
                        <p className="mt-1 text-muted-foreground">
                          Artifacts: {run.evidenceCard.artifacts.join(', ')}
                        </p>
                      </div>

                      {run.approvalCard && (
                        <div
                          data-testid={`goal-approval-card-${run.runId}`}
                          className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-medium text-foreground">{run.approvalCard.summary}</p>
                            <span className="font-semibold text-foreground">
                              {run.approvalCard.decision}
                              {run.approvalCard.decidedBy ? ` (${run.approvalCard.decidedBy})` : ''}
                            </span>
                          </div>
                          {run.status === 'awaiting-approval' && (
                            <div className="mt-2.5 flex flex-wrap gap-2">
                              <button
                                type="button"
                                data-testid={`goal-approve-${run.runId}`}
                                disabled={goalBusyRunId === run.runId || isReadOnlySpace}
                                onClick={() => void handleApprovalDecision(run.runId, 'approved')}
                                className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                data-testid={`goal-reject-${run.runId}`}
                                disabled={goalBusyRunId === run.runId}
                                onClick={() => void handleApprovalDecision(run.runId, 'rejected')}
                                className="rounded-md border border-border bg-card px-3 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                              >
                                Reject
                              </button>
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
                          app.kind === 'plugin' ? (
                            <a
                              href={app.href}
                              className="font-medium text-primary underline-offset-4 hover:underline"
                            >
                              Install on Desktop
                            </a>
                          ) : (
                            <div className="flex flex-col items-end gap-1">
                              <button
                                type="button"
                                data-testid={`app-run-${app.slug}`}
                                onClick={() => handleRunApp(app.slug, app.href!)}
                                className="font-medium text-primary underline-offset-4 hover:underline"
                              >
                                Run
                              </button>
                              {appLaunchStatus[app.slug] === 'success' && (
                                <span
                                  data-testid={`app-run-status-${app.slug}`}
                                  className="text-xs text-emerald-600 dark:text-emerald-400"
                                >
                                  Opened
                                </span>
                              )}
                              {appLaunchStatus[app.slug] === 'error' && (
                                <span
                                  data-testid={`app-run-status-${app.slug}`}
                                  className="text-xs text-destructive"
                                >
                                  Couldn&apos;t open —{' '}
                                  <button
                                    type="button"
                                    data-testid={`app-run-retry-${app.slug}`}
                                    onClick={() => handleRunApp(app.slug, app.href!)}
                                    className="underline"
                                  >
                                    Retry
                                  </button>
                                </span>
                              )}
                            </div>
                          )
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
            </>
          )}
        </>
      )}
    </main>
  );
}
