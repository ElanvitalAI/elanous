'use client';

import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';

type Hour = { requests: number; answers: { '4xx': number; '5xx': number }; durationsMs: number[] };
type Day = { day: string; visitors: string[]; hours: Hour[] };
type SlowestPath = { path: string; medianResponseTimeMs: number; requests: number };
type Numbers = { days: Day[]; slowestPaths?: readonly SlowestPath[] };

export function Numbers({ slug }: { slug: string }) {
  const { client } = useDaemon();
  const t = useWords();
  const [result, setResult] = useState<Numbers | 'error' | null>(null);
  useEffect(() => {
    let current = true;
    setResult(null);
    void client.fetchJson<Numbers>(`/v1/my-apps/${encodeURIComponent(`hosted:${slug}`)}/numbers`)
      .then(data => { if (current) setResult(data); }, () => { if (current) setResult('error'); });
    return () => { current = false; };
  }, [client, slug]);
  if (!result) return <p role="status">{t('Loading apps…')}</p>;
  if (result === 'error') return <p role="alert">{t('Could not load numbers.')}</p>;
  const today = new Date().toISOString().slice(0, 10);
  const summarize = (days: Day[]) => {
    const rows = days.flatMap(day => day.hours);
    const requests = rows.reduce((sum, row) => sum + row.requests, 0);
    const errors = rows.reduce((sum, row) => sum + row.answers['4xx'] + row.answers['5xx'], 0);
    const times = rows.flatMap(row => row.durationsMs).sort((a, b) => a - b);
    return { requests, errors, median: times.length ? times[Math.ceil(times.length / 2) - 1] : null };
  };
  const groups = [{ name: 'Today', value: summarize(result.days.filter(day => day.day === today)) }, { name: 'Seven days', value: summarize(result.days) }];
  const max = Math.max(1, ...result.days.map(day => summarize([day]).requests));
  return <div className="mt-3 space-y-4">
    <p className="text-sm text-muted-foreground">{t('Numbers stay on this computer. Visitor addresses, queries and bodies are not kept.')}</p>
    <div className="grid gap-4 sm:grid-cols-2">{groups.map(({ name, value }) => <section key={name} className="rounded border border-border p-4">
      <h3 className="font-semibold">{t(name)}</h3><dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
        <dt>{t('Requests')}</dt><dd>{value.requests}</dd><dt>{t('Error share')}</dt><dd>{value.requests ? (value.errors * 100 / value.requests).toFixed(1) : '0'}%</dd>
        <dt>{t('Middle response time')}</dt><dd>{value.median === null ? t('No response time yet') : `${value.median} ms`}</dd>
      </dl></section>)}</div>
    {result.slowestPaths && <div className="overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">{t('Slowest paths')}</caption><thead><tr><th>{t('Path')}</th><th>{t('Requests')}</th><th>{t('Median response')}</th></tr></thead><tbody>{result.slowestPaths.map(row => <tr key={row.path}><th scope="row">{row.path}</th><td>{row.requests}</td><td>{Math.round(row.medianResponseTimeMs)} ms</td></tr>)}</tbody></table></div>}
    <h3 className="font-semibold">{t('Daily requests')}</h3>
    <div aria-hidden="true" className="space-y-2">{result.days.map(day => <div key={day.day} className="flex items-center gap-2 text-sm"><span className="whitespace-nowrap">{day.day}</span><span className="h-3 rounded bg-primary" style={{ width: `${summarize([day]).requests * 100 / max}%` }} /><span>{summarize([day]).requests}</span></div>)}</div>
    <div className="overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">{t('Daily requests')}</caption><thead><tr><th>{t('Date')}</th><th>{t('Requests')}</th><th>{t('Visitors')}</th></tr></thead><tbody>{result.days.map(day => <tr key={day.day}><td>{day.day}</td><td>{summarize([day]).requests}</td><td>{day.visitors.length}</td></tr>)}</tbody></table></div>
  </div>;
}
