'use client';

import { useEffect, useMemo, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';
import { useDesktopShell } from '../../lib/desktop-menu-tree';
import { skydivePermissionRows, type SkydivePermissionPlatform, type SkydivePermissionRow, type SkydivePermissionStatus } from '../../../../../src/skydive-permissions';

type Row = SkydivePermissionRow;
type TrialStep = { id: 'permissions' | 'new-document' | 'type' | 'read-back' | 'close' | 'stop'; status: 'pass' | 'failed' | 'stopped'; reason?: string };
type TrialResult = { version: string; status: 'pass' | 'failed' | 'stopped'; steps: TrialStep[]; missing?: string[]; completedAt: string };
type NativeEvent = { platform?: SkydivePermissionPlatform; rows?: Record<string, unknown>; pending?: string[]; notice?: string; busy?: boolean; complete?: boolean; enabled?: boolean };
const statusText: Record<SkydivePermissionStatus, string> = { allowed: 'Allowed', ready: 'Ready', 'not-yet': 'Not yet', 'not-checked': 'Not checked' };
const normalize = (value: unknown): SkydivePermissionStatus => value === 'allowed' || value === 'ready' || value === 'not-yet' || value === 'not-checked' ? value : 'not-checked';

/** The way in from Settings. */
export function SkydivePermissionsCard() {
  const t = useWords();
  return <SettingsCard title={t('Skydive permissions')} lead={t('See in one place which system permissions screen control needs, and start the guide.')}><a className="inline-block text-sm text-link underline underline-offset-4" href="/app/skydive-permissions/">{t('Show permissions')}</a></SettingsCard>;
}

export function SkydivePermissionsPage() {
  const t = useWords();
  const { desktop } = useDesktopShell();
  const [platform, setPlatform] = useState<SkydivePermissionPlatform>('darwin');
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [trialBusy, setTrialBusy] = useState(false);
  const [trial, setTrial] = useState<TrialResult>();
  const definitions = useMemo(() => skydivePermissionRows(platform), [platform]);
  const emptyRows = () => definitions.map(row => ({ ...row, status: 'not-checked' as const }));
  // «Check again» stays usable while a step runs: it also ends a wait that never got an answer.
  const refresh = () => { setBusy(false); setRows(emptyRows()); window.open('elanous://screen-command/status', '_blank'); };

  useEffect(() => {
    if (!desktop) return;
    const detected: SkydivePermissionPlatform = /Win/i.test(navigator.platform) ? 'win32' : 'darwin';
    setPlatform(detected);
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<NativeEvent>).detail;
      if (!detail) return;
      const nextPlatform = detail.platform ?? detected;
      if (detail.platform) setPlatform(detail.platform);
      if (detail.enabled !== undefined) setEnabled(detail.enabled);
      if (detail.rows) setRows(skydivePermissionRows(nextPlatform).map(row => ({ ...row, status: normalize(detail.rows?.[row.id]) })));
      if (detail.rows || detail.notice) setNotice(detail.notice ? t(detail.notice) : '');
      if (detail.busy === false || detail.complete !== undefined) setBusy(false);
    };
    window.addEventListener('elanous-skydive-permissions', receive);
    const receiveTrial = (event: Event) => { const detail = (event as CustomEvent<TrialResult>).detail; if (detail) { setTrial(detail); setTrialBusy(false); } };
    window.addEventListener('elanous-skydive-trial', receiveTrial);
    refresh();
    return () => { window.removeEventListener('elanous-skydive-permissions', receive); window.removeEventListener('elanous-skydive-trial', receiveTrial); };
    // Initial platform detection is intentionally one time; native events carry the authoritative platform.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktop]);

  if (!desktop) return <main className="mx-auto max-w-2xl space-y-4 p-6" aria-labelledby="skydive-permissions-title"><header><h1 id="skydive-permissions-title" className="text-2xl font-semibold">{t('Skydive permissions')}</h1><p className="mt-1 text-sm text-muted-foreground">{t('Permission controls are available in the Elanous desktop app.')}</p></header></main>;

  const openRow = (row: Row) => { setBusy(true); window.open(`elanous://screen-command/${row.id}`, '_blank'); };
  const allowAll = () => { setBusy(true); setNotice(t('Follow each system settings step. You can skip a step and continue.')); window.open('elanous://screen-command/enable', '_blank'); };
  const useSkydive = (next: boolean) => { setEnabled(next); window.open(`elanous://screen-command/use-${next ? 'enable' : 'disable'}`, '_blank'); };
  const tryIt = () => { setTrialBusy(true); setTrial(undefined); window.open('elanous://screen-command/trial', '_blank'); };
  const shown = rows.length ? rows : emptyRows();
  const needed = shown.filter(row => trial?.missing?.includes(row.id));
  const stoppedAt = trial?.steps.find((step: TrialStep) => step.id === 'permissions' && step.status === 'failed');
  const why = !stoppedAt || needed.length ? '' : stoppedAt.reason === 'skydive_off' ? 'Switch the trial on first, then press «Try it» again.'
    : stoppedAt.reason === 'helper_missing' ? 'The part of Elanous that controls the screen is missing here. Install Elanous again.'
      : 'Your permissions could not be read. Nothing was changed. Press «Try it» again.';
  return <main className="mx-auto max-w-2xl space-y-4 p-6" aria-labelledby="skydive-permissions-title">
    <header><h1 id="skydive-permissions-title" className="text-2xl font-semibold">{t('Skydive permissions')}</h1><p className="mt-1 text-sm text-muted-foreground">{t('Skydive needs these system permissions to see and safely control the screen. The state is checked again when this page opens.')}</p></header>
    {notice && <p role="status" className="rounded border border-border bg-muted p-3 text-sm">{notice}</p>}
    <section className="rounded border border-border bg-card" aria-label={t('Skydive permissions')}>
      {shown.map(row => <div key={row.id} className="flex items-center gap-3 border-b border-border p-4 last:border-b-0">
        <div className="mr-auto min-w-0"><p className="font-medium">{t(row.label)}</p><p className="text-xs text-muted-foreground">{t(row.purpose)}</p><p className="text-[11px] text-muted-foreground">{t(row.feature)}</p></div>
        <span className="shrink-0 rounded bg-muted px-2 py-1 text-xs" data-permission-status={row.status}>{t(statusText[row.status])}</span>
        {row.status !== 'allowed' && row.status !== 'ready' && <button type="button" className="shrink-0 underline" disabled={busy} onClick={() => openRow(row)}>{t('Allow')}</button>}
      </div>)}
    </section>
    <div className="flex items-center gap-3"><button type="button" className="rounded bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50" disabled={busy} onClick={allowAll}>{t('Allow all')}</button><button type="button" className="underline" onClick={refresh}>{t('Check again')}</button></div>
    <section className="rounded-lg border border-border bg-card p-4" aria-label={t('Allow the Skydive trial on this computer')}>
      <button type="button" role="switch" aria-checked={enabled} className="flex items-center gap-2 font-semibold" onClick={() => useSkydive(!enabled)}>{t('Allow the Skydive trial on this computer')}: {enabled ? t('On') : t('Off')}</button>
      <p className="mt-1 text-sm text-muted-foreground">{t('It types one line into a new empty file and closes it. Off until you switch it on here.')}</p>
      <button type="button" className="mt-3 rounded bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50" disabled={!enabled || trialBusy || busy} onClick={tryIt}>{t('Try it')}</button>
      {trialBusy && <p role="status" className="mt-2 text-sm">{t('The one-minute trial is running.')}</p>}
      {trial && <div className="mt-3 space-y-2" aria-live="polite">
        <p className="font-medium">{trial.status === 'pass' ? t('Skydive works on this computer.') : trial.status === 'stopped' ? t('The trial was stopped.') : t('Skydive trial needs attention.')}</p>
        {trial.steps.some((step: TrialStep) => step.reason === 'editor_open') && <p role="status">{t(platform === 'win32' ? 'Close Notepad first, then try again.' : 'Close TextEdit first, then try again.')}</p>}
        {needed.length > 0 && <div role="status" data-trial-missing className="space-y-2">
          <p>{t('It stopped because the system does not allow this yet:')}</p>
          {needed.map(row => <div key={row.id} className="flex items-center gap-3"><div className="mr-auto min-w-0"><p className="font-medium">{t(row.label)}</p><p className="text-xs text-muted-foreground">{t(row.purpose)}</p></div><button type="button" className="shrink-0 underline" disabled={busy} onClick={() => openRow(row)}>{t('Show me where')}</button></div>)}
          <p className="text-sm text-muted-foreground">{t('Allow it there yourself, then press «Try it» again.')}</p>
        </div>}
        {why && <p role="status">{t(why)}</p>}
        {trial.steps.map((step: TrialStep) => <div key={step.id} className="flex items-center gap-2 text-sm"><span className="mr-auto">{t(`Trial step: ${step.id}`)}</span><span data-trial-step={step.id}>{step.status === 'pass' ? t('Passed') : step.status === 'stopped' ? t('Stopped') : step.reason === 'not_run' ? t('Not started') : t('Not done')}</span></div>)}
      </div>}
    </section>
    <p className="text-xs text-muted-foreground">{t('If you skip a permission, the feature that needs it will stay unavailable. This page never clicks a system permission for you.')}</p>
  </main>;
}
