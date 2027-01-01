'use client';
// ONE-DOOR-FOR-NOTICES — the one simple place to change notices: this device, which devices are called, and the quiet hours.
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { SettingsCard } from '@/components/settings/SettingsCard';
import { PlainError } from '@/components/shell/PlainError';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { noticeLines, noticeList, useNotices, type NoticeRules } from '@/lib/notices';
import { useKorean, useWords } from '@/lib/screen-words';
import { getNotificationStatus } from '@/lib/web-push';
import { useNoticesHere } from './use-notices-here';

export function NoticeSettingsCard() {
  const { config } = useDaemon(), t = useWords(), korean = useKorean(), { rules, phones } = useNotices();
  const server = useMemo(() => ({ baseUrl: config.baseUrl, token: config.token ?? '' }), [config.baseUrl, config.token]);
  const here = useNoticesHere(server), [tested, setTested] = useState(false);
  useEffect(() => { if (server.baseUrl && server.token) void noticeList(server); }, [server]);
  const save = (change: Partial<NoticeRules>): void => {
    if (rules) void noticeList(server, '/settings', { ...rules, ...change }).then((saved) => { if (!saved) toast.error(t('Could not be saved. Try again.')); });
  };
  const test = async (): Promise<void> => {
    setTested(true);
    if (!getNotificationStatus().cachedId) { new Notification(...((lines) => [lines.title, { body: lines.body, tag: 'test' }] as const)(noticeLines({ kind: 'test', name: '', n: 1 }, korean))); return; }
    const sent = await fetch(`${server.baseUrl.replace(/\/$/, '')}/v1/push/test`, { method: 'POST', headers: { authorization: `Bearer ${server.token}` } }).then((answer) => answer.ok, () => false);
    if (!sent) toast.error(t('The test could not be sent.'));
  };
  const remove = (id: string): void => {
    void fetch(`${server.baseUrl.replace(/\/$/, '')}/v1/push/subscribe/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { authorization: `Bearer ${server.token}` } })
      .then((answer) => answer.ok || answer.status === 404, () => false).then((gone) => { if (!gone) toast.error(t('Could not be saved. Try again.')); return noticeList(server); });
  };
  const row = 'flex min-h-8 items-center justify-between gap-3 text-sm max-md:min-h-12';
  const Tick = ({ label, on, change }: { label: string; on: boolean; change: (on: boolean) => void }) => (
    <label className={row}><span>{label}</span><input type="checkbox" checked={on} onChange={(event) => change(event.target.checked)} className="h-4 w-4 accent-primary" /></label>
  );
  return (
    <SettingsCard data-testid="webpush-section" title={t('Notices')} lead={t('You are called when something waits for you or something you started has ended, on the one device you are using.')}>
      <div className={row}>
        <span>{t('This device')} · <span className="text-muted-foreground">{here.here === 'on' ? t('On') : here.here === 'blocked' || here.here === 'refused' ? t('Blocked') : t('Off')}</span></span>
        <span className="flex gap-2">
          {here.here === 'on' && <>
            <Button variant="ghost" size="sm" data-testid="webpush-test" onClick={() => { void test(); }}>{t('Send a test')}</Button>
            <Button variant="outline" size="sm" data-testid="webpush-disable" disabled={here.busy} onClick={() => { void here.turnOff(); }}>{t('Turn off')}</Button>
          </>}
          {here.here === 'refused' && <Button size="sm" data-testid="notices-open-settings" onClick={here.settings}>{t('Open settings')}</Button>}
          {here.here === 'off' && <Button size="sm" data-testid="webpush-enable" disabled={here.busy || !server.baseUrl} onClick={() => { void here.turnOn(); }}>{t('Turn on')}</Button>}
        </span>
      </div>
      {here.here === 'on' && here.system === 'unasked' && <p className="text-xs text-muted-foreground">{t('This computer has not allowed notices yet. Send a test, then choose «Allow» when it asks.')}</p>}
      {/* An older app cannot say what the computer's own settings hold: only the person can see that nothing came. */}
      {here.here === 'on' && here.system === 'unknown' && tested && isDesktopUserAgent(navigator.userAgent) && <p data-testid="notices-not-seen" className="text-xs text-muted-foreground">{t('Nothing appeared? Allow Elanous under Notifications in the settings of this computer.')}</p>}
      {phones.map((phone) => (
        <div key={phone.id} className={row}>
          <span className="min-w-0 truncate">{phone.label}</span>
          <Button variant="outline" size="sm" aria-label={t('Stop notices on {name}', { name: phone.label })} onClick={() => remove(phone.id)}>{t('Remove')}</Button>
        </div>
      ))}
      {here.here === 'none' && <p className="text-xs text-muted-foreground">{t('On an iPhone, first add Elanous to the home screen: Share, then «Add to Home Screen».')}</p>}
      {(here.here === 'blocked' || here.here === 'refused') && <p className="text-xs text-muted-foreground">{here.trouble}</p>}
      {here.failed && <PlainError data-testid="webpush-error" raw={here.failed}>{t('Notifications could not be switched on.')}</PlainError>}
      {rules && <div className="border-t border-border pt-2">
        <Tick label={t('Call me on the computer')} on={rules.computer} change={(computer) => save({ computer })} />
        <Tick label={t('Call me on the phone when I am away from the computer')} on={rules.phone} change={(phone) => save({ phone })} />
        <Tick label={t('Quiet hours')} on={rules.quiet.on} change={(on) => save({ quiet: { ...rules.quiet, on } })} />
        {rules.quiet.on && <div className="flex items-center gap-2 text-sm">
          <Input type="time" required aria-label={t('Quiet from')} value={rules.quiet.from} className="w-32" onChange={(event) => { if (event.target.value) save({ quiet: { ...rules.quiet, from: event.target.value } }); }} />
          <span aria-hidden="true">–</span>
          <Input type="time" required aria-label={t('Quiet until')} value={rules.quiet.to} className="w-32" onChange={(event) => { if (event.target.value) save({ quiet: { ...rules.quiet, to: event.target.value } }); }} />
        </div>}
        <p className="mt-2 text-xs text-muted-foreground">{t('In the quiet hours nothing calls you; what ended is told once in the morning, in the time zone you are in.')}</p>
      </div>}
    </SettingsCard>
  );
}
