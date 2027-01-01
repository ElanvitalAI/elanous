'use client';

// INSTANT-APPS — an app a chat made, running. The page itself is closed (lib/instant-app.ts); this view holds the microphone and the voice
// and asks this computer for the rest. The microphone starts only after the person's yes for this app, and the view shows that it is on.
import { useCallback, useEffect, useRef, useState } from 'react';
import { INSTANT_APPS, INSTANT_APP_CHANGED, instantAppDoc, liveHearing, speechCutter, type Heard, type InstantApp } from '@/lib/instant-app';
import { MADE_PAGE_SANDBOX } from '@/lib/made-page';
import { useWords } from '@/lib/screen-words';
import { CommentLayer } from '@/components/my-apps/preview/CommentLayer';
import { startVoiceCapture } from '@/voice/voice-capture';
import { onlySaidIn } from '../../../../../src/instant-apps/said-in';
import { createPreviewData } from '../../../../../src/instant-apps/preview-data';
import { AppVersionPreviews } from './AppVersionPreviews';

type Ask = { elanous: 'ask'; id: number; act: string; data: Record<string, unknown> };
const LOOK_AGAIN_MS = 4_000;

/** The computer's answers: the connected app's client, or plain requests of a page that a link opened. */
export interface AppClient { fetchResponse(path: string, init?: RequestInit): Promise<Response>; fetchJson<T>(path: string, init?: RequestInit): Promise<T> }

export function InstantAppView({ client, slug, version, onClose, onTitle, onErrorDraft, linked = false, newestOnOpen = false }: { client: AppClient; slug: string; version?: number; onClose?: () => void; onTitle?: (title: string) => void; onErrorDraft?: (text: string) => void; linked?: boolean; newestOnOpen?: boolean }) {
  const t = useWords();
  const [got, setGot] = useState<{ app: InstantApp; page: string } | 'gone' | 'version-unavailable' | 'failed' | null>(null);
  const [asking, setAsking] = useState<((yes: boolean) => void) | null>(null);
  const [hearing, setHearing] = useState(false);
  const [commenting, setCommenting] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [versionError, setVersionError] = useState(false);
  const [changingVersion, setChangingVersion] = useState(false);
  const versionChange = useRef(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const app = useRef<InstantApp | null>(null);
  const newest = useRef(newestOnOpen);
  const [shownVersion, setShownVersion] = useState<number | null>(null);
  const mic = useRef<{ stop(): Promise<void> | void } | null>(null);
  const sound = useRef<HTMLAudioElement | null>(null);
  const speaking = useRef(0);
  const awake = useRef<{ release(): Promise<void> } | null>(null);

  const load = useCallback(async (onlyNew: boolean): Promise<void> => {
    try {
      let next = await client.fetchJson<{ app: InstantApp; page: string }>(`${INSTANT_APPS}/${slug}${version === undefined ? '' : `?v=${version}`}`);
      if (onlyNew && (version !== undefined || (app.current?.current === next.app.current
        && JSON.stringify(app.current?.versions) === JSON.stringify(next.app.versions)))) return;
      const shown = version ?? (newest.current ? next.app.versions.filter(one => !one.preview).at(-1)?.n : next.app.current);
      if (shown !== undefined && shown !== next.app.current && version === undefined) {
        next = await client.fetchJson<{ app: InstantApp; page: string }>(`${INSTANT_APPS}/${slug}?v=${shown}`);
      }
      app.current = next.app;
      setShownVersion(shown ?? next.app.current);
      setGot(next);
    } catch (error) {
      if (!onlyNew) setGot(error instanceof Error && error.message === 'version-unavailable' ? 'version-unavailable'
        : error instanceof Error && error.message === 'no-such-app' ? 'gone' : 'failed');
      /* a line that dropped keeps the app on the screen */
    }
  }, [client, slug, version]);

  const quiet = useCallback(async (): Promise<void> => {
    const open = mic.current;
    mic.current = null;
    setHearing(false);
    void awake.current?.release().catch(() => {});
    awake.current = null;
    await open?.stop();
  }, []);

  useEffect(() => {
    void load(false);
    const again = (): void => { if (document.visibilityState === 'visible') void load(true); };
    const reopen = (): void => { if (newestOnOpen) { newest.current = true; void load(false); } };
    const timer = setInterval(again, LOOK_AGAIN_MS); // interval: a version made in another window or on the computer
    window.addEventListener(INSTANT_APP_CHANGED, again);
    window.addEventListener('elanous-instant-app-reopen', reopen);
    return () => { clearInterval(timer); window.removeEventListener(INSTANT_APP_CHANGED, again); window.removeEventListener('elanous-instant-app-reopen', reopen); void quiet(); sound.current?.pause(); };
  }, [load, quiet, newestOnOpen]);

  useEffect(() => {
    const previewData = version === undefined ? undefined : createPreviewData(window.localStorage);
    const post = (act: string, body: Record<string, unknown>): Promise<Response> =>
      client.fetchResponse(`${INSTANT_APPS}/${slug}/${act}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const words = async (act: string, body: Record<string, unknown>): Promise<unknown> => {
      const res = await post(act, body);
      if (!res.ok) throw new Error(act);
      return res.json();
    };
    const tell = (message: Record<string, unknown>): void => frame.current?.contentWindow?.postMessage(message, '*');

    async function allowed(): Promise<boolean> {
      if (app.current?.allowed?.includes('microphone')) return true;
      const yes = await new Promise<boolean>((done) => setAsking(() => done));
      setAsking(null);
      if (yes) app.current = ((await words('allow', { ability: 'microphone', on: true })) as { app: InstantApp }).app;
      return yes;
    }
    async function listen(language?: string, place?: 'near' | 'far'): Promise<true> {
      if (mic.current) return true;
      if (!(await allowed())) throw new Error('not-allowed');
      const heard = (said: Heard): void => tell({ elanous: 'heard', said });
      // Words while people talk; a computer without such a service gets whole sentences instead.
      const live = await liveHearing((path, init) => client.fetchResponse(path, init), slug, language?.split('-')[0], (said) => { heard(said); if (said.error) void quiet(); }).catch(() => null);
      const cutter = live ? null : speechCutter((pcm) => {
        const body = new FormData();
        body.set('audio', new Blob([pcm as BlobPart]), 'speech.pcm');
        if (language) body.set('lang', language.split('-')[0]!);
        void client.fetchJson<{ transcript: string; language?: string }>('/v1/voice/transcribe', { method: 'POST', body })
          .then((said) => { const text = onlySaidIn(said.transcript.trim(), language); if (text) heard({ text, language: said.language }); })
          .catch(() => heard({ text: '', error: 'speech' }));
      });
      let open: Awaited<ReturnType<typeof startVoiceCapture>>;
      // Its own voice is not somebody talking.
      try { open = await startVoiceCapture({ ...(place ? { place } : {}), onFrame: (pcm) => { if (!speaking.current) (live ?? cutter)!.push(Uint8Array.from(pcm)); } }); } catch (error) { live?.stop(); throw error; }
      mic.current = { stop: async () => { await open.stop(); live?.stop(); cutter?.end(); } };
      // A phone that goes dark stops the microphone.
      awake.current = await (navigator as { wakeLock?: { request(kind: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').catch(() => null) ?? null;
      setHearing(true);
      return true;
    }
    async function speak(text: string, language?: string): Promise<true> {
      speaking.current += 1;
      try {
        const res = await post('speak', { text, language });
        if (res.ok) {
          const url = URL.createObjectURL(await res.blob());
          const player = (sound.current ??= new Audio());
          await new Promise<void>((done, fail) => { player.onended = () => done(); player.onerror = () => fail(new Error('sound')); player.src = url; player.play().catch(fail); }).finally(() => URL.revokeObjectURL(url));
        } else if ('speechSynthesis' in window) {
          await new Promise<void>((done) => { const said = new SpeechSynthesisUtterance(text); if (language) said.lang = language; said.onend = () => done(); said.onerror = () => done(); window.speechSynthesis.speak(said); });
        } else throw new Error('no-voice');
        return true;
      } finally { speaking.current -= 1; }
    }
    async function act(ask: Ask): Promise<unknown> {
      const { data } = ask;
      const text = String(data.text ?? '');
      const language = typeof data.language === 'string' ? data.language : undefined;
      const name = `elanous.instant-app.${slug}.${String(data.name ?? '').slice(0, 60)}`;
      switch (ask.act) {
        case 'translate': case 'ask': return words(ask.act, data);
        case 'speak': return speak(text, language);
        case 'listen': return listen(language, data.sound === 'far' || data.sound === 'near' ? data.sound : undefined);
        case 'stop': await quiet(); return true;
        case 'keep': if (previewData) return previewData.keep(name, data.value); window.localStorage.setItem(name, JSON.stringify(data.value ?? null).slice(0, 100_000)); return true;
        case 'kept': return previewData ? previewData.kept(name) : JSON.parse(window.localStorage.getItem(name) ?? 'null') as unknown;
        default: throw new Error('no-such-act');
      }
    }
    const onAsk = (event: MessageEvent): void => {
      const ask = event.data as Ask | null;
      // Only the page of this view: another frame has another window.
      if (!frame.current?.contentWindow || event.source !== frame.current.contentWindow) return;
      if ((event.data as { elanous?: string })?.elanous === 'app-error') {
        const line = (event.data as { line?: unknown }).line;
        if (typeof line === 'string' && line.trim()) setErrors((before) => [...before, line.slice(0, 2000)].slice(-20));
        return;
      }
      if (ask?.elanous !== 'ask') return;
      act(ask).then((value) => tell({ elanous: 'answer', id: ask.id, value }), (error: unknown) => tell({ elanous: 'answer', id: ask.id, error: error instanceof Error ? error.message : 'failed' }));
    };
    window.addEventListener('message', onAsk);
    return () => window.removeEventListener('message', onAsk);
  }, [client, slug, version, quiet]);

  useEffect(() => { setErrors([]); }, [slug, version, got && typeof got !== 'string' ? got.app.current : null]);
  const title = got && typeof got !== 'string' ? got.app.title : null;
  useEffect(() => { if (title) onTitle?.(title); }, [title]); // eslint-disable-line react-hooks/exhaustive-deps -- told once per title
  const button = 'inline-flex min-h-11 shrink-0 items-center rounded-md border border-border px-2.5 py-1 hover:bg-muted';
  if (got === null) return <p role="status" className="p-4 text-sm text-muted-foreground">{t('Opening…')}</p>;
  if (typeof got === 'string') return <p role="alert" className="p-4 text-sm">{t(got === 'version-unavailable' ? 'This version is unavailable. It may have been archived.' : got === 'gone' ? 'This app is not on this computer any more.' : 'Could not open this app. Try again.')} {onClose && <button type="button" onClick={onClose} className={button}>{t('Close')}</button>}</p>;
  const publishedVersions = got.app.versions.filter(one => !one.preview);
  const older = publishedVersions.find((one) => one.n === got.app.previous)
    ?? publishedVersions.filter((one) => one.n < got.app.current).at(-1);
  const use = async (n: number): Promise<void> => {
    if (versionChange.current) return;
    versionChange.current = true;
    setChangingVersion(true);
    setVersionError(false);
    try {
      await client.fetchJson(`${INSTANT_APPS}/${slug}/use`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version: n }) });
      newest.current = false;
      await load(false);
    } catch {
      setVersionError(true);
    } finally {
      versionChange.current = false;
      setChangingVersion(false);
    }
  };
  return (
    <section data-elanous-instant-app={slug} aria-label={got.app.title} className="relative flex h-full min-h-0 flex-col bg-background">
      <header data-hearing={hearing ? '' : undefined} className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
        {onClose && <button type="button" onClick={onClose} data-elanous-instant-app-close className={button}>{t('Apps')}</button>}
        <strong className="min-w-0 flex-1 break-words text-sm">{got.app.title}</strong>
        {hearing && <button type="button" data-elanous-instant-app-hearing onClick={() => void quiet()} className="inline-flex min-h-11 shrink-0 items-center rounded-md bg-destructive px-2.5 py-1 font-medium text-white">{t('Listening — stop')}</button>}
        {older && !linked && <button type="button" data-elanous-instant-app-back disabled={changingVersion} onClick={() => void use(older.n)} className={button}>{t('Back to the version before')}</button>}
        {!linked && publishedVersions.at(-1) && publishedVersions.at(-1)!.n !== got.app.current && <button type="button" disabled={changingVersion} onClick={() => void use(publishedVersions.at(-1)!.n)} className={button}>{t('Return to newest version')}</button>}
        {!linked && <label>Version <select aria-label="Choose a version" disabled={changingVersion} value={shownVersion ?? got.app.current} onChange={(event) => void use(Number(event.target.value))} className={`${button} min-w-0`}>
          {version !== undefined && got.app.versions.some(one => one.n === version && one.preview) && <option value={version} disabled>v{version} (preview)</option>}
          {publishedVersions.map((version) => <option key={version.n} value={version.n}>v{version.n}{version.n === got.app.previous ? ' (previously live)' : ''}</option>)}
        </select></label>}
        <span className="shrink-0 text-muted-foreground">v{shownVersion ?? got.app.current}</span>
        <button type="button" data-elanous-instant-app-comments aria-pressed={commenting} onClick={() => setCommenting(open => !open)} className={button}>{t('Comments')}</button>
      </header>
      {versionError && <p role="alert" className="border-b border-border p-2 text-sm">{t('Could not change the version. The running version may not have changed. Try again.')}</p>}
      {!linked && <AppVersionPreviews slug={slug} versions={got.app.versions} />}
      {errors.length > 0 && <details className="border-b border-border p-2 text-sm"><summary>App errors</summary>{errors.map((line, index) => onErrorDraft ? <button type="button" key={index} data-elanous-app-error className="block text-left" onClick={() => onErrorDraft(`Please help fix ${got.app.title} (version ${shownVersion ?? got.app.current}).\n\n${errors.slice(0, index + 1).join('\n')}`)}>{line}</button> : <p key={index} data-elanous-app-error>{line}</p>)}</details>}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <iframe key={shownVersion ?? got.app.current} ref={frame} title={got.app.title} srcDoc={instantAppDoc(got.page)} sandbox={MADE_PAGE_SANDBOX} referrerPolicy="no-referrer" className="min-h-0 w-full flex-1 border-0 bg-white" />
        <CommentLayer client={client} slug={slug} version={shownVersion ?? got.app.current} open={commenting} onClose={() => setCommenting(false)} />
      </div>
      {asking && <div role="alertdialog" aria-label={t('May this app use the microphone?')} data-elanous-instant-app-ask className="absolute inset-x-3 bottom-3 rounded-xl border border-border bg-card p-4 text-sm shadow-lg">
        <p className="font-semibold">{t('May this app use the microphone?')}</p>
        <p className="mt-1 text-muted-foreground">{t('The app gets the words only. The sound goes to the speech service of this computer.')}</p>
        <p className="mt-1 text-muted-foreground">{t('Allow it only for an app you trust. An app could pass on what it hears.')}</p>
        <div className="mt-3 flex gap-2">
          <button type="button" data-elanous-instant-app-yes onClick={() => asking(true)} className="min-h-11 rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground">{t('Allow')}</button>
          <button type="button" data-elanous-instant-app-no onClick={() => asking(false)} className="min-h-11 rounded-md border border-border px-4 py-2">{t('Not now')}</button>
        </div>
      </div>}
    </section>
  );
}
