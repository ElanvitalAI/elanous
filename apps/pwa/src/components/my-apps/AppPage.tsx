'use client';

import { useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { ProtectionTab } from './ProtectionTab';
import { useMyAppWords } from './MyAppCard';
import { ProtectPeople } from './ProtectPeople';
import { ScheduledJobs } from './ScheduledJobs';
import { ProtectLimits } from './tabs/protect-limits';
import { Versions } from './tabs/versions';
import { Logs } from './tabs/logs';
import { Values } from './tabs/values';
import { Numbers } from './Numbers';
import { Data } from './tabs/data';
import { Place } from './tabs/place';

export type Version = { summary?: string; note?: { sentence: string; counts: { added: number; changed: number; removed: number }; files: { path: string; kind: string }[] }; versionId: string; occurredAt: string; trigger: string; environment: 'live' | 'simulation'; fingerprint?: string; receiptId?: string; previewUrl?: string; previewAvailability?: 'available' | 'unavailable' | 'unknown' };
type PreviewComment = { id: string; app: string; version: string; x: number; y: number; elementName: string; text: string; author: 'owner' | 'invited'; createdAt: string; earlierVersion?: boolean };
type PreparedChange = { commentId: string; version: string; place: string; sentence: string };
export type App = { slug: string; name: string; runtimeLocation?: string; production?: { status?: string; href?: string }; simulation?: { href?: string; receipts?: { id: string; outcome: string; appFingerprint?: string }[] }; lifecycle?: { status?: string; currentVersion?: string | null } | null };
type MetricsSummary = { requests: number; errors: number; errorRate: number; medianResponseTimeMs: number | null; tailResponseTimeMs: number | null; bytesSent: number | null };
type Metrics = MetricsSummary & { today: MetricsSummary; sevenDay: MetricsSummary; hourly: Record<string, number>; statusClasses: Record<'2xx' | '4xx' | '5xx', number>; slowestPaths: { path: string; medianResponseTimeMs: number; requests: number }[] };
type BuildLogStep = { name: string; startedAt: string; endedAt?: string; checkOutput?: string; cause?: string; outcome: 'in-progress' | 'passed' | 'failed'; failingLine?: string };
type BuildLog = { appId: string; versionId: string; steps: BuildLogStep[]; outcome: 'in-progress' | 'passed' | 'failed'; cut: boolean };
const TABS = ['Versions', 'Logs', 'Values', 'Scheduled Jobs', 'Metrics', 'Protection', 'Data', 'Location'] as const;
type Tab = typeof TABS[number];
/** The states of an app in the words of its card, so both say the same. */
const STATES: Readonly<Record<string, string>> = { draft: 'Draft', live: 'Live', paused: 'Asleep', trashed: 'Archived', purged: 'Deleted for good', 'not-created': 'Not published yet' };
const versionKey = (value: string): string => value.trim().replace(/^v(?=\d)/iu, '');
const commentPlace = (comment: Pick<PreviewComment, 'elementName' | 'x' | 'y'>): string =>
  `${comment.elementName} (${Math.round(comment.x * 100)}%, ${Math.round(comment.y * 100)}%)`;

function NumbersPanel({ metrics }: { metrics: Metrics }) {
  const t = useWords();
  const formatMs = (value: number | null) => value === null ? t('Not measured') : `${Math.round(value)} ms`;
  return <div className="mt-4 space-y-5">
    <dl className="grid gap-3 sm:grid-cols-4">
      <div className="rounded border border-border p-4"><dt className="text-sm text-muted">{t('Today requests')}</dt><dd className="text-2xl font-semibold">{metrics.today.requests}</dd></div>
      <div className="rounded border border-border p-4"><dt className="text-sm text-muted">{t('Seven-day requests')}</dt><dd className="text-2xl font-semibold">{metrics.sevenDay.requests}</dd></div>
      <div className="rounded border border-border p-4"><dt className="text-sm text-muted">{t('Error rate')}</dt><dd className="text-2xl font-semibold">{(metrics.today.errorRate * 100).toFixed(1)}%</dd></div>
      <div className="rounded border border-border p-4"><dt className="text-sm text-muted">{t('Median response')}</dt><dd className="text-2xl font-semibold">{formatMs(metrics.today.medianResponseTimeMs)}</dd></div>
    </dl>
    <div className="rounded border border-border p-4" role="img" aria-label={t('Hourly request chart')}>
      <h3 className="font-semibold">{t('Hourly requests')}</h3>
      <div className="mt-3 flex h-20 items-end gap-1" aria-hidden="true">{Object.entries(metrics.hourly).slice(-24).map(([hour, count]) => <div key={hour} title={`${hour}: ${count}`} className="min-w-2 flex-1 bg-accent" style={{ height: `${Math.max(4, Math.min(100, count * 8))}%` }} />)}</div>
    </div>
    <table className="w-full border-collapse text-left"><caption className="mb-2 text-left font-semibold">{t('Slowest paths')}</caption><thead><tr className="border-b border-border"><th scope="col" className="p-2">{t('Path')}</th><th scope="col" className="p-2">{t('Requests')}</th><th scope="col" className="p-2">{t('Median response')}</th></tr></thead><tbody>{metrics.slowestPaths.map(row => <tr key={row.path} className="border-b border-border"><th scope="row" className="p-2 font-normal">{row.path}</th><td className="p-2">{row.requests}</td><td className="p-2">{formatMs(row.medianResponseTimeMs)}</td></tr>)}</tbody></table>
    <p className="text-sm text-muted">{t('Metrics stay on this computer.')}</p>
  </div>;
}

/** Look up only the requested app; failed reads are not empty lists. */
export function AppPage() {
  const { client } = useDaemon();
  const t = useWords(), cardWords = useMyAppWords();
  const [tab, setTab] = useState<Tab>('Versions');
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const [promoting, setPromoting] = useState(false);
  const promotionInFlight = useRef(false);
  const [promotion, setPromotion] = useState<'idle' | 'error' | 'done'>('idle');
  const [reload, setReload] = useState(0);
  const [previewBusy, setPreviewBusy] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<{ key: string; unavailable: boolean } | null>(null);
  const previewInFlight = useRef(false);
  const archiveInFlight = useRef(false);
  const [archiving, setArchiving] = useState(false);
  const [archiveStatus, setArchiveStatus] = useState<'idle' | 'error' | 'done'>('idle');
  const stopInFlight = useRef(false);
  const [stopping, setStopping] = useState(false);
  const [stopStatus, setStopStatus] = useState<'idle' | 'error' | 'done'>('idle');
  const [comments, setComments] = useState<PreviewComment[] | 'error' | 'loading'>('loading');
  const [preparedChange, setPreparedChange] = useState<PreparedChange | null>(null);
  const [changeStatus, setChangeStatus] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
  const [result, setResult] = useState<{ kind: 'loading' | 'missing' | 'error' } | { kind: 'found'; app: App; versions: Version[] | null }>({ kind: 'loading' });
  const [metrics, setMetrics] = useState<{ kind: 'loading' } | { kind: 'error' } | { kind: 'found'; value: Metrics }>({ kind: 'loading' });
  useEffect(() => {
    let current = true;
    const id = new URLSearchParams(window.location.search).get('id');
    if (!id) { setResult({ kind: 'missing' }); return () => { current = false; }; }
    setResult({ kind: 'loading' });
    setComments('loading');
    void client.fetchJson<{ apps: App[] }>('/v1/apps').then(async ({ apps }) => {
      if (!current) return;
      const app = apps.find(row => row.slug === id);
      if (!app) { setResult({ kind: 'missing' }); return; }
      try {
        const { versions } = await client.fetchJson<{ versions: Version[] }>(`/v1/apps/${encodeURIComponent(id)}/versions`);
        if (current) setResult({ kind: 'found', app, versions: [...versions].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)) });
      } catch { if (current) setResult({ kind: 'found', app, versions: null }); }
      try {
        const loaded = await client.fetchJson<{ comments: PreviewComment[] }>(`/v1/apps/${encodeURIComponent(id)}/comments`);
        if (current) setComments(loaded.comments);
      } catch { if (current) setComments('error'); }
    }).catch(() => { if (current) setResult({ kind: 'error' }); });
    return () => { current = false; };
  }, [client, reload]);
  useEffect(() => {
    if (result.kind !== 'found') return;
    let current = true;
    setMetrics({ kind: 'loading' });
    void client.fetchJson<Metrics>(`/v1/apps/${encodeURIComponent(result.app.slug)}/numbers`).then(value => { if (current) setMetrics({ kind: 'found', value }); }).catch(() => { if (current) setMetrics({ kind: 'error' }); });
    return () => { current = false; };
  }, [client, result.kind === 'found' ? result.app.slug : null, reload]);
  const openVersion = async (version: Version) => {
    if (result.kind !== 'found' || previewInFlight.current) return;
    const key = `${version.environment}:${version.versionId}`;
    previewInFlight.current = true; setPreviewBusy(key); setPreviewError(null);
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    try {
      const resultUrl = await client.fetchJson<{ previewUrl: string }>(`/v1/apps/${encodeURIComponent(result.app.slug)}/versions/${encodeURIComponent(version.versionId)}/preview?environment=${version.environment}`, { method: 'POST' });
      const url = new URL(resultUrl.previewUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('invalid preview address');
      if (tab) tab.location.replace(url.href);
      else window.location.assign(url.href);
    } catch (error) {
      tab?.close();
      setPreviewError({ key, unavailable: error instanceof Error && (error.message === 'preview-unavailable' || error.message === 'version-unavailable') });
    }
    finally { previewInFlight.current = false; setPreviewBusy(null); }
  };
  const promote = async () => {
    if (result.kind !== 'found' || promotionInFlight.current) return;
    const selected = result.versions?.find(item => item.environment === 'simulation' && item.versionId === selectedVersion);
    const receipt = selected && result.app.simulation?.receipts?.find(item => item.id === selected.receiptId && item.outcome === 'passed' && item.appFingerprint === selected.fingerprint);
    if (!selected || !receipt?.appFingerprint) return;
    promotionInFlight.current = true;
    setPromoting(true);
    setPromotion('idle');
    try {
      if (window.confirm(t('Publish this checked version?')) !== true) return;
      const response = await client.fetchJson<{ ok?: boolean; promotion?: { outcome?: string } }>(`/v1/apps/${encodeURIComponent(result.app.slug)}/promote`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ appId: result.app.slug, fingerprint: receipt.appFingerprint, receiptId: receipt.id }),
      });
      if (response.ok !== true || response.promotion?.outcome !== 'promoted') throw new Error('promotion not confirmed');
      setPromotion('done');
      setReload(current => current + 1);
    } catch { setPromotion('error'); }
    finally { promotionInFlight.current = false; setPromoting(false); }
  };
  const stop = async () => {
    if (result.kind !== 'found' || stopInFlight.current) return;
    stopInFlight.current = true;
    setStopping(true);
    setStopStatus('idle');
    try {
      const response = await client.fetchJson<{ rawOutput?: { kind?: string; status?: string } }>(`/v1/apps/${encodeURIComponent(result.app.slug)}/deploy`, { method: 'DELETE' });
      if (response.rawOutput?.kind !== 'site-take-down' || response.rawOutput.status !== 'success') throw new Error('take-down not confirmed');
      setStopStatus('done');
      setReload(current => current + 1);
    } catch { setStopStatus('error'); }
    finally { stopInFlight.current = false; setStopping(false); }
  };
  const archive = async () => {
    if (result.kind !== 'found' || archiveInFlight.current) return;
    archiveInFlight.current = true;
    setArchiving(true);
    setArchiveStatus('idle');
    try {
      const response = await client.fetchJson<{ ok?: boolean; status?: string }>(`/v1/apps/${encodeURIComponent(result.app.slug)}/archive`, { method: 'POST' });
      if (response.ok !== true || response.status !== 'archived') throw new Error('archive not confirmed');
      setArchiveStatus('done');
      setReload(current => current + 1);
    } catch { setArchiveStatus('error'); }
    finally { archiveInFlight.current = false; setArchiving(false); }
  };
  const prepareChange = (comment: PreviewComment) => {
    if (result.kind !== 'found') return;
    const place = commentPlace(comment);
    const sentence = `Update ${result.app.name} (version ${comment.version}, ${place}): ${comment.text.trim()}`;
    const prepared: PreparedChange = { commentId: comment.id, version: comment.version, place, sentence };
    setPreparedChange(prepared);
    setChangeStatus('idle');
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('elanous:prepare-app-change', { detail: { ...prepared, app: result.app.slug } }));
    }
  };
  const sendPreparedChange = async () => {
    if (result.kind !== 'found' || !preparedChange) return;
    setChangeStatus('sending');
    try {
      await client.fetchJson('/v1/my-apps/change', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sentence: preparedChange.sentence, appName: result.app.slug }),
      });
      setChangeStatus('done');
    } catch {
      setChangeStatus('error');
    }
  };
  const renderComment = (comment: PreviewComment, currentVersion: string | null | undefined) => {
    const earlier = comment.earlierVersion ?? (!!currentVersion && versionKey(comment.version) !== versionKey(currentVersion));
    const place = commentPlace(comment);
    return (
      <li key={comment.id} data-comment-id={comment.id} data-comment-version={comment.version} className="mt-2 rounded-lg border border-border bg-card p-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium">{comment.text}</p>
          {earlier && <span data-earlier-version className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{t('Earlier version')}</span>}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{comment.version} · {place}</p>
        <button
          type="button"
          data-fix-comment={comment.id}
          onClick={() => prepareChange(comment)}
          className="mt-2 h-8 rounded-lg border border-border bg-card px-3 text-[13px] font-medium hover:bg-muted"
        >
          {t('Fix this')}
        </button>
      </li>
    );
  };
  const currentVersion = result.kind === 'found' ? (result.app.lifecycle?.currentVersion ?? result.versions?.[0]?.versionId ?? null) : null;
  const versionKeys = new Set(result.kind === 'found' && result.versions ? result.versions.map(v => versionKey(v.versionId)) : []);
  const orphanComments = Array.isArray(comments) ? comments.filter(comment => !versionKeys.has(versionKey(comment.version))) : [];
  return <main data-elanous-app-detail className="mx-auto max-w-5xl space-y-5 px-5 py-10">
    <a className="inline-flex min-h-11 items-center text-link underline" href="/app/apps/">{t('Back to apps')}</a>
    {result.kind === 'loading' && <p role="status">{t('Loading apps…')}</p>}
    {result.kind === 'missing' && <p role="status">{t('This app was not found.')}</p>}
    {result.kind === 'error' && <p role="alert">{t('Could not load this app.')}</p>}
    {result.kind === 'found' && <>
      <header className="space-y-3"><h1 className="text-xl font-semibold">{result.app.name}</h1>
        <p>{t('Status')}: {cardWords(STATES[result.app.lifecycle?.status ?? result.app.production?.status ?? ''] ?? 'Unknown')}</p>
        <p>{t('Live version')}: {result.app.lifecycle?.status === 'live' ? result.app.lifecycle.currentVersion ?? t('Unknown') : t(result.app.lifecycle ? 'None' : 'Unknown')}</p>
        <p className="break-words">{t('Address')}: {result.app.production?.href ? <a className="inline-flex min-h-11 max-w-full break-all items-center underline" href={result.app.production.href}>{result.app.production.href}</a> : t('Unknown')}</p>
        <p>{t('Runtime location')}: {result.app.runtimeLocation?.trim() || t('Unknown')}</p>
        <div className="flex flex-wrap gap-2">
          {result.app.simulation?.href ? <a href={result.app.simulation.href} className="inline-flex min-h-11 items-center rounded border border-border px-4">{t('Preview')}</a> : <span className="inline-flex min-h-11 items-center rounded border border-border px-4" aria-disabled="true">{t('Preview unavailable')}</span>}
          <button type="button" onClick={() => void promote()} disabled={promoting || !selectedVersion || !result.versions?.some(version => version.environment === 'simulation' && version.versionId === selectedVersion && version.fingerprint && version.receiptId && result.app.simulation?.receipts?.some(receipt => receipt.id === version.receiptId && receipt.outcome === 'passed' && receipt.appFingerprint === version.fingerprint))} className="min-h-11 rounded border border-border px-4 disabled:opacity-50">{t(promoting ? 'Publishing this version…' : 'Publish this version')}</button>
          <button type="button" onClick={() => void stop()} disabled={stopping || stopStatus === 'done'} className="min-h-11 rounded border border-border px-4 disabled:opacity-50">{t(stopping ? 'Stopping…' : 'Stop')}</button>
          <button type="button" onClick={() => void archive()} disabled={archiving || archiveStatus === 'done' || result.app.lifecycle?.status === 'trashed'} className="min-h-11 rounded border border-border px-4 disabled:opacity-50">{t(archiving ? 'Archiving…' : 'Archive')}</button>
        </div>
        {archiveStatus === 'error' && <p role="alert">{t('Could not archive this app. Try again.')}</p>}
        {archiveStatus === 'done' && <p role="status">{t('App archived.')}</p>}
        {stopStatus === 'error' && <p role="alert">{t('Could not stop this app. Try again.')}</p>}
        {stopStatus === 'done' && <p role="status">{t('App address taken down.')}</p>}
        {promotion === 'error' && <p role="alert">{t('Could not publish this app. Check its simulation and try again.')}</p>}
        {promotion === 'done' && <p role="status">{t('This version is published.')}</p>}
      </header>
      <label className="block sm:hidden">{t('Section')} <select aria-label={t('Section')} value={tab} onChange={event => setTab(event.target.value as Tab)} className="min-h-11 w-full rounded border border-border bg-card p-2">{TABS.map(item => <option key={item} value={item}>{t(item)}</option>)}</select></label>
      <nav aria-label={t('App sections')} className="hidden flex-wrap gap-2 sm:flex">{TABS.map(item => <button key={item} type="button" aria-current={tab === item ? 'page' : undefined} onClick={() => setTab(item)} className={`min-h-11 rounded border border-border px-3 py-2 ${tab === item ? 'bg-muted font-semibold' : ''}`}>{t(item)}</button>)}</nav>
      <section aria-label={t(tab)}><h2 className="text-xl font-semibold">{t(tab)}</h2>
        {tab === 'Logs' ? <Logs slug={result.app.slug} name={result.app.name} liveVersion={result.app.lifecycle?.currentVersion} /> : tab === 'Values' ? <Values /> : tab === 'Scheduled Jobs' ? <ScheduledJobs slug={result.app.slug} /> :
          tab === 'Metrics' ? metrics.kind === 'loading' ? <p role="status">{t('Loading metrics…')}</p> : metrics.kind === 'error' ? <p role="alert">{t('Could not load metrics.')}</p> : <><Numbers slug={result.app.slug} /><NumbersPanel metrics={metrics.value} /></> : tab === 'Protection' ? <div className="mt-3 space-y-6"><ProtectionTab slug={result.app.slug} client={client} /><ProtectLimits slug={result.app.slug} /><ProtectPeople slug={result.app.slug} /></div> :
          tab === 'Data' ? <Data /> : tab === 'Location' ? <Place /> : <>
        <Versions versions={result.versions} app={result.app} selectedVersion={selectedVersion} setSelectedVersion={setSelectedVersion} previewBusy={previewBusy} previewError={previewError} openVersion={openVersion} />
        {Array.isArray(comments) && result.versions?.map(version => {
          const matching = comments.filter(comment => versionKey(comment.version) === versionKey(version.versionId));
          return matching.length > 0 ? <ul key={`${version.versionId}-comments`} className="mt-2 space-y-2">{matching.map(comment => renderComment(comment, currentVersion))}</ul> : null;
        })}
        {comments === 'error' && <p role="alert" className="mt-3 text-sm text-destructive">{t('Could not load comments.')}</p>}
        {Array.isArray(comments) && orphanComments.length > 0 && (
          <ul aria-label={t('Comments')} className="mt-3 space-y-2">
            {orphanComments.map(comment => renderComment(comment, currentVersion))}
          </ul>
        )}
        {preparedChange && (
          <div data-prepared-change className="mt-4 rounded-[10px] border border-border bg-card p-4 text-sm">
            <p className="font-semibold">{t('Change request prepared')}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t('Prepared change request')}: {preparedChange.sentence}</p>
            <button type="button" disabled={changeStatus === 'sending'} onClick={() => void sendPreparedChange()} className="mt-2 h-8 rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground disabled:opacity-50">
              {t('Send change request')}
            </button>
            {changeStatus === 'error' && <p role="alert" className="mt-2 text-xs text-destructive">{t('Could not prepare change request.')}</p>}
          </div>
        )}
        </>}

      </section>
    </>}
  </main>;
}
