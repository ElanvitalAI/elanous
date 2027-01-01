'use client';

// INSTANT-APPS — the apps made in a chat, first on the Apps screen; the same screen on the computer and on the phone. An app lives inside
// Elanous; «Take it out» gives it an address of its own on the private network, for another device or as an icon on a home screen.
import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { INSTANT_APPS, INSTANT_APP_CHANGED, type InstantApp } from '@/lib/instant-app';
import { useWords } from '@/lib/screen-words';

const LOOK_AGAIN_MS = 4_000;
interface AppLink { id: string; app: string; expiresAt: string }
interface MadeLink { id: string; url: string; qr: string; expiresAt: string }

export function InstantApps({ onOpen }: { onOpen: (slug: string) => void }) {
  const t = useWords();
  const { client } = useDaemon();
  const [apps, setApps] = useState<InstantApp[]>([]);
  const [links, setLinks] = useState<AppLink[]>([]);
  const [shown, setShown] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const load = useCallback(async (): Promise<void> => {
    try {
      const all = await client.fetchJson<{ apps: InstantApp[]; links?: AppLink[] }>(INSTANT_APPS);
      setApps(all.apps);
      setLinks(all.links ?? []);
    } catch { /* an older computer has none; the rest of the screen says when it does not answer */ }
  }, [client]);
  useEffect(() => {
    void load();
    const again = (): void => { if (document.visibilityState === 'visible') void load(); };
    const timer = setInterval(again, LOOK_AGAIN_MS); // interval: an app made in another window or on the computer
    window.addEventListener(INSTANT_APP_CHANGED, again);
    return () => { clearInterval(timer); window.removeEventListener(INSTANT_APP_CHANGED, again); };
  }, [load]);
  const tell = useCallback(async (slug: string, act: string, body: unknown): Promise<Response> => {
    const res = await client.fetchResponse(`${INSTANT_APPS}/${slug}/${act}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    await load();
    return res;
  }, [client, load]);
  return (
    <section aria-label={t('Made in the chat')} data-elanous-instant-apps className="space-y-2">
      <h2 className="text-sm font-semibold">{t('Made in the chat')}</h2>
      {apps.length === 0 ? <p className="text-sm text-muted-foreground">{t('Say in the chat what you need, for example «make me a translator». The app shows here.')}</p>
        : <ul className="grid items-start gap-3 md:grid-cols-2">{apps.map((app) => {
          const mine = links.filter((one) => one.app === app.slug);
          const more = shown === app.slug;
          return (
            <li key={app.slug} className="rounded-lg border border-border bg-card px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" data-elanous-instant-apps-open={app.slug} onClick={() => onOpen(app.slug)} className="min-h-11 min-w-0 flex-1 text-left">
                  <strong className="block break-words text-sm font-semibold">{app.title}</strong>
                  <span className="text-xs text-muted-foreground">{`v${app.current} · `}{t(mine.length ? 'Inside Elanous and on a link' : 'Inside Elanous')}</span>
                </button>
                <button type="button" aria-expanded={more} data-elanous-instant-apps-more={app.slug} onClick={() => { setShown(more ? null : app.slug); setAsked(null); }} className={SMALL}>{t(more ? 'Close' : 'Manage')}</button>
              </div>
              {more && <div className="mt-2 space-y-2 border-t border-border pt-2 text-xs">
                <TakeOut app={app.slug} links={mine} tell={tell} />
                <div className="flex flex-wrap gap-2">
                  {app.allowed?.includes('microphone') && <button type="button" onClick={() => void tell(app.slug, 'allow', { ability: 'microphone', on: false })} className={SMALL}>{t('Microphone off')}</button>}
                  {asked === app.slug
                    ? <button type="button" data-elanous-instant-apps-put-away={app.slug} onClick={() => { setAsked(null); setShown(null); void tell(app.slug, 'put-away', {}); }} className={`${SMALL} border-destructive text-destructive`}>{t('Yes, put it away')}</button>
                    : <button type="button" onClick={() => setAsked(app.slug)} className={SMALL}>{t('Put away')}</button>}
                </div>
              </div>}
            </li>);
        })}</ul>}
    </section>
  );
}
const SMALL = 'inline-flex min-h-11 shrink-0 items-center rounded-md border border-input bg-card px-3 text-[13px] font-medium hover:bg-muted';

/** The address is shown once, when it is made: only its hash is kept, so an old one can be ended but not read again. */
function TakeOut({ app, links, tell }: { app: string; links: AppLink[]; tell: (slug: string, act: string, body: unknown) => Promise<Response> }) {
  const t = useWords();
  const [made, setMade] = useState<MadeLink | 'busy' | 'failed' | null>(null);
  const [copied, setCopied] = useState(false);
  const make = async (): Promise<void> => {
    setMade('busy');
    setCopied(false);
    try {
      const res = await tell(app, 'link', {});
      setMade(res.ok ? await res.json() as MadeLink : 'failed');
    } catch { setMade('failed'); }
  };
  const fresh = made && typeof made === 'object' ? made : null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" data-elanous-instant-apps-link={app} disabled={made === 'busy'} onClick={() => void make()} className={SMALL}>{t('Take it out as a link')}</button>
        <span className="text-muted-foreground">{t('Opens on devices of your private network only.')}</span>
      </div>
      {made === 'failed' && <p role="alert" className="text-destructive">{t('No link was made: this computer is not on a private network.')}</p>}
      {fresh && <div data-elanous-instant-apps-made className="flex flex-wrap items-start gap-3 rounded-md bg-muted p-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- a picture made on this computer */}
        <img src={fresh.qr} alt={t('QR code of the link')} className="size-28 rounded-md bg-white" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => { void navigator.clipboard.writeText(fresh.url).then(() => setCopied(true), () => setCopied(false)); }} className={SMALL}>{t(copied ? 'Copied' : 'Copy the link')}</button>
            <a href={fresh.url} target="_blank" rel="noreferrer" className={SMALL}>{t('Open')}</a>
          </div>
          <p className="text-muted-foreground">{t('For an icon on an iPhone: open the link in Safari, then Share › Add to Home Screen.')}</p>
        </div>
      </div>}
      {links.map((one) => (
        <div key={one.id} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 break-words">{t('Link until {day}').replace('{day}', new Date(one.expiresAt).toLocaleDateString())}</span>
          <button type="button" data-elanous-instant-apps-unlink={one.id} onClick={() => { if (fresh?.id === one.id) setMade(null); void tell(app, 'unlink', { id: one.id }); }} className={SMALL}>{t('End the link')}</button>
        </div>
      ))}
    </div>
  );
}
