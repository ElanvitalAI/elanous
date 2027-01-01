'use client';

// DEVICE-CLIENT — Settings → 기기: the person's own yes to devices at home, the six digits, what each may do, and the end of one.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { SettingsCard } from './SettingsCard';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useWords, type Words } from '@/lib/screen-words';
import { publishedPageQrDataUrl } from '@/lib/published-page-qr';
import { cn } from '@/lib/utils';
import type { DaemonClient } from '@/lib/daemon-client';
import {
  HOUSE_DEVICES_PATH, type DeviceWish, type HouseDevice, type HouseDevicesAnswer, type HouseState, type OutsideState, type WaitingDevice,
} from '../../../../../src/device-door/house-devices-contract';

const LOOK_MS = 2_500;
const KIND: Readonly<Record<string, string>> = { lg: 'LG screen', samsung: 'Samsung screen', appletv: 'Apple TV', glasses: 'Glasses', ipad: 'iPad', phone: 'Phone', watch: 'Smart watch' };
const SHARED = ['lg', 'samsung', 'appletv'];
const NO: Readonly<Partial<Record<HouseState, string>>> = {
  'not-offered': 'This computer is a server or belongs to a company. Connect devices to your own Mac or Windows PC.',
  'no-network': 'No home network was found. Join the Wi-Fi of the house.',
  'other-network': 'This is another network than the one you allowed, so the devices are cut off.',
  'cannot-open': 'The devices cannot be reached: another program uses their port. Close the second Elanous and try again.',
};
const REFUSED: Readonly<Record<string, string>> = {
  wrong: 'The digits are not the same. Look at the device again.', over: 'The time is over. Start again on the device.', full: 'There are twenty devices already. End one first.',
  other: 'These are the digits of another device. Choose that one above.',
};

// The same sizes as «My tools»: 16 px letters and 44 px targets on a phone, the sizes of DESIGN.md in a window.
const TEXT = 'text-lg sm:text-sm';
const SMALL = 'text-lg sm:text-xs';
const PRESS = 'min-h-11 text-lg sm:min-h-8 sm:text-[13px]';

type Level = 'look' | 'start' | 'decide';
const LEVELS: readonly (readonly [Level, string])[] = [['look', 'Only look'], ['start', 'Look and start work'], ['decide', 'Look, start and decide']];
const levelOf = (may: readonly string[]): Level => may.includes('decide') ? 'decide' : may.includes('say') ? 'start' : 'look';
/** A yes to words nobody sees is no yes: whoever may decide also sees names and results. */
const wishOf = (level: Level, words: boolean): DeviceWish => ({
  may: level === 'decide' ? ['see', 'say', 'decide'] : level === 'start' ? ['see', 'say'] : ['see'], titles: words || level === 'decide', answers: words || level === 'decide',
});

function ago(at: string, t: Words): string {
  const min = Math.floor((Date.now() - Date.parse(at)) / 60_000);
  return min < 1 ? t('just now') : min < 60 ? t('{n} min ago', { n: min }) : min < 1_440 ? t('{n} h ago', { n: Math.floor(min / 60) }) : t('{n} days ago', { n: Math.floor(min / 1_440) });
}

function Rights({ name, level, words, shared, busy, choose }: { name: string; level: Level; words: boolean; shared: boolean; busy: boolean; choose: (level: Level, words: boolean) => void }) {
  const t = useWords();
  return <fieldset className="space-y-2" disabled={busy}>
    <legend className={cn('mb-1 font-medium', TEXT)}>{t('What it may do')}</legend>
    <div className="flex flex-wrap gap-2">
      {LEVELS.map(([id, label]) => <Button key={id} type="button" variant={level === id ? 'default' : 'outline'} aria-pressed={level === id} className={PRESS} data-level={id} onClick={() => choose(id, words)}>{t(label)}</Button>)}
    </div>
    {level === 'decide' && <p className={cn('text-muted-foreground', SMALL)}>{t('It decides only what can be taken back. Payments, sending and deleting stay in this app.')}</p>}
    <label className={cn('flex min-h-11 items-center gap-2 sm:min-h-8', TEXT)}>
      <input type="checkbox" name={`words-${name}`} checked={words || level === 'decide'} disabled={busy || level === 'decide'} onChange={(event) => choose(level, event.target.checked)} />
      {t('Show what the work is about and its results')}
    </label>
    {level === 'decide' ? <p className={cn('text-muted-foreground', SMALL)}>{t('To decide, it has to show what it is about.')}</p>
      : shared && words && <p className={cn('text-muted-foreground', SMALL)}>{t('Everyone in front of the screen can read it.')}</p>}
  </fieldset>;
}

type Ask = (method: string, suffix?: string, body?: unknown) => Promise<{ ok: boolean; said: Record<string, unknown> } | null>;

function Joining({ waiting, busy, ask, done }: { waiting: readonly WaitingDevice[]; busy: boolean; ask: Ask; done: () => Promise<void> }) {
  const t = useWords();
  // The rights below and the digits belong to one device: with several waiting the person says which one first.
  const [ref, setRef] = useState<string | null>(null);
  const meant = waiting.find((one) => one.ref === ref) ?? (waiting.length === 1 ? waiting[0]! : null), shared = !meant || SHARED.includes(meant.kind);
  const nameOf = (one: WaitingDevice) => one.name || t(KIND[one.kind] ?? one.kind);
  const [digits, setDigits] = useState('');
  const [chosen, setChosen] = useState<{ ref: string; level: Level; words: boolean } | null>(null);
  const [no, setNo] = useState<string | null>(null);
  const { level, words } = chosen && chosen.ref === meant?.ref ? chosen : { level: shared ? 'look' as const : 'start' as const, words: !shared };
  return <form className="space-y-3 rounded-lg bg-muted/50 p-3" data-joining onSubmit={(event) => {
    event.preventDefault(); setNo(null);
    void ask('POST', '/accept', { digits, ref: meant?.ref, ...wishOf(level, words) }).then(async (got) => {
      if (got?.ok) { setDigits(''); setChosen(null); setRef(null); await done(); } else setNo(REFUSED[String(got?.said.why)] ?? 'That did not work. Try again.');
    });
  }}>
    <p className={cn('font-semibold', TEXT)}>{waiting.length === 1 ? t('{name} wants to connect.', { name: nameOf(waiting[0]!) }) : t('{n} devices want to connect.', { n: waiting.length })}</p>
    {waiting.length > 1 && <div role="group" aria-label={t('Which one do you connect?')} className="space-y-2">
      <p className={cn('font-medium', TEXT)}>{t('Which one do you connect?')}</p>
      <div className="flex flex-wrap gap-2">{waiting.map((one) => <Button key={one.ref} type="button" variant={meant === one ? 'default' : 'outline'} aria-pressed={meant === one} disabled={busy} className={PRESS} data-waits={one.kind}
        onClick={() => { setRef(one.ref); setChosen(null); setNo(null); }}>{one.name ? `${one.name} · ${t(KIND[one.kind] ?? one.kind)}` : nameOf(one)}</Button>)}</div>
    </div>}
    <label className={cn('block font-medium', TEXT)}>{t('Six digits on the device')}
      <input inputMode="numeric" autoComplete="off" maxLength={7} value={digits} disabled={busy || !meant} data-digits aria-invalid={no ? true : undefined}
        className="mt-1 block h-11 w-40 rounded-lg border border-input bg-card px-2.5 text-2xl font-semibold tabular-nums tracking-widest" onChange={(event) => { setRef(meant?.ref ?? null); setDigits(event.target.value.replace(/[^\d ]/gu, '')); setNo(null); }} />
    </label>
    {no && <p role="alert" className={cn('text-destructive', SMALL)}>{t(no)}</p>}
    <Rights name="new" level={level} words={words} shared={shared} busy={busy || !meant} choose={(l, w) => meant && setChosen({ ref: meant.ref, level: l, words: w })} />
    <Button type="submit" className={PRESS} disabled={busy || !meant || digits.replace(/ /gu, '').length !== 6}>{t('Connect this device')}</Button>
  </form>;
}

function DeviceRow({ device, busy, act }: { device: HouseDevice; busy: boolean; act: (method: string, suffix: string, body?: unknown) => Promise<boolean> }) {
  const t = useWords();
  const [open, setOpen] = useState<'rights' | 'end' | null>(null);
  const level = levelOf(device.may), words = device.titles && device.answers, at = `/${device.id}`;
  return <li className="space-y-2 py-3" data-device={device.id}>
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
      <div className="min-w-0 flex-1 basis-56">
        <p className={cn('truncate font-semibold', TEXT)}>{device.name}</p>
        {device.condition && <p>{[device.condition.charge === undefined ? '' : `${device.condition.charge}%`, device.condition.charging === undefined ? '' : device.condition.charging ? t('charging') : t('not charging'), device.condition.locked === undefined ? '' : device.condition.locked ? t('locked to app') : t('not locked to app')].filter(Boolean).join(' · ')}</p>}
        <p className={cn('text-muted-foreground', SMALL)}>{[t(KIND[device.kind] ?? device.kind), t(LEVELS.find(([id]) => id === level)![1]), t(words ? 'Shows the work and its results' : device.titles ? 'Shows names, not results' : 'Shows no names'),
          device.outside && t('Also away from home'), t('last used {when}', { when: ago(device.lastSeen, t) })].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className={PRESS} aria-expanded={open === 'rights'} disabled={busy} onClick={() => setOpen(open === 'rights' ? null : 'rights')}>{t('Change')}</Button>
        <Button type="button" variant="ghost" className={PRESS} aria-expanded={open === 'end'} disabled={busy} data-end onClick={() => setOpen(open === 'end' ? null : 'end')}>{t('Disconnect')}</Button>
      </div>
    </div>
    <label className={cn('flex items-center gap-2', TEXT)}>{t('What this screen shows')}
      <select value={device.place ?? 'everything'} disabled={busy} onChange={(e) => void act('POST', at, { place: e.target.value })}>
        {(['everything', 'drawings', 'words', 'questions', 'drinks'] as const).map((place) => <option key={place} value={place}>{t(place)}</option>)}
      </select>
    </label>
    {open === 'rights' && <Rights name={device.id} level={level} words={words} shared={device.shared} busy={busy} choose={(l, w) => void act('POST', at, wishOf(l, w))} />}
    {open === 'end' && <div role="group" className={cn('space-y-2', TEXT)}>
      <p>{t('Disconnect {name}? It stops at once and has to join again.', { name: device.name })}</p>
      <div className="flex gap-2">
        <Button type="button" variant="destructive" className={PRESS} disabled={busy} data-end-yes onClick={() => void act('DELETE', at)}>{t('Yes, disconnect it')}</Button>
        <Button type="button" variant="ghost" className={PRESS} onClick={() => setOpen(null)}>{t('Cancel')}</Button>
      </div>
    </div>}
  </li>;
}

/** The road from outside is a yes of its own. The link is good once and for a few minutes, and is kept nowhere but on this page. */
function Glasses({ outside, busy, joining, ask, act }: { outside: OutsideState; busy: boolean; joining: boolean; ask: Ask; act: (method: string, suffix: string, body?: unknown) => Promise<boolean> }) {
  const t = useWords();
  const [made, setMade] = useState<{ link: string; until: number; qr: string } | null>(null);
  const [no, setNo] = useState(false);
  const on = outside === 'on' || outside === 'waiting';
  useEffect(() => { if (outside !== 'on' || joining) setMade(null); }, [outside, joining]);
  useEffect(() => { if (!made) return; const timer = setTimeout(() => setMade(null), Math.max(0, made.until - Date.now())); return () => clearTimeout(timer); }, [made]); // wait-reason: the link ends at this time
  const make = async () => {
    setNo(false); const got = await ask('POST', '/outside/invite', {}), link = got?.ok ? String(got.said.link) : '';
    const qr = link ? await publishedPageQrDataUrl(String(got!.said.code)).catch(() => '') : '';
    if (qr) setMade({ link, until: Number(got!.said.until), qr }); else setNo(true);
  };
  return <section className="space-y-2 border-t border-border pt-3" aria-label={t('Glasses, also away from home')} data-outside={outside}>
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className={cn('font-semibold', TEXT)}>{t('Glasses, also away from home')}</p>
        <p className={cn('text-muted-foreground', SMALL)}>{t(outside === 'not-here' ? 'This computer is not connected to elanous.app now, or elanous.app does not take glasses yet.' : 'Glasses reach this computer through elanous.app. Everything is sealed; elanous.app cannot read it.')}</p>
      </div>
      {outside !== 'not-here' && <label className="-my-2 -mr-2 flex size-11 shrink-0 cursor-pointer items-center justify-center">
        <input type="checkbox" role="switch" className="size-5" checked={on} disabled={busy} aria-label={t('Glasses, also away from home')} data-outside-switch onChange={() => void act('POST', '/outside', { on: !on })} />
      </label>}
    </div>
    {outside === 'waiting' && <p className={SMALL}>{t('It opens as soon as this computer is connected to elanous.app again.')}</p>}
    {outside === 'on' && !made && <Button type="button" variant="outline" className={PRESS} disabled={busy} data-invite onClick={() => void make()}>{t('Connect new glasses')}</Button>}
    {no && <p role="alert" className={cn('text-destructive', SMALL)}>{t('That did not work. Try again.')}</p>}
    {made && <div className="flex flex-wrap items-center gap-4" data-link={made.link}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a picture made on this page */}
      <img src={made.qr} alt={t('QR code for new glasses')} width={220} height={220} className="rounded-lg border border-border bg-white" />
      <div className="min-w-0 flex-1 basis-56 space-y-2">
        <p className={TEXT}>{t('Put the glasses on and look at this code. They show six digits; type them here.')}</p>
        <p className={cn('text-muted-foreground', SMALL)}>{t('If nothing happens: copy the link and add it in the Meta AI app under Device settings, Apps, Manage.')}</p>
        <p className={cn('text-muted-foreground', SMALL)}>{t('Good once, for five minutes. Do not pass it on.')}</p>
        <div className="flex gap-2">
          <Button type="button" variant="outline" className={PRESS} onClick={() => void navigator.clipboard?.writeText(made.link)}>{t('Copy the link')}</Button>
          <Button type="button" variant="ghost" className={PRESS} onClick={() => setMade(null)}>{t('Close')}</Button>
        </div>
      </div>
    </div>}
  </section>;
}

export function HouseDevicesCard({ lookMs = LOOK_MS }: { /** How often it looks who came to the door; a test does not wait that long. */ readonly lookMs?: number } = {}) {
  const t = useWords();
  const client: Pick<DaemonClient, 'fetchResponse'> | undefined = useOptionalDaemon()?.client;
  const [house, setHouse] = useState<HouseDevicesAnswer | null>(null);
  const [unread, setUnread] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const ask = useCallback<Ask>(async (method, suffix = '', body) => {
    if (!client) return null;
    try {
      const r = await client.fetchResponse(`${HOUSE_DEVICES_PATH}${suffix}`, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
      return { ok: r.ok, said: await r.json() as Record<string, unknown> };
    } catch { return null; }
  }, [client]);
  const look = useCallback(async (): Promise<void> => {
    const got = await ask('GET');
    if (!alive.current) return;
    if (got?.ok && Array.isArray(got.said.devices)) { setHouse(got.said as unknown as HouseDevicesAnswer); setUnread(false); } else setUnread(true);
  }, [ask]);
  useEffect(() => { void look(); }, [look]);
  const atHome = house?.state === 'on', listening = atHome || house?.outside === 'on' || house?.outside === 'waiting';
  useEffect(() => {
    if (!listening) return;
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') void look(); }, lookMs); // wait-reason: nobody tells the page that a device came to the door
    return () => clearInterval(timer);
  }, [listening, look, lookMs]);

  const act = async (method: string, suffix: string, body?: unknown): Promise<boolean> => {
    setBusy(true); setFailed(false);
    const got = await ask(method, suffix, body);
    await look();
    if (!alive.current) return false;
    setBusy(false);
    // A door that stays shut says why by itself; only an unread answer is a failure of this page.
    const done = got !== null && (got.ok || 'state' in got.said || 'outside' in got.said);
    setFailed(!done);
    return done;
  };

  const on = house !== null && house.state !== 'off' && house.state !== 'not-offered', no = house && NO[house.state];
  return <SettingsCard title={t('Devices at home')} aria-label={t('Devices at home')} data-testid="house-devices" lead={t('A screen, a watch or glasses at home can show your work and take your word.')}
    actions={house && house.state !== 'not-offered' && <label className="-my-2 -mr-2 flex size-11 cursor-pointer items-center justify-center">
      <input type="checkbox" role="switch" className="size-5" checked={on} disabled={busy} aria-label={t('Devices at home')} onChange={() => void act('POST', '/door', { on: !on })} />
    </label>}>
    {!house && !unread && <p className={cn('text-muted-foreground', SMALL)}>{t('Looking at your devices…')}</p>}
    {unread && <div className="space-y-2"><p role="alert" className={TEXT}>{t('Your devices could not be read. Check that Elanous is running on your computer.')}</p><Button type="button" variant="outline" className={PRESS} onClick={() => void look()}>{t('Try again')}</Button></div>}
    {failed && <p role="alert" className={cn('text-destructive', SMALL)}>{t('That did not work. Try again.')}</p>}
    {no && <p className={TEXT}>{t(no)}</p>}
    {house?.guestsUnknown && <p role="status" className={TEXT}>{t('The guest settings file could not be read, so shared screens act as if guests are here. Mend it in a terminal: eln guests off, or with guests here: eln guests on --occasion party')}</p>}
    {house?.state === 'other-network' && <Button type="button" className={PRESS} disabled={busy} onClick={() => void act('POST', '/door', { on: true })}>{t('Allow it on this network too')}</Button>}
    {atHome && <div>
      <p className={cn('text-muted-foreground', SMALL)}>{t('Type this address on the device')}</p>
      <p className="select-all text-2xl font-semibold tabular-nums" data-address>{house.address}{house.port === 31418 ? '' : `:${house.port}`}</p>
      {house.guestDay && <Button type="button" className={PRESS} disabled={busy} onClick={() => void act('POST', '/accept', { now: true })}>{t('Allow one new device for two minutes')}</Button>}
      {house.waiting.length === 0 && <p className={cn('mt-1 text-muted-foreground', SMALL)}>{t('Open Elanous on the device. When it shows six digits, a field for them appears here.')}</p>}
    </div>}
    {house && listening && house.waiting.length > 0 && <Joining waiting={house.waiting} busy={busy} ask={ask} done={look} />}
    {house?.most !== undefined && house.devices.length > 0 && <p data-places className={cn(house.devices.length < house.most ? 'text-muted-foreground' : 'font-medium', SMALL)}>
      {t('{n} of {most} places used', { n: house.devices.length, most: house.most })}{house.devices.length >= house.most && ` · ${t('Disconnect a device you no longer use to make room.')}`}
    </p>}
    {house && house.devices.length > 0 && <ul className="divide-y divide-border border-t border-border">{house.devices.map((device) => <DeviceRow key={device.id} device={device} busy={busy} act={act} />)}</ul>}
    {!unread && house && listening && house.devices.length === 0 && house.waiting.length === 0 && <p className={cn('text-muted-foreground', SMALL)}>{t('No device yet.')}</p>}
    {house && house.outside !== 'not-offered' && <Glasses outside={house.outside} busy={busy} joining={house.waiting.length > 0} ask={ask} act={act} />}
  </SettingsCard>;
}
