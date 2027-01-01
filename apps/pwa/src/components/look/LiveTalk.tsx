'use client';

// LIVE-EYES-TALK (내부 문서 `SKYDIVE-RESPONSE` §0c) — the live talk on the card of «Look at This»: that it sees and hears, what it heard,
// what is about to start, what it costs, and the stop. What it does stands in lib/live-eyes/talk.ts.
import { useCallback, useEffect, useRef, useState } from 'react';
import { LiveMoney } from './LiveMoney';
import { HeardSentence } from './HeardSentence';
import { LastSeen } from './LastSeen';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { ownWindow } from '@/lib/live-eyes/frames';
import { LIVE_PATH, startTalk, type Doors, type LiveAbout, type Talk, type TalkView } from '@/lib/live-eyes/talk';
import { discardDesignNote, subscribeDesignNotes, type DesignNotesView } from '@/lib/live-eyes/design-notes';
import { hasPhoneOrCode } from '@/lib/live-eyes/numbers';
import { answerAfter } from '@/lib/look-at-this';
import { handLiveScreen } from '@/lib/live-eyes/to-skydive';
import { currentProjectFromSearch } from '@/lib/project-chat-list';
import { runningChats } from '@/lib/running-chats';
import { useKorean, useWords } from '@/lib/screen-words';
import type { SessionTranscript } from '@/lib/sessions-store-api';
import type { SharePlace } from '@/lib/share-into';
import { sendLiveJob } from '@/lib/live-eyes/words-kept';
import { withLivePage } from '@/lib/live-eyes/page';
import { endWords } from './live-end-words';
import { spokenLine } from '@/voice/spoken-answers';

const dollars = (usd: number): string => `$${usd.toFixed(2)}`;

/** The button, or the one line that says what is missing. A computer that has no such door shows nothing. */
export function LiveTalkOffer({ start }: { start: () => void }) {
  const t = useWords(), { client } = useDaemon();
  const [about, setAbout] = useState<LiveAbout | null>(null);
  useEffect(() => {
    let alive = true;
    void client.fetchJson<LiveAbout>(LIVE_PATH).then((said) => { if (alive && typeof said?.can === 'boolean') setAbout(said); }, () => undefined);
    return () => { alive = false; };
  }, [client]);
  if (!about) return null;
  if (!about.can) return <p data-el="live.needs-key" className="border-t border-border pt-3 text-xs text-muted-foreground">{t('Talking live needs your own OpenAI key. Until then, speak and one picture goes along.')}</p>;
  const used = about.limit - about.today < about.perMinute; // less than a minute's money: the daemon opens none (src/live-eyes/session.ts)
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <Button type="button" size="sm" variant="outline" data-el="live.start" disabled={used} onClick={start} className="self-start">{t('Talk live')}</Button>
      <p className="text-xs text-muted-foreground">{t(used ? 'The limit of today is reached. It opens again tomorrow.' : 'It sees this window and hears you until you end it. About ${price} a minute, at most ${limit} a day.').replace('${price}', dollars(about.perMinute)).replace('${limit}', dollars(about.limit))} {t('Your voice and pictures of this window go to OpenAI. Passwords, codes and card numbers are covered first.')}</p>
    </div>
  );
}

function HeardCountdown({ startsAt, label }: { startsAt: number; label: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 50); return () => clearInterval(timer); }, [startsAt]); // wait-reason: animate the remaining time while the card is visible
  return <progress data-el="live.job-countdown" aria-label={label} max={2000} value={Math.max(0, Math.min(2000, startsAt - now))} />; // not-policy: the two-second card interval
}

const ASK_MS = 1000, ASK_MOST_MS = 10 * 60_000; // not-policy: how often the end of the work is looked for, and for how long the voice waits for it

/** `begin` is another one only in tests. */
export function LiveTalk({ chat, onPage, close, begin = startTalk }: { chat: string | null; onPage: boolean; close: () => void; begin?: typeof startTalk }) {
  const t = useWords(), korean = useKorean(), daemon = useDaemon();
  const [view, setView] = useState<TalkView | null>(null);
  const [designNotes, setDesignNotes] = useState<DesignNotesView>({ notes: [], needsPlace: false, error: false });
  useEffect(() => subscribeDesignNotes(setDesignNotes), []);
  const [round, setRound] = useState(0);
  const [draft, setDraft] = useState('');
  const [talkMode, setTalkMode] = useState<'open' | 'hold'>('open');
  const talk = useRef<Talk | null>(null);
  const focusDraft = useRef(true);
  const place = useRef(chat);
  const now = useRef({ daemon, korean });
  now.current = { daemon, korean };

  const askAgent = useCallback<Doors['askAgent']>(async (sentence, picture, current, exactJson) => {
    const { daemon: on } = now.current, open = place.current, project = onPage ? currentProjectFromSearch(window.location.search) : null;
    const read = async (id: string): Promise<SessionTranscript['messages']> => (await on.client.fetchJson<SessionTranscript>(`/v1/sessions/store/${encodeURIComponent(id)}?ifExists=1`)).messages ?? [];
    const until = Date.now() + ASK_MOST_MS, busy = (id: string): boolean => runningChats().some((one) => one.sessionId === id);
    const pause = (): Promise<void> => new Promise((done) => { setTimeout(done, ASK_MS); }); // wait-reason: the answer is written by another connection; its end is read from the list of running chats
    while (open && busy(open) && Date.now() < until && current()) await pause();
    if (!current() || (open && busy(open))) throw new Error('interrupted or timed out');
    const before = open ? (await read(open)).length : 0;
    const where: SharePlace = open ? { kind: 'chat', id: open, title: '', at: '', ...(project ? { projectId: project } : {}) } : { kind: 'new' };
    let failed = false;
    const send = (pageText: string | null = null) => {
      if (!current()) throw new Error('interrupted');
      return sendLiveJob(on, where, sentence, picture, () => { failed = true; }, pageText);
    };
    const sent = exactJson ? await send() : await withLivePage(sentence, send);
    if (!sent) return 'I cannot read the page price.';
    place.current = sent.id;
    if (!open && onPage) on.setSessionId(sent.id);
    while (busy(sent.id) && Date.now() < until && current()) await pause();
    if (failed || !current() || busy(sent.id)) throw new Error('no answer');
    const raw = answerAfter(await read(sent.id), before);
    return exactJson || hasPhoneOrCode(raw) ? raw : spokenLine(raw);
  }, [onPage, t]);

  useEffect(() => {
    let alive = true;
    const { daemon: on } = now.current;
    void on.client.fetchJson<LiveAbout>(LIVE_PATH).then((about) => {
      if (!alive) return;
      talk.current = begin({ client: on.client, korean: now.current.korean, about, source: ownWindow, changed: (next) => { if (alive) setView(next); },
        names: async () => {
          const project = onPage ? currentProjectFromSearch(window.location.search) : null;
          if (!project) return [];
          const result = await on.client.fetchJson<{ projects?: Array<{ id: string; name: string }> }>('/v1/projects');
          const name = result.projects?.find((item) => item.id === project)?.name;
          return name ? [name] : [];
        },
        doors: { askAgent, toHand(sentence) {
          return !!place.current && onPage && handLiveScreen(sentence);
        } } });
    }, () => { if (alive) setView({ transcript: [], phase: 'ended', why: 'service-down', heard: '', said: '', job: null, result: null, results: [], money: null, blind: null, hand: null, handFacts: { latestStep: null, needsPerson: null } }); });
    document.documentElement.dataset.elanousLooking = 'listening'; // other voices of the page keep silent
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { talk.current?.stop(); return; }
      if ((event.target as HTMLElement | null)?.dataset?.el === 'live.hold' && (event.key === ' ' || event.key === 'Enter')) return;
      const current = talk.current?.view().job;
      if (current?.state === 'heard' && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const target = event.target;
        const writingElsewhere = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
        focusDraft.current = !writingElsewhere;
        if (!writingElsewhere) event.preventDefault();
        setDraft(current.sentence + (writingElsewhere ? '' : event.key)); talk.current?.editJob();
      }
    };
    const composing = (): void => {
      const current = talk.current?.view().job;
      if (current?.state === 'heard') { focusDraft.current = false; setDraft(current.sentence); talk.current?.editJob(); }
    };
    const left = (): void => talk.current?.end();
    const release = (): void => talk.current?.holdToTalk(false);
    const visibility = (): void => { if (document.hidden) release(); };
    window.addEventListener('keydown', escape, true); window.addEventListener('compositionstart', composing, true); window.addEventListener('pagehide', left); window.addEventListener('blur', release); document.addEventListener('visibilitychange', visibility);
    return () => { alive = false; talk.current?.end(); talk.current = null; delete document.documentElement.dataset.elanousLooking; window.removeEventListener('keydown', escape, true); window.removeEventListener('compositionstart', composing, true); window.removeEventListener('pagehide', left); window.removeEventListener('blur', release); document.removeEventListener('visibilitychange', visibility); };
  }, [askAgent, begin, onPage, round]);

  const job = view?.job ?? null, on = view?.phase === 'on';
  const wasEditing = useRef(false);
  useEffect(() => { if (job?.state === 'editing' && !wasEditing.current) setDraft((current) => current.startsWith(job.sentence) ? current : job.sentence); wasEditing.current = job?.state === 'editing'; }, [job]);
  return (
    <div className="flex min-h-0 flex-col gap-3" data-el="live.talk" data-phase={view?.phase ?? 'opening'}>
      <div role="status" className="flex items-center gap-2 font-medium" data-el="live.state">
        {on ? <span aria-hidden className="size-2 shrink-0 rounded-full bg-destructive" /> : null}
        <span>{t(view?.phase === 'ended' ? endWords(view.why ?? '') : !on ? 'Connecting…' : view?.blind ? 'Elanous hears, but sees nothing' : 'Elanous sees and hears')}</span>
      </div>
      {(designNotes.notes.length > 0 || designNotes.needsPlace || designNotes.error) && <section data-el="live.design-notes" className="flex flex-col gap-2">
        <p>{t('Design notes')}: <span data-el="live.design-notes-count">{designNotes.notes.length}</span></p>
        {designNotes.needsPlace && <p role="status">{t('Select or point to a place for this note, then say it again.')}</p>}
        {designNotes.error && <p role="alert">{t('The note could not be saved. Please try again.')}</p>}
        <ul>{designNotes.notes.map((note) => <li key={note.id} className="flex items-center gap-2"><span className="min-w-0 flex-1 break-words">{note.text}</span><button type="button" onClick={() => discardDesignNote(note.id)}>{t('Discard note')}</button></li>)}</ul>
      </section>}
      {on ? <LastSeen frame={view?.lastFrame} /> : null}
      {view?.money ? <LiveMoney money={view.money} /> : null}
      {view?.phase === 'on' && view.money?.limitWarning ? <p role="status">{t('Less than one minute until today’s limit')}</p> : null}
      {job ? <div data-el="live.job" data-state={job.state} className="flex flex-col gap-2 rounded-md bg-muted p-3" onPointerDown={(event) => { if (job.state === 'heard' && !(event.target as HTMLElement).closest('button')) { focusDraft.current = true; setDraft(job.sentence); talk.current?.editJob(); } }}>
        <p className="text-xs text-muted-foreground">{t('I heard')}</p>
        {job.state === 'editing' ? <textarea data-el="live.job-words" aria-label={t('I heard')} autoFocus={focusDraft.current} rows={2} value={draft} onChange={(event) => setDraft(event.target.value)} className="w-full resize-none rounded-lg border border-input bg-background p-2 outline-none focus:border-ring" />
          : <p className="break-words text-base font-semibold">{job.sentence}</p>}
        <p className="text-xs text-muted-foreground">{t(job.state === 'working' ? 'Elanous is working on it…' : job.state === 'at-hand' ? 'Look at the start card in the chat. Nothing moves before you press yes there.' : job.state === 'heard' ? 'It starts in two seconds.' : 'It starts only when you press.')}</p>
        {job.state === 'heard' ? <HeardSentence sentence={job.sentence} startsAt={job.startsAt} onShown={(sentence) => talk.current?.jobShown?.(sentence)} /> : null}
        {job.state === 'working' || job.state === 'at-hand' ? null : <div className="flex flex-wrap gap-2">
          {job.state === 'heard' || job.state === 'needs-press' ? <Button type="button" size="sm" variant="outline" data-el="live.job-change" onClick={() => { focusDraft.current = true; setDraft(job.sentence); talk.current?.editJob(); }}>{t('Change it')}</Button> : null}
          {job.state === 'editing' || job.state === 'needs-press' ? <Button type="button" size="sm" data-el="live.job-start" onClick={() => talk.current?.startJob(job.state === 'editing' ? draft : undefined)}>{t('Start it')}</Button> : null}
          <Button type="button" size="sm" variant="outline" data-el="live.job-drop" onClick={() => talk.current?.dropJob()}>{t('Do not do it')}</Button>
        </div>}
      </div> : null}
      {view?.facts?.length ? <div data-el="live.facts" className="flex flex-col gap-2"><p className="text-xs text-muted-foreground">{t('Earlier work in this talk')}</p><ul>{view.facts.map((fact, index) => <li key={index} className="break-words"><span>{fact.task}</span>{fact.answer ? <p>{fact.answer}</p> : null}</li>)}</ul></div> : null}
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto" data-el="live.words">
        {view?.heard && !job ? <p className="line-clamp-2 text-muted-foreground"><span className="text-xs">{t('You')}</span> {view.heard}</p> : null}
        {view?.said ? <p className="break-words">{view.said}</p> : null}
        {view?.results.map((result, index) => index === view.results.length - 1 && view.result && result.answer === view.result
          ? <div key={result.id} className="break-words rounded-md bg-muted p-3"><p>{result.sentence}</p><p data-el="live.result">{result.answer}</p><Button type="button" size="sm" variant="outline" data-el="live.confirm-result" onClick={() => talk.current?.confirmResult?.()}>{t('Keep this answer')}</Button></div>
          : <div key={result.id} data-el="live.result" className="break-words rounded-md bg-muted p-3"><p>{result.sentence}</p>{result.answer ? <p>{result.answer}</p> : null}</div>)}
        {view?.result && !view.results.length ? <div className="rounded-md bg-muted p-3"><p data-el="live.result" className="break-words">{view.result}</p><Button type="button" size="sm" variant="outline" data-el="live.confirm-result" onClick={() => talk.current?.confirmResult?.()}>{t('Keep this answer')}</Button></div> : null}
      </div>
      {view?.hand ? <p role="alert" data-el="live.hand" className={view.hand === 'unsure' ? 'text-destructive' : 'text-muted-foreground'}>{t(view.hand === 'unsure' ? 'It is not confirmed that the hand on the screen stopped. Press Stop in the Elanous tray menu.' : 'The hand on the screen was stopped.')}</p> : null}
      {on ? <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('Microphone mode')}>
        <Button type="button" size="sm" variant="outline" data-el="live.open-mic" aria-pressed={talkMode === 'open'} onClick={() => { talk.current?.setTalkMode('open'); setTalkMode('open'); }}>{t('Open microphone')}</Button>
        <Button type="button" size="sm" variant="outline" data-el="live.hold-mode" aria-pressed={talkMode === 'hold'} onClick={() => { talk.current?.setTalkMode('hold'); setTalkMode('hold'); }}>{t('Hold to talk')}</Button>
        {talkMode === 'hold' ? <Button type="button" size="sm" variant="outline" data-el="live.hold" onKeyDown={(event) => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); if (!event.repeat) talk.current?.holdToTalk(true); } }} onKeyUp={(event) => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); talk.current?.holdToTalk(false); } }} onBlur={() => talk.current?.holdToTalk(false)} onPointerDown={(event) => { if (event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); talk.current?.holdToTalk(true); }} onPointerUp={() => talk.current?.holdToTalk(false)} onPointerCancel={() => talk.current?.holdToTalk(false)} onLostPointerCapture={() => talk.current?.holdToTalk(false)}>{t('Hold this button to speak')}</Button> : null}
      </div> : null}
      <div className="flex flex-wrap items-center gap-2">
        {view?.phase === 'ended' ? <>
          <Button type="button" size="sm" variant="outline" data-el="live.again" onClick={() => { setView(null); setTalkMode('open'); setRound((n) => n + 1); }}>{t('Talk again')}</Button>
          <Button type="button" size="sm" variant="outline" onClick={close}>{t('Close')}</Button>
        </> : <>
          <Button type="button" size="sm" variant={job?.state === 'needs-press' || job?.state === 'editing' ? 'outline' : 'default'} data-el="live.stop" disabled={!on} onClick={() => talk.current?.stop()}>{t('Stop talking')}</Button>
          <Button type="button" size="sm" variant="outline" data-el="live.end" onClick={() => { talk.current?.end(); if (!view) close(); }}>{t('End the talk')}</Button>
          <Button type="button" size="sm" variant="ghost" data-el="live.hide" disabled={!on} onClick={() => talk.current?.pauseSeeing(view?.blind !== 'paused')}>{t(view?.blind === 'paused' ? 'Show the window' : 'Hide the window')}</Button>
        </>}
      </div>
    </div>
  );
}
