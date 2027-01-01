'use client';

// LOOK-AT-THIS (내부 문서 `APP-CAPTURE` §이거 봐) — one press: a picture of the window and the microphone. The small card shows both
// before anything is sent; Send puts them into the open chat, or into a new one whose answer stands in the card. Mounted once in the shell.
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import { LiveTalk, LiveTalkOffer } from '@/lib/live-eyes/can-talk';
import { KoreanDictation } from '@/components/chat/KoreanDictation';
import type { DictationWatch } from '@/components/chat/korean-dictation-contract';
import { MarkdownBody } from '@/components/chat/ChatMessage';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { browserWidgetLine } from '@/lib/browser-activity';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { answerAfter, askForPicture, chatOnPage, freeCorner, LOOK_BUTTON_EVENT, LOOK_EVENT, LOOK_PICTURE_EVENT, LOOK_ROOM_EVENT, lookPictureOf, newLookId, roomCard, whyWords, type Box, type LookButtonStep, type LookRoom, type LookRoomAsk, type LookWhy } from '@/lib/look-at-this';
import { currentProjectFromSearch } from '@/lib/project-chat-list';
import { isPwaRoute } from '@/lib/route-path';
import { useRunningChats } from '@/lib/running-chats';
import { useKorean, useWords } from '@/lib/screen-words';
import type { SessionTranscript } from '@/lib/sessions-store-api';
import { sendShared, type SharePlace } from '@/lib/share-into';
import { BROWSER_PAGE_EVENT } from '../../../../../src/maturity/desktop-browser-rail';
import { composingEnter } from '../../../../../src/one-box';

const PICTURE_WAIT_MS = 6000; // not-policy: the card comes without a picture when the window does not answer in this time
const CARD = { width: 360, height: 400 }; // not-policy: the room the card asks for when it looks for a free corner

interface Look {
  readonly id: string;
  readonly over: readonly Box[];
  readonly file?: File;
  readonly why?: LookWhy;
  /** The window has answered, or did not in time: the card may be seen. Before that it would stand in the picture. */
  readonly ready: boolean;
  /** Where it goes: the open chat, or the small one of the last look. */
  readonly chat: string | null;
  readonly onPage: boolean;
}
type Sent = { readonly id: string; readonly before: number; readonly answer: string | null; readonly failed: boolean };

/** `send` is another one only in tests. */
export function LookAtThis({ send: sendOut = sendShared }: { send?: typeof sendShared } = {}) {
  const t = useWords();
  const korean = useKorean();
  const daemon = useDaemon();
  const router = useRouter();
  const pathname = usePathname();
  const shell = useDesktopShell();
  const running = useRunningChats();
  const [look, setLook] = useState<Look | null>(null);
  const [src, setSrc] = useState('');
  const [said, setSaid] = useState('');
  const [listening, setListening] = useState<{ active: boolean; busy: boolean }>({ active: false, busy: false });
  const [step, setStep] = useState<'say' | 'wait-turn' | 'sending' | 'sent' | 'live'>('say');
  const [sent, setSent] = useState<Sent | null>(null);
  const [wrong, setWrong] = useState<{ words: string; why: string } | null>(null);
  const mic = useRef<DictationWatch | null>(null);
  const wants = useRef({ listen: false, stop: false, send: false });
  const box = useRef<HTMLTextAreaElement | null>(null);
  // What a press of the key reads: the key arrives outside of a drawing.
  const now = useRef({ look, said, step, session: daemon.sessionId, sent });
  now.current = { look, said, step, session: daemon.sessionId, sent };

  const close = useCallback((): void => {
    wants.current = { listen: false, stop: false, send: false };
    mic.current = null;
    setLook(null); setSaid(''); setWrong(null); setStep('say'); setSent(null); setListening({ active: false, busy: false });
  }, []);

  /** One press. Answers the id a picture is wanted for, or null when the press meant something else. */
  const press = useCallback((): string | null => {
    const { look: open, said: words, step: at, session, sent: last } = now.current;
    if (open && at === 'say') {
      if (mic.current?.active) { wants.current.stop = true; if (!mic.current.busy) mic.current.press(); }
      else if (open.ready && !words.trim()) mic.current?.press();
      else if (open.ready) box.current?.focus();
      return null;
    }
    if (open && (at === 'sending' || at === 'wait-turn' || at === 'live')) return null;
    const onPage = chatOnPage(), id = newLookId();
    wants.current = { listen: true, stop: false, send: false };
    mic.current = null;
    setSaid(''); setWrong(null); setStep('say'); setSent(null); setListening({ active: false, busy: false });
    const next: Look = { id, over: [], ready: false, chat: onPage ? session || null : last?.id ?? null, onPage };
    now.current = { ...now.current, look: next, step: 'say', said: '' };
    setLook(next);
    return id;
  }, []);

  useEffect(() => {
    if (!shell.desktop || window.top !== window) return;
    const key = (event: Event): void => {
      const detail = (event as CustomEvent<{ answer?: string }>).detail;
      if (!detail) return;
      const id = press();
      detail.answer = id ? `take:${id}` : 'done';
    };
    const button = (event: Event): void => {
      if ((event as CustomEvent<LookButtonStep>).detail === 'press') { const id = press(); if (id) askForPicture(id); return; }
      if (now.current.look && now.current.step === 'say') { wants.current.stop = true; if (mic.current?.active && !mic.current.busy) mic.current.press(); }
    };
    const picture = (event: Event): void => {
      const came = lookPictureOf((event as CustomEvent<unknown>).detail);
      if (came) setLook((was) => (was && was.id === came.id && !was.ready ? { ...was, over: came.over, file: came.file, why: came.why, ready: true } : was));
    };
    window.addEventListener(LOOK_EVENT, key); window.addEventListener(LOOK_BUTTON_EVENT, button); window.addEventListener(LOOK_PICTURE_EVENT, picture);
    return () => { window.removeEventListener(LOOK_EVENT, key); window.removeEventListener(LOOK_BUTTON_EVENT, button); window.removeEventListener(LOOK_PICTURE_EVENT, picture); };
  }, [press, shell.desktop]);

  const id = look?.id, ready = look?.ready ?? false, file = look?.file;
  useEffect(() => {
    if (!id || ready) return;
    const late = setTimeout(() => setLook((was) => (was?.id === id && !was.ready ? { ...was, why: 'failed', ready: true } : was)), PICTURE_WAIT_MS); // wait-reason: the picture is taken by the window; a window that gives none must not keep the card away
    return () => clearTimeout(late);
  }, [id, ready]);
  useEffect(() => {
    if (!file) { setSrc(''); return; }
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  useEffect(() => { if (ready) box.current?.focus(); }, [id, ready]);

  // Others keep silent while the microphone is open (apps/pwa/src/voice/spoken-answers.ts reads this).
  useEffect(() => {
    if (!listening.active) return;
    document.documentElement.dataset.elanousLooking = 'listening';
    return () => { delete document.documentElement.dataset.elanousLooking; };
  }, [listening.active]);

  const spot = look && ready ? freeCorner({ width: window.innerWidth, height: window.innerHeight }, CARD, look.over) : null;
  const [room, setRoom] = useState<LookRoom | null>(null);
  const covered = look !== null && ready && spot === null && look.over.length > 0;
  useEffect(() => {
    if (!covered) return;
    const ask = (detail: LookRoomAsk): LookRoomAsk => { window.dispatchEvent(new window.CustomEvent(LOOK_ROOM_EVENT, { detail })); return detail; };
    const given = ask({ want: true }).given;
    if (given) {
      const page = (event: Event): void => { if ((event as CustomEvent<unknown>).detail === false) setRoom(null); }; // the person went elsewhere: the card stays, in its usual corner
      setRoom(given);
      window.addEventListener(BROWSER_PAGE_EVENT, page);
      return () => { window.removeEventListener(BROWSER_PAGE_EVENT, page); ask({ want: false }); setRoom(null); };
    }
    console.log(browserWidgetLine('cover'));
    return () => { console.log(browserWidgetLine('uncover')); };
  }, [covered]);

  const chatBusy = !!look?.chat && running.some((one) => one.sessionId === look.chat);
  const send = async (words: string): Promise<void> => {
    if (!look || !words.trim()) return;
    if (chatBusy) { setStep('wait-turn'); return; }
    setStep('sending'); setWrong(null);
    const mine = look.id, here = (): boolean => now.current.look?.id === mine;
    const place: SharePlace = look.chat
      ? { kind: 'chat', id: look.chat, title: '', at: '', ...(look.onPage && currentProjectFromSearch(window.location.search) ? { projectId: currentProjectFromSearch(window.location.search)! } : {}) }
      : { kind: 'new' };
    try {
      const before = look.chat && !look.onPage ? (await daemon.client.fetchJson<SessionTranscript>(`/v1/sessions/store/${encodeURIComponent(look.chat)}?ifExists=1`)).messages?.length ?? 0 : 0;
      const done = await sendOut(daemon, place, look.file ? [{ kind: 'picture', title: t('The screen you were looking at'), file: look.file }] : [], words, [],
        () => { if (here()) setSent((was) => (was ? { ...was, failed: true } : was)); });
      if (!here()) return;
      if (look.onPage) { if (!look.chat) daemon.setSessionId(done.id); close(); return; }
      setSent({ id: done.id, before, answer: null, failed: false }); setStep('sent');
    } catch (error) {
      // The words and the picture stay in the card: the person presses again.
      if (here()) { setStep('say'); setWrong({ words: t('It was not sent. Check the connection and press again.'), why: error instanceof Error ? error.message : String(error) }); }
    }
  };
  const sendNow = useRef(send);
  sendNow.current = send;
  useEffect(() => { if (step === 'wait-turn' && !chatBusy) void sendNow.current(now.current.said); }, [step, chatBusy]);

  // The small new chat: its answer is read once, when it is done.
  const answering = !!sent && running.some((one) => one.sessionId === sent.id);
  const asked = sent && !sent.failed && sent.answer === null ? sent : null;
  useEffect(() => {
    if (!asked || answering) return;
    let alive = true;
    void daemon.client.fetchJson<SessionTranscript>(`/v1/sessions/store/${encodeURIComponent(asked.id)}?ifExists=1`)
      .then((saved) => { const answer = answerAfter(saved.messages ?? [], asked.before); if (alive) setSent((was) => (was?.id === asked.id ? { ...was, answer, failed: !answer } : was)); })
      .catch(() => { if (alive) setSent((was) => (was?.id === asked.id ? { ...was, failed: true } : was)); });
    return () => { alive = false; };
  }, [asked, answering, daemon.client]);

  const heard = (state: DictationWatch): void => {
    const was = mic.current?.active ?? false;
    mic.current = state;
    setListening({ active: state.active, busy: state.busy });
    if (wants.current.listen && !state.active) { wants.current.listen = false; state.press(); return; }
    if (state.active && !state.busy && wants.current.stop) { wants.current.stop = false; state.press(); return; }
    if (was && !state.active) {
      wants.current.stop = false;
      const go = wants.current.send;
      wants.current.send = false;
      if (go) void sendNow.current(now.current.said);
    } else if (!state.active && state.failed) { wants.current.stop = false; wants.current.send = false; }
  };
  const pressSend = (): void => {
    if (step !== 'say') return;
    // Still speaking: the sentence is finished first, then it goes.
    if (listening.active) { wants.current.send = true; wants.current.stop = true; if (mic.current && !mic.current.busy) mic.current.press(); return; }
    void send(said);
  };
  const openChat = (): void => {
    if (!sent) return;
    daemon.setSessionId(sent.id);
    close();
    if (!isPwaRoute(pathname, '/chat')) router.push('/chat' as never);
  };

  if (!look) return null;
  const speaking = listening.active && !listening.busy;
  // Its lower edge stays where it is in the lower corners, so a longer answer grows upwards.
  const low = !spot || spot.top > 16;
  return (
    <div role="dialog" aria-label={t('Look at this')} data-el="look.card" data-step={step} onKeyDown={(event) => { if (event.key === 'Escape' && step !== 'live') { event.stopPropagation(); close(); } }}
      style={{ width: CARD.width, maxWidth: 'calc(100vw - 32px)', ...(room ? roomCard(room) : { left: spot?.left ?? 16, ...(low ? { bottom: 16 } : { top: 16 }) }) }}
      className={`fixed z-50 flex max-h-4/5 flex-col gap-3 rounded-lg border border-border bg-card p-4 text-sm text-foreground shadow-lg ${room === 'below' ? 'overflow-y-auto' : ''} ${ready ? '' : 'invisible'}`}>
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">{t('Look at this')}</h2>
        <Button type="button" size="icon-xs" variant="ghost" data-el="look.close" aria-label={t('Close')} title={t('Close')} onClick={close}><X aria-hidden className="size-4" /></Button>
      </div>
      {step === 'live' ? <LiveTalk chat={look.chat} onPage={look.onPage} close={close} fallback={(words) => { setSaid(words); setStep('say'); }} /> : step === 'sent' && sent ? <>
        <p className="line-clamp-2 text-muted-foreground">{said}</p>
        <div role="status" data-el="look.answer" className="min-h-0 overflow-y-auto">
          {sent.failed ? <p className="text-destructive">{t('The answer could not be written. Open the chat to see what you sent.')}</p>
            : sent.answer === null ? <p className="text-muted-foreground">{t('Elanous is looking…')}</p> : <MarkdownBody text={sent.answer} />}
        </div>
        <Button type="button" size="sm" variant="outline" data-el="look.open" onClick={openChat} className="self-end">{t('Open the chat')}</Button>
      </> : <>
        {src ? <div className="relative w-fit max-w-full shrink-0 self-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- a picture in this page's memory, not a file of a server */}
          <img src={src} alt={t('The screen you were looking at')} data-el="look.picture" className="max-h-52 max-w-full rounded-md border border-border object-contain" />
          <Button type="button" size="sm" variant="outline" className="absolute bottom-2 right-2 bg-card shadow-sm" data-el="look.remove" disabled={step !== 'say'} onClick={() => { box.current?.focus(); setLook((was) => (was ? { ...was, file: undefined } : was)); }}>{t('Take it out')}</Button>
        </div> : <p data-el="look.no-picture" className="text-muted-foreground">{t(look.why ? whyWords(look.why) : 'Only words will be sent.')}</p>}
          <textarea ref={box} data-el="look.words" value={said} rows={2} maxLength={2000} disabled={step !== 'say'} aria-label={t('What do you want to know?')}
            placeholder={t(speaking ? 'I am listening…' : listening.active ? 'Writing down what you said…' : 'Say or type what you want to know')}
            onChange={(event) => setSaid(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !composingEnter(event.nativeEvent)) { event.preventDefault(); pressSend(); } }}
            className="w-full shrink-0 resize-none rounded-lg border border-input bg-background p-2 outline-none focus:border-ring placeholder:text-muted-foreground" />
        {wrong ? <div role="alert"><p className="text-destructive">{wrong.words}</p><details className="text-xs text-muted-foreground"><summary className="cursor-pointer">{t('Details')}</summary><p className="break-words">{wrong.why}</p></details></div> : null}
        <div className="flex flex-wrap items-center gap-2">
          <KoreanDictation key={look.id} disabled={step !== 'say'} language={korean ? 'ko-KR' : navigator.language} label={t('Speak')} watch={heard}
            onTranscript={(text) => { const next = now.current.said.trim() ? `${now.current.said.trimEnd()} ${text}` : text; now.current = { ...now.current, said: next }; setSaid(next); }} />
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">{t(step === 'wait-turn' ? 'It is sent when the answer being written is done.' : 'It stays on this computer until you press Send.')} {step === 'say' ? t(look.chat && look.onPage ? 'It goes to the open chat.' : look.chat ? '' : 'It starts a new chat.') : null}</p>
          <Button type="button" data-el="look.send" disabled={step !== 'say' || (!said.trim() && !listening.active)} onClick={pressSend}>{t(step === 'sending' ? 'Sending…' : 'Send')}</Button>
        </div>
        {step === 'say' ? <LiveTalkOffer start={() => { wants.current = { listen: false, stop: false, send: false }; mic.current = null; setListening({ active: false, busy: false }); setStep('live'); }} /> : null}
      </>}
    </div>
  );
}
