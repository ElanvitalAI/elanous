'use client';

// ELAN-STAGE stair 1 — the one line over the message box while several work for this chat: how many work, wait, ask, with «Show» and «Stop».
// The chat stays the chat: the stage opens on a press only. Everything here is read from the record of the run (`organ-event@1`),
// for a team of the chat, an organ and later a team of terminals alike. Opened: one row for each member, in the order they came.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { ChevronDown, LayoutGrid, Square, Users, X } from 'lucide-react';
import { toast } from 'sonner';
import type { DaemonClient } from '@/lib/daemon-client';
import { debugLog } from '@/lib/debug';
import { stageOrganToFollow, teamApi, type ChatTeams } from '@/lib/elan-stage-client';
import { useWords } from '@/lib/screen-words';
import { teamSays } from '@/lib/words/terminal-team';
import { DESKTOP_SIDE_EVENT } from '@/lib/desktop-sides';
import { teamLineStands } from '@/lib/team-line-shown';
import { CANNOT_SIGN_IN, lineNow, TEAM_RUN_PREFIX, teamButton, teamView, type SeenState, type TeamMemberView } from '../../../../../src/kit/team-run/view';

const COUNTED: readonly (readonly [string, readonly SeenState[]])[] = [
  ['{count} asking', ['asks']], ['{count} not known', ['unknown']], ['{count} not finished', ['failed']], ['{count} stopped', ['stopped']],
  ['{count} at work', ['working']], ['{count} waiting', ['waits', 'idle']], ['{count} finished', ['done']],
];
const wordOf = (state: SeenState): string => COUNTED.find(([, states]) => states.includes(state))![0];
const AGAIN_MS = 2_000; // not-policy: the service did not answer; the last seen line stays until it does

interface Seen { readonly organ: string; readonly open: boolean; readonly events: readonly Record<string, unknown>[]; readonly line: ChatTeams['line'] }

/** Follows the runs of this chat while an answer is written or a team works; otherwise it asks nothing. */
function useTeam(client: Pick<DaemonClient, 'fetchJson'>, sessionId: string, busy: boolean, stopSentences: RefObject<readonly string[]>): Seen | null {
  const [seen, setSeen] = useState<Seen | null>(null);
  const kept = useRef<{ organ: string; lastAt: string | null; after: number; events: Record<string, unknown>[] } | null>(null);
  // Once for each chat that is opened: a team may have been cut off while no page was there.
  const [looked, setLooked] = useState<string | null>(null);
  const glance = !busy && seen?.open !== true, follow = !glance || looked !== sessionId;
  useEffect(() => {
    if (!follow) return;
    const gone = new AbortController(), { signal } = gone;
    void (async () => {
      for (let version: number | null = null; !signal.aborted;) {
        try {
          const answer: ChatTeams = await teamApi.of(client, sessionId, version, signal);
          const first = version === null;
          version = answer.version;
          // Only what goes on is picked up; a run that ended before this page looked is the past. One that is shown stays until a newer one begins.
          const own = answer.organs.filter((row) => answer.open.includes(row.organ)).map((row) => ({ ...row, project: sessionId }));
          const next = stageOrganToFollow(own, sessionId, kept.current);
          if (next && next.organ !== kept.current?.organ) kept.current = { organ: next.organ, lastAt: next.lastAt, after: 0, events: [] };
          const mine = kept.current;
          if (!mine) { setLooked(sessionId); if (glance) return; if (first && answer.organs.length) debugLog('chat.team', { past: answer.organs.length }); continue; }
          for (;;) {
            const page = await teamApi.lines(client, mine.organ, mine.after, signal);
            const last = page.events.at(-1)?.seq;
            if (typeof last !== 'number') break;
            mine.events = [...mine.events, ...page.events];
            mine.after = last;
          }
          mine.lastAt = answer.organs.find((row) => row.organ === mine.organ)?.lastAt ?? mine.lastAt;
          const open = answer.open.includes(mine.organ);
          stopSentences.current = open ? answer.stopSentences : [];
          setSeen((had) => (had && had.organ === mine.organ && had.open === open && had.events === mine.events ? had : { organ: mine.organ, open, events: mine.events, line: answer.line }));
          setLooked(sessionId); // only now: ending the look before its lines are here would show nothing
        } catch (error) {
          if (signal.aborted) return;
          debugLog('chat.team', { error: error instanceof Error ? error.message : String(error) });
          await new Promise<void>((done) => { const timer = setTimeout(done, AGAIN_MS); signal.addEventListener('abort', () => { clearTimeout(timer); done(); }, { once: true }); }); // wait-reason: the service did not answer; a short rest before it is asked again
        }
      }
    })();
    return () => gone.abort();
  }, [client, sessionId, follow, glance, stopSentences]);
  useEffect(() => () => { stopSentences.current = []; }, [stopSentences]);
  return seen;
}

const IN_SIGHT = 'elanous.team.in-sight';
interface EndedTerminal { readonly name: string; readonly terminalId: string }

export function TeamLine({ client, sessionId, busy, shown, onShow, onStopAnswer, onStoppable, stopSentences }: {
  client: Pick<DaemonClient, 'fetchJson'>; sessionId: string; busy: boolean;
  /** The run whose stage is open; a press changes it. Without `onShow` there is no stage here (a phone). */
  shown?: string | null; onShow?: (organ: string | null) => void;
  /** Ends the answer that is still written after the team is over; the line then carries that «Stop». */
  onStopAnswer?: () => void;
  /** Said while this line carries a «Stop»: the chat then shows no second one. */
  onStoppable?: (yes: boolean) => void;
  /** Filled while a team works: a typed sentence of these stops it. */
  stopSentences: RefObject<readonly string[]>;
}) {
  const t = useWords();
  const seen = useTeam(client, sessionId, busy, stopSentences);
  const [unfolded, setUnfolded] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [closed, setClosed] = useState<string | null>(null);
  /** The run whose answer was written to its end. */
  const [answered, setAnswered] = useState<string | null>(null);
  /** The terminals that may go when the line is put away. */
  const [offer, setOffer] = useState<{ readonly organ: string; readonly ended: readonly EndedTerminal[] } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!seen?.open) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000); // wait-reason: the line shows by the clock («8 seconds of work», «no news»); it runs only while a team works
    return () => clearInterval(timer);
  }, [seen?.open]);
  const view = seen ? teamView(seen.events) : null;
  const state = seen ? lineNow(view, seen.open, now, seen.line) : 'none';
  const there = !!seen && state !== 'none' && closed !== seen.organ;
  const does = there && view ? teamButton(view, seen.open, !!onStopAnswer) : 'away', going = does === 'stop', stoppable = does !== 'away';
  // An answer that begins later is not the one of this team.
  useEffect(() => { if (seen && !seen.open && !busy) setAnswered(seen.organ); }, [seen, busy]);
  useEffect(() => {
    if (!stoppable) return;
    onStoppable?.(true);
    return () => onStoppable?.(false);
  }, [stoppable, onStoppable]);
  useEffect(() => (there ? teamLineStands() : undefined), [there]);
  // A new start of the app shows the terminals with the chat folded away. While a team works, its line and its stop must be in sight: once in
  // each window, so that a chat the person folds stays folded.
  const atWork = there && seen.open ? seen.organ : null;
  useEffect(() => {
    if (!atWork || !globalThis.document?.querySelector?.('[data-desktop-space="terminal"]')) return;
    try { if (window.sessionStorage.getItem(IN_SIGHT) === atWork) return; window.sessionStorage.setItem(IN_SIGHT, atWork); } catch { return; }
    window.dispatchEvent(new CustomEvent(DESKTOP_SIDE_EVENT, { detail: { side: 'right', shown: true } }));
  }, [atWork]);
  if (!seen || !view || !there) return null;

  const told = (text: string) => teamSays(text, t);
  const rows = view.members, asking = rows.find((one) => one.state === 'asks') ?? rows.find((one) => one.state === 'unknown');
  // Nobody else can help a program that cannot sign in; it is said until the team is put away.
  const outside = asking ? undefined : rows.find((one) => one.state === 'failed' && one.why === CANNOT_SIGN_IN);
  // A team in terminals: the person can enter each of them, and they stay open when the work is over.
  const inTerminals = rows.some((one) => one.terminal);
  const counts = COUNTED.flatMap(([word, states]) => { const count = rows.filter((one) => states.includes(one.state)).length; return count ? [t(word, { count })] : []; });
  const left = rows.filter((one) => one.state === 'working' || one.state === 'waits');
  const done = rows.filter((one) => one.state === 'done').length;
  const kept = view.kept?.length ? t('left as it is, because you are using it: {names}', { names: view.kept.join(', ') }) : '';
  const ended = going ? [...counts, ...(state === 'quiet' ? [t('no news for a while')] : [])].join(' · ')
    : left.length && state === 'stopped' ? [t('Stopped, but {names} still work', { names: left.map((one) => one.name).join(', ') }), ...(kept ? [kept] : [])].join(' · ')
    : state === 'stopped' && kept ? `${t('Stopped')} · ${kept}`
    : state === 'stopped' ? done ? t('Stopped. {count} finished before', { count: done }) : t('Stopped')
    : view.cutOff ? [t('cut off when Elanous was started again'), ...counts].join(' · ')
    : state === 'cut' ? t('The connection to the team is gone')
    // Not everybody finished: how each stands says more than one number.
    : inTerminals && done < rows.length ? counts.join(' · ')
    : t('{done} of {all} finished', { done, all: rows.length });
  // The run is over and the chat still writes: the counts, and what goes on.
  const said = does === 'stop-answer' ? [state === 'finished' ? counts.join(' · ') : ended, t(answered === seen.organ ? 'an answer is being written' : 'putting the answer together')].join(' · ') : ended;
  const stop = () => {
    setStopping(true);
    void teamApi.stop(client as DaemonClient, seen.organ).then(({ left: still }) => { if (still.length) toast.error(t('Stopped, but {names} still work', { names: still.join(', ') })); },
      () => toast.error(t('It could not be done. Try again.'))).finally(() => setStopping(false));
  };
  const terminals = (what: Readonly<Record<string, string | readonly string[]>>) => client.fetchJson<{ ok: boolean; ended?: readonly EndedTerminal[] }>('/v1/terminal-teams', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: sessionId, team: seen.organ.slice(TEAM_RUN_PREFIX.length), ...what }) });
  const enter = (one: TeamMemberView) => { void terminals({ do: 'show', member: one.name }).then(({ ok }) => { if (!ok) toast.info(t('its terminal is not in this window')); }, () => toast.info(t('its terminal is not in this window'))); };
  const putAway = () => { setOffer(null); setClosed(seen.organ); };
  const away = () => {
    if (!inTerminals && !view.cutOff) return putAway();
    setStopping(true);
    // What was cut off is put away in the service too: a program of it that still lives ends with that.
    if (view.cutOff) return void teamApi.stop(client as DaemonClient, seen.organ).then(({ left: still }) => { if (still.length) toast.error(t('Not every terminal of the team has ended. Look at them.')); else putAway(); },
      () => toast.error(t('It could not be done. Try again.'))).finally(() => setStopping(false));
    // A team of an earlier service is not known there any more: then there is nothing to close.
    void terminals({ do: 'ended' }).then(({ ended: may }) => { if (may?.length) setOffer({ organ: seen.organ, ended: may }); else putAway(); }, putAway).finally(() => setStopping(false));
  };
  const offered = offer?.organ === seen.organ ? offer.ended : [], names = offered.map((one) => one.name).join(', ');
  const closeEnded = () => {
    setStopping(true);
    void terminals({ do: 'close-ended', terminals: offered.map((one) => one.terminalId) }).then(({ ok }) => { if (ok) putAway(); else toast.error(t('Not every terminal of the team has ended. Look at them.')); },
      () => toast.error(t('It could not be done. Try again.'))).finally(() => setStopping(false));
  };
  const button = 'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium hover:bg-muted disabled:opacity-50';
  return <section data-el="chat.team" data-team={seen.organ} data-state={asking && going ? 'asks' : state} aria-label={t('Team')}
    className={`shrink-0 border-t px-3 py-1 text-xs ${asking && going ? 'border-red-500/50 bg-red-500/10' : 'border-border bg-background'}`}>
    <div className="flex items-center gap-2">
      <button type="button" onClick={() => setUnfolded(!unfolded)} aria-expanded={unfolded} data-el="chat.team.unfold" className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-1.5 hover:bg-muted">
        <Users className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span className="truncate"><span className="font-medium">{t('Team')}</span><span role="status" className="text-muted-foreground"> · {said}</span></span>
        <ChevronDown className={`size-4 shrink-0 text-muted-foreground ${unfolded ? 'rotate-180' : ''}`} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <span className="ml-auto" />
      {/* The open stage has its own way back. */}
      {going && onShow && shown !== seen.organ && <button type="button" onClick={() => onShow(seen.organ)} data-el="chat.team.show" className={`${button} max-md:hidden`}>
        <LayoutGrid className="size-4" strokeWidth={1.75} aria-hidden="true" />{t('Show')}
      </button>}
      {stoppable ? <button type="button" onClick={going ? stop : onStopAnswer} disabled={stopping} data-el="chat.team.stop" className={button}>
        <Square className="size-4" strokeWidth={1.75} aria-hidden="true" />{t(stopping ? 'Stopping' : going ? 'Stop' : 'Stop the answer')}
      </button> : <button type="button" onClick={away} disabled={stopping} data-el="chat.team.away" className={button}>
        <X className="size-4" strokeWidth={1.75} aria-hidden="true" />{t(view.cutOff && rows.some((one) => one.state === 'unknown') ? 'End the team' : 'Put this away')}
      </button>}
    </div>
    {offered.length > 0 && <div data-el="chat.team.offer" className="flex items-center gap-2 px-1.5 pb-1">
      <p className="min-w-0 truncate" title={names}>{t('Close its finished terminals too? {names}', { names })}</p>
      <button type="button" onClick={closeEnded} disabled={stopping} data-el="chat.team.offer-close" className={`${button} ml-auto`}>{t('Close them')}</button>
      <button type="button" onClick={putAway} disabled={stopping} data-el="chat.team.offer-leave" className={button}>{t('Leave them open')}</button>
    </div>}
    {/* A row of its own: beside the buttons a long question would push the chat aside. */}
    {asking && going && <div className="flex items-center gap-2 px-1.5 pb-1">
      <p data-el="chat.team.asks" title={asking.words && told(asking.words)} className="min-w-0 truncate font-medium">{asking.state === 'unknown' ? t('{name}: look at its terminal', { name: asking.name }) : t('{name} is asking you', { name: asking.name })}{asking.words && asking.state === 'asks' && `: ${told(asking.words)}`}</p>
      {asking.terminal && <button type="button" onClick={() => enter(asking)} data-el="chat.team.enter" className={`${button} ml-auto`}>{t('Open')}</button>}
    </div>}
    {outside && <div className="flex items-center gap-2 px-1.5 pb-1">
      <p data-el="chat.team.sign-in" className="min-w-0 truncate font-medium">{t('{name} cannot sign in. Open its terminal and sign in there, then ask again.', { name: outside.name })}</p>
      {outside.terminal && !view.cutOff && <button type="button" onClick={() => enter(outside)} data-el="chat.team.enter" className={`${button} ml-auto`}>{t('Open')}</button>}
    </div>}
    {unfolded && <ul className="max-h-48 overflow-y-auto pb-1">
      {/* How it stands comes first: a long part must not push it out of sight. */}
      {rows.map((one) => <li key={one.id} data-el="chat.team.member" data-state={one.state} className="flex items-center gap-2 px-1.5 py-1">
        <div className="min-w-0 grow">
        <p className="truncate"><span className="font-medium">{one.name}</span> · {t(wordOf(one.state), { count: '' }).trim()}{one.why && `: ${t(one.why)}`}{one.does && one.does !== one.name && ` · ${told(one.does)}`}</p>
        {one.words && <p className="truncate text-muted-foreground" title={told(one.words)}>{told(one.words)}</p>}
        </div>
        {one.terminal && !view.cutOff && <button type="button" onClick={() => enter(one)} aria-label={t('Open the terminal of {name}', { name: one.name })} className={button}>{t('Open')}</button>}
      </li>)}
      {inTerminals && !view.cutOff && <li className="px-1.5 text-muted-foreground">{t('May read the letters of this team without asking')}</li>}
    </ul>}
  </section>;
}
