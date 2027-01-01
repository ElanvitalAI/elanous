'use client';

import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';

export type ScheduledJobRow = {
  readonly appSlug: string;
  readonly name: string;
  readonly every: string;
  readonly at: string | null;
  readonly run: string;
  readonly nextRunAt: string;
  readonly lastRunAt: string | null;
  readonly lastStatus: 'ok' | 'error' | null;
  readonly lastError: string | null;
  readonly lastLateRun: boolean;
  readonly running: boolean;
};

export function JobsTab({ appSlug }: { readonly appSlug: string }) {
  const { client } = useDaemon();
  const t = useWords();
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; jobs: readonly ScheduledJobRow[] }>({ kind: 'loading' });
  const [reload, setReload] = useState(0);
  const [runningJob, setRunningJob] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setState({ kind: 'loading' });
    void client.fetchJson<{ jobs: readonly ScheduledJobRow[] }>(`/v1/my-apps/${encodeURIComponent(appSlug)}/jobs`)
      .then(({ jobs }) => {
        if (active) setState({ kind: 'ready', jobs });
      })
      .catch(() => {
        if (active) setState({ kind: 'error' });
      });
    return () => { active = false; };
  }, [client, appSlug, reload]);

  const runOnce = async (jobName: string) => {
    if (runningJob) return;
    setRunningJob(jobName);
    setRunError(null);
    try {
      await client.fetchJson<{ ok?: boolean }>(`/v1/my-apps/${encodeURIComponent(appSlug)}/jobs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jobName }),
      });
      setReload(current => current + 1);
    } catch {
      setRunError(jobName);
    } finally {
      setRunningJob(null);
    }
  };

  if (state.kind === 'loading') return <p role="status" className="mt-3 text-sm">{t('Loading scheduled jobs…')}</p>;
  if (state.kind === 'error') return <p role="alert" className="mt-3 text-sm text-accent">{t('Could not load scheduled jobs.')}</p>;
  if (state.jobs.length === 0) return <p className="mt-3 text-sm">{t('No scheduled jobs.')}</p>;

  return (
    <ol className="mt-3 space-y-3">
      {state.jobs.map(job => (
        <li key={job.name} className="space-y-2 rounded-[10px] border border-border bg-card p-4" data-job={job.name}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold">{job.name}</p>
            {job.lastLateRun && (
              <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-accent">
                {t('Late run')}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {t('Every')}: {job.every}{job.at ? ` · ${job.at}` : ''} · {t('Target')}: {job.run}
          </p>
          <p className="text-sm">
            {t('Next run')}: <time dateTime={job.nextRunAt}>{job.nextRunAt}</time>
          </p>
          {job.running ? (
            <p className="text-sm">{t('Last result')}: {t('Running')}</p>
          ) : job.lastStatus === null ? (
            <p className="text-sm text-muted-foreground">{t('Last result')}: {t('Never run')}</p>
          ) : job.lastStatus === 'ok' ? (
            <p className="text-sm">
              {t('Last result')}: {t('Succeeded')}{job.lastRunAt ? <> · <time dateTime={job.lastRunAt}>{job.lastRunAt}</time></> : null}
            </p>
          ) : (
            <div className="space-y-1">
              <p className="text-sm text-accent">
                {t('Last result')}: {t('Failed')}{job.lastRunAt ? <> · <time dateTime={job.lastRunAt}>{job.lastRunAt}</time></> : null}
              </p>
              {job.lastError ? <p role="alert" className="text-xs text-accent">{job.lastError}</p> : null}
            </div>
          )}
          <div className="pt-1">
            <button
              type="button"
              onClick={() => void runOnce(job.name)}
              disabled={runningJob === job.name || job.running}
              className="min-h-8 rounded-[8px] border border-border px-3 text-[13px] font-medium disabled:opacity-50"
            >
              {t(runningJob === job.name || job.running ? 'Running once…' : 'Run once')}
            </button>
          </div>
          {runError === job.name ? <p role="alert" className="text-xs text-accent">{t('Could not run job.')}</p> : null}
        </li>
      ))}
    </ol>
  );
}
