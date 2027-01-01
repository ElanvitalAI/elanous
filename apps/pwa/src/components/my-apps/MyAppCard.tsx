'use client';

import { useRef, useState } from 'react';
import { useKorean, useWords } from '@/lib/screen-words';
import { MY_APPS_KO } from '@/lib/words/my-apps';
import { safeAddress, type AppCard } from '@/lib/my-apps/client';
import { VersionPicture } from './VersionPicture';
import { BuildHistory } from './BuildHistory';
import { AskSheet } from './phone/AskSheet';
import { PlaceTab, type PlaceStatus } from './tabs/place';

const states = { draft: 'Draft', preview: 'Preview', live: 'Live', asleep: 'Asleep', stopped: 'Stopped', 'put-away': 'Archived', failing: 'Problem' } as const;
const kinds = { page: 'Page', site: 'Site', service: 'Service', worker: 'Worker', job: 'Job' } as const;
export function useMyAppWords() {
  const t = useWords(), korean = useKorean();
  return (key: string, values?: Record<string, string | number>) => {
    const text = korean && MY_APPS_KO[key] ? MY_APPS_KO[key] : t(key);
    return text.replace(/\{(\w+)\}/g, (match, name: string) => values?.[name] === undefined ? match : String(values[name]));
  };
}
export function MyAppCard({ app, act, loadPlace, changeGrade }: { app: AppCard; act: (app: AppCard, action: string) => Promise<void>; loadPlace?: () => Promise<PlaceStatus>; changeGrade?: (app: AppCard, grade: 'private' | 'link') => Promise<void> }) {
  const t = useMyAppWords(), korean = useKorean();
  const [copy, setCopy] = useState<'idle' | 'done' | 'error'>('idle');
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const [ask, setAsk] = useState(false);
  const inFlight = useRef(false);
  const address = safeAddress(app.address);
  const open = safeAddress(app.state === 'preview' || app.state === 'draft' ? app.previewAddress : app.address);
  const action = app.state === 'live' && open && app.availableActions.includes('rollback') ? 'rollback' : app.state === 'live' && open ? 'open' : app.state === 'preview' && app.availableActions.includes('publish') ? 'publish' : app.state === 'put-away' && app.availableActions.includes('restore') ? 'restore' : open && app.availableActions.includes('preview') ? 'open' : null;
  const elapsed = app.changedAt ? Date.now() - Date.parse(app.changedAt) : NaN;
  const minutes = Math.max(0, Math.floor(elapsed / 60000));
  const changed = Number.isFinite(minutes) ? new Intl.RelativeTimeFormat(korean ? 'ko' : 'en', { numeric: 'auto' }).format(minutes < 60 ? -minutes : minutes < 1440 ? -Math.floor(minutes / 60) : -Math.floor(minutes / 1440), minutes < 60 ? 'minute' : minutes < 1440 ? 'hour' : 'day') : null;
  async function run(selected: string | null = action) {
    if (!selected || selected === 'open' || inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(false);
    try {
      await act(app, selected);
    } catch { setError(true); } finally { inFlight.current = false; setBusy(false); }
  }
  return <article className="flex h-full min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-4">
    <div className="flex min-w-0 items-start gap-3"><span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-muted font-semibold">{app.title.trim().charAt(0).toLocaleUpperCase()}</span><div className="min-w-0"><h3 className="break-words font-semibold">{app.title}</h3><p className="text-sm text-muted-foreground">{t(kinds[app.kind])} · <span aria-hidden="true">●</span> {t(states[app.state])}</p></div></div>
    <VersionPicture id={app.id} version={app.state === 'preview' && app.previewVersion ? String(app.previewVersion.version) : app.liveVersion} environment="live" />
    {app.grade && <div className="text-sm"><span aria-hidden="true">{app.grade.icon}</span> {app.grade.label} — {app.grade.who}
      {changeGrade && <label className="block">접근 범위 바꾸기 <select value={app.grade.grade} disabled={busy} onChange={event => {
        const grade = event.target.value;
        if (grade !== 'private' && grade !== 'link') return;
        setBusy(true); setError(false);
        void changeGrade(app, grade).catch(() => setError(true)).finally(() => setBusy(false));
      }}><option value="private">🔒 나만</option><option value="link">🔗 링크</option><option value="members" disabled>👥 멤버 — 아직 지원하지 않습니다</option><option value="public" disabled>🌐 누구나 — 요금제와 공개 규칙을 확인할 수 없습니다</option></select></label>}
    </div>}
    {app.state === 'failing' && app.reason && <p className="break-words text-sm">{app.reason}</p>}
    <div className="min-w-0 text-sm">{address ? <><span className="break-all">{address}</span> <button type="button" className="min-h-11 px-2 text-link" onClick={() => { void navigator.clipboard.writeText(address).then(() => setCopy('done'), () => setCopy('error')); }}>{t(copy === 'done' ? 'Copied' : 'Copy address')}</button>{copy === 'error' && <p role="alert">{t('Could not copy the address.')}</p>}</> : t('Address unavailable')}</div>
    <p className="text-sm text-muted-foreground">{app.liveVersion ? t('Version {version}', { version: app.liveVersion }) : t('Version unavailable')}{changed && ` · ${changed}`}</p>
    {app.planLines?.map(line => <p key={line.id} data-elanous-plan-line={line.id} className={line.id === 'share-warning' || line.id === 'publication-choice' ? 'text-sm font-medium text-amber-700' : 'text-sm text-muted-foreground'}>{line.text}</p>)}
    {app.workCounts && <p className="text-sm text-muted-foreground">{t('Remaining {remaining} · Failed {failed}', { remaining: app.workCounts.remaining, failed: app.workCounts.failed })}</p>}
    {action === 'open' && open ? <a className="mt-auto inline-flex min-h-11 items-center self-start rounded-md border border-border px-4" href={open}>{t('Open')}</a> : action && <button type="button" disabled={busy} onClick={() => action === 'publish' || action === 'rollback' ? setAsk(true) : void run()} className="mt-auto min-h-11 self-start rounded-md border border-border px-4 disabled:opacity-50">{t(action === 'publish' ? 'Publish' : action === 'restore' ? 'Restore' : 'Roll back')}</button>}
    {app.kind === 'job' && app.availableActions.includes('run-now') && <button type="button" disabled={busy} onClick={() => void run('run-now')} className="min-h-11 self-start rounded-md border border-border px-4 disabled:opacity-50">{t('Run now')}</button>}
    {ask && (action === 'publish' || action === 'rollback') && <AskSheet app={app} action={action} t={t} onClose={() => setAsk(false)} onApprove={() => { setAsk(false); void run(); }} />}
    {app.id?.startsWith('hosted:') && <BuildHistory id={app.id} />}
    {error && <p role="alert" className="text-sm">{t('Could not complete the action. Try again later.')}</p>}
    {loadPlace && <PlaceTab load={loadPlace} korean={korean} />}
  </article>;
}
