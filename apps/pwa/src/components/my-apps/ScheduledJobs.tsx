'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { JobsTab } from './tabs/jobs';

export type ScheduledJobRun = {
  id: number;
  jobId: string;
  status: 'succeeded' | 'failed';
  trigger: 'scheduled' | 'manual';
  scheduledSlot: string | null;
  startedAt: string;
  finishedAt: string;
  resultSummary?: string;
  errorLine?: string;
};

export type ScheduledJobStatus = {
  id: string;
  title: string;
  schedule: string;
  timezone?: string;
  nextRunAt: string | null;
  lastRun: ScheduledJobRun | null;
};

export function ScheduledJobs({ slug }: { slug: string }) {
  const { client } = useDaemon();
  const t = useWords();
  const [jobs, setJobs] = useState<ScheduledJobStatus[] | null>(null);
  const [error, setError] = useState(false);
  const [periodJobs, setPeriodJobs] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const basePath = `/v1/my-apps/${encodeURIComponent(`hosted:${slug}`)}/jobs`;

  const load = useCallback(async () => {
    try {
      const result = await client.fetchJson<{ jobs: ScheduledJobStatus[] }>(`/v1/my-apps/${encodeURIComponent(slug)}/jobs`);
      if (result.jobs.length > 0 && 'name' in result.jobs[0]!) {
        setPeriodJobs(true);
        setJobs(null);
      } else {
        setPeriodJobs(false);
        setJobs(result.jobs);
      }
      setError(false);
    } catch {
      setError(true);
    }
  }, [client, slug]);

  useEffect(() => {
    void load();
  }, [load]);

  const runOnce = async (jobId: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRunningId(jobId);
    setRunError(null);
    try {
      const result = await client.fetchJson<{ run: ScheduledJobRun; jobs: ScheduledJobStatus[] }>(
        `${basePath}/${encodeURIComponent(jobId)}/run`,
        { method: 'POST' },
      );
      setJobs(result.jobs);
    } catch {
      setRunError(t('Could not run this job. Try again.'));
    } finally {
      inFlight.current = false;
      setRunningId(null);
    }
  };

  if (periodJobs) return <JobsTab appSlug={slug} />;

  return (
    <section className="space-y-4">
      {error && <p role="alert">{t('Could not load scheduled jobs. Try again.')}</p>}
      {runError && <p role="alert">{runError}</p>}
      {jobs === null && !error && <p role="status">{t('Loading scheduled jobs…')}</p>}
      {jobs?.length === 0 && <p>{t('No scheduled jobs declared.')}</p>}
      <ul className="space-y-3">
        {jobs?.map(job => (
          <li key={job.id} className="space-y-2 rounded border border-border p-4" data-job={job.id}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-semibold">{job.title}</p>
                <p className="text-sm opacity-80">{job.schedule}{job.timezone ? ` (${job.timezone})` : ''}</p>
              </div>
              <button
                type="button"
                className="min-h-11 rounded border border-border px-4"
                disabled={runningId !== null}
                onClick={() => void runOnce(job.id)}
              >
                {runningId === job.id ? t('Running…') : t('Run once')}
              </button>
            </div>
            <p>
              {t('Next run')}: {job.nextRunAt ? <time dateTime={job.nextRunAt}>{new Date(job.nextRunAt).toLocaleString()}</time> : t('Not scheduled')}
            </p>
            <div>
              <p>
                {t('Last result')}:{' '}
                {job.lastRun === null
                  ? t('Never run')
                  : `${t(job.lastRun.status === 'succeeded' ? 'Succeeded' : 'Failed')} · ${new Date(job.lastRun.finishedAt).toLocaleString()}${job.lastRun.resultSummary ? ` · ${job.lastRun.resultSummary}` : ''}`}
              </p>
              {job.lastRun?.status === 'failed' && job.lastRun.errorLine && (
                <p role="alert" className="text-sm text-destructive">{job.lastRun.errorLine}</p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
