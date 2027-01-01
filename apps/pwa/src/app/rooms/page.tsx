'use client';

// ROOMS-PWA-VIEW · ROOMS-SLACK-LIKE (내부 문서 `ELANOUS-ROOMS` §4-5 · 12-03 23:19 / 23:59 «much more Slack-like ·
// emoji feedback») — a Slack-style room view on the daemon's Rooms ledger:
//   left   — channels per space (# name · unread badge · bold when unread) · people and agents with presence dots
//   middle — header (# name · topic · pins · member/agent chips · Invite agent) · timeline grouped by author within five
//            minutes · day separators · «New» divider · hover toolbar (react · reply in thread · edit/delete/pin) ·
//            reaction chips (count · who) · decision cards · «X is working…» · composer (@mention incl. @here/@channel)
//   right  — thread panel
//   ⌘K quick switcher · ↑ in an empty composer edits my last line · Esc marks the room read.
// A reaction on an agent's own answer is feedback to that agent (server policy: 👍 ✅ accept · 👀 look again · ❌ redo).
// ROOMS-ONE-PERSON-AND-BOTS (§8) — in a person's own room their bots come from the one bot list, one press each; answers stand in the
// talk, bots called together answer in turn on one card, and a line without an @ goes to the bot named beside the send button.
// New lines and changes (reactions · edits) arrive by long-poll (`waitMs` ⊕ `rev`) — no polling loop. English UI.

import { fingerNeeded } from '@/lib/finger-needed';
import { PageList } from '@/components/shell/PageList';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { ArrowUp, Bell, BellOff, ChevronLeft, Clock, Globe, Plus, Target, UserPlus, X } from 'lucide-react';
import { AnswerWords } from '@/components/chat/ChatMessage';
import { Face, InviteBots, LiveLine, RoomAnswer, RoomSchedule, ServerWords, ToolAsk, WorkCard } from '@/components/rooms/RoomTalk';
import { BrowserBeside } from '@/components/rooms/BrowserBeside';
import { useInScreenCell } from '@/components/cells/ScreenCell';
import { Button } from '@/components/ui/button';
import { besidePage } from '@/lib/beside-page';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { useKeysHere, useWords, useKorean } from '@/lib/screen-words';
import { useLookingAt } from '@/lib/notices';
import { SharedCards } from '@/components/share/SharedCards';
import { designStudioAt } from '@/lib/design/design-boards-client';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { enableRoomPush, disableRoomPush } from '@/lib/rooms-push';
import { inMainTalk, isToolAsk, serverLine } from '../../../../../src/rooms/room-talk';
import { DrawingChanged } from '@/components/design/DrawingChanged';
import { writeFlag } from '@/components/shell/nav-visibility-prefs';
import {
  applyMention, botsNamed, cardsToRefresh, dmPeer, hasEnterpriseSpace, keepNamed, mentionCandidates, mentionQuery, roomsApi, roomsErrorText, senderLabel,
  ROOMS_ENTERPRISE_KEY, type MentionCandidate, type RoomCardAnswerView, type RoomAgentView, type RoomInviteCatalog, type RoomLiveTurnView, type RoomMessageView, type RoomsHome, type RoomSummaryView,
} from '@/lib/rooms-client';
import {
  dayKey, dayLabel, firstUnreadSeq, groupRoomMessages, lastOwnMessage, mergeChanged, nextBot, quickSwitch, reactionChips, roomWorks, sharedLines, talkLines, withoutAskAnswers, withoutCardWork, threadReplyCounts, trackVisibleRoomReads,
  type RoomWork,
} from '@/lib/rooms-view';

// Only a room with an open design needs the drawing board.
const StudioOf = lazy(async () => ({ default: (await import('@/components/design/StudioOf')).StudioOf }));

/** Long-poll window per request — the daemon caps it (graphs/policies/rooms.yaml ledger.waitMaxMs). */
const WAIT_MS = 25_000; // 출처: graphs/policies/rooms.yaml ledger.waitMaxMs
/** After a broken connection the room listens again after this long. */
const LISTEN_AGAIN_MS = 3_000; // 출처: apps/pwa/src/app/rooms/page.tsx (12-28 · one try in three seconds while Elanous restarts)
/** Shown when the daemon's catalog has no reaction set yet (older daemon). */
const FALLBACK_QUICK = ['👍', '✅', '👀', '🎉', '❤️']; // 출처: graphs/policies/rooms.yaml reactions.quick

function timeLabel(at: number, locale?: string): string {
  return new Date(at).toLocaleTimeString(locale ? [locale] : [], { hour: '2-digit', minute: '2-digit' });
}

function PresenceDot({ state }: { state: 'online' | 'working' | 'idle' }) {
  const t = useWords();
  const tone = state === 'working' ? 'bg-amber-500 animate-pulse' : state === 'online' ? 'bg-emerald-500' : 'bg-muted-foreground/40';
  return <span aria-label={t(state)} className={`inline-block h-2 w-2 shrink-0 rounded-full ${tone}`} />;
}

/** What is asked again: the line itself, or the work of an Automation without its opening. */
const workOf = (body: string): string => { const line = serverLine(body); return line?.kind === 'automation' ? line.text.split('\n\n').slice(1).join('\n\n') || line.text : body; };

function DecisionCard({ message, answer, onAnswer, me }: { me?: string; message: RoomMessageView; answer?: RoomCardAnswerView; onAnswer?: (card: RoomMessageView, choice: string) => void }) {
  const t = useWords();
  const options = message.card?.options ?? [];
  const chosen = answer ? options.find((o) => o.key === answer.choice)?.label ?? answer.choice : null;
  return (
    <div className="mt-1 max-w-md rounded-md border border-border bg-card p-2" data-testid="room-card">
      <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t('Decision')}{message.card?.decisionRef ? ` · ${message.card.decisionRef}` : ''}</div>
      {chosen ? (
        <p className="text-sm text-foreground">✓ {chosen} <span className="text-xs text-muted-foreground">— {me && answer?.by === me ? t('You') : answer?.byName ?? answer?.by.replace(/^human:/, '')}</span></p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {options.map((o, i) => (
            <button key={o.key} type="button" onClick={() => onAnswer?.(message, o.key)}
              className={`rounded-md px-3 py-1 text-xs font-medium ${i === 0 ? 'bg-primary text-primary-foreground' : 'border border-border bg-background text-foreground hover:bg-muted'}`}>
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface TimelineProps {
  messages: readonly RoomMessageView[];
  catalog: RoomInviteCatalog | null;
  me?: string;
  nameOf: (address: string) => string;
  newFrom?: number;
  pins?: readonly string[];
  cards?: Readonly<Record<string, RoomCardAnswerView>>;
  replyCounts?: ReadonlyMap<string, number>;
  editing?: string | null;
  onThread?: (m: RoomMessageView) => void;
  onAnswer?: (card: RoomMessageView, choice: string) => void;
  /** The questions that wait for the owner now, by their card: what would be done. */
  asks?: ReadonlyMap<string, NonNullable<RoomLiveTurnView['asks']>>;
  onReact: (m: RoomMessageView, emoji: string) => void;
  onEdit: (m: RoomMessageView | null) => void;
  onSaveEdit: (m: RoomMessageView, body: string) => void;
  onDelete: (m: RoomMessageView) => void;
  onPin: (m: RoomMessageView, pinned: boolean) => void;
  /** Says a line to one bot (a pressed choice, «Ask again»). */
  onSay: (agent: string, line: string) => void;
  onAutomations?: () => void;
  /** Opens a shared design beside the talk. */
  onBeside?: (href: string) => void;
  onAgain: (agent: string, line: RoomMessageView) => void;
  onStop: (trigger: string) => void;
  /** Lines that called several bots, by their id. */
  works?: ReadonlyMap<string, RoomWork>;
  meName?: string;
  /** The person's line an answer or a failure belongs to. */
  asked?: (id: string) => RoomMessageView | undefined;
}

function EditBox({ message, onSave, onCancel }: { message: RoomMessageView; onSave: (body: string) => void; onCancel: () => void }) {
  const t = useWords();
  const [text, setText] = useState(message.body);
  return (
    <div className="mt-1 rounded-md border border-primary/40 bg-background">
      <textarea autoFocus aria-label={t('Edit message')} value={text} rows={2} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (text.trim()) onSave(text); }
        }}
        className="block w-full resize-none bg-transparent px-2 py-1 text-sm outline-none" />
      <div className="flex justify-end gap-2 border-t border-border px-2 py-1 text-xs">
        <button type="button" onClick={onCancel} className="rounded px-2 py-0.5 hover:bg-muted">{t('Cancel')}</button>
        <button type="button" onClick={() => text.trim() && onSave(text)} className="rounded bg-primary px-2 py-0.5 text-primary-foreground">{t('Save')}</button>
      </div>
    </div>
  );
}

function Timeline(props: TimelineProps) {
  const t = useWords();
  const korean = useKorean();
  const { messages, catalog, me, nameOf, newFrom } = props;
  const [picker, setPicker] = useState<string | null>(null);
  const [more, setMore] = useState<string | null>(null);
  const quick = catalog?.reactions?.quick ?? FALLBACK_QUICK;
  const all = catalog?.reactions?.picker ?? quick;
  // Segments: a new day or the «New» divider closes the running author group.
  const segments: { key: string; day?: string; isNew?: boolean; messages: RoomMessageView[] }[] = [];
  let lastDay = '';
  let newShown = false;
  for (const m of messages) {
    const day = dayKey(m.at);
    const isNew = newFrom !== undefined && !newShown && m.seq >= newFrom;
    if (day !== lastDay || isNew || !segments.length) {
      segments.push({ key: m.id, ...(day !== lastDay ? { day: (korean && !['Today', 'Yesterday'].includes(dayLabel(m.at, Date.now())) ? new Date(m.at).toLocaleDateString('ko-KR', { weekday: 'long', month: 'long', day: 'numeric' }) : t(dayLabel(m.at, Date.now()))) } : {}), ...(isNew ? { isNew: true } : {}), messages: [] });
      lastDay = day;
      if (isNew) newShown = true;
    }
    segments.at(-1)!.messages.push(m);
  }
  return (
    <ol className="pb-2" data-testid="room-timeline">
      {segments.map((segment) => (
        <li key={segment.key}>
          {segment.day ? (
            <div className="my-2 flex items-center gap-2 px-4" role="separator">
              <div className="h-px flex-1 bg-border" />
              <span className="rounded-full border border-border bg-background px-3 py-0.5 text-xs font-medium text-foreground">{segment.day}</span>
              <div className="h-px flex-1 bg-border" />
            </div>
          ) : null}
          {segment.isNew ? (
            <div className="my-1 flex items-center gap-2 px-4" role="separator" aria-label={t('New messages')}>
              <div className="h-px flex-1 bg-destructive/60" />
              <span className="text-xs font-semibold text-destructive">{t('Not read yet')}</span>
            </div>
          ) : null}
          {groupRoomMessages(segment.messages).map((group) => {
            const head = group.messages[0]!;
            if (head.fromKind === 'server') {
              return group.messages.map((m) => {
                const asked = m.replyTo ? props.asked?.(m.replyTo) : undefined;
                return <ServerWords key={m.id} message={m} nameOf={nameOf} meName={props.meName} {...(asked ? { onAgain: (agent: string) => props.onAgain(agent, { ...asked, body: workOf(asked.body) }) } : {})} />;
              });
            }
            const label = head.from === me ? t('You') : senderLabel(head, catalog);
            const isBot = head.from.startsWith('bot:');
            return group.messages.map((m, i) => {
              const chips = reactionChips(m.reactions, me, nameOf);
              const own = !!me && m.from === me && !m.deleted;
              const pinned = props.pins?.includes(m.id);
              const mentionsMe = !!me && (m.to ?? []).includes(me);
              const work = props.works?.get(m.id);
              return (
                <div key={m.id}>
                <div data-testid="room-message" data-from={m.from}
                  className={`group/msg relative flex gap-2 px-4 hover:bg-muted/50 ${i === 0 ? 'mt-1.5 pt-1' : ''} ${mentionsMe ? 'border-l-2 border-amber-500 bg-amber-500/10' : ''} ${pinned ? 'bg-primary/5' : ''}`}>
                  <div className="w-9 shrink-0">
                    {i === 0 ? <Face address={head.from} label={label} /> : (
                      <span className="hidden pt-0.5 text-[11px] text-muted-foreground group-hover/msg:block">{timeLabel(m.at, korean ? 'ko-KR' : undefined)}</span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1 pb-0.5">
                    {i === 0 ? (
                      <div className="flex items-baseline gap-2">
                        <span className="text-sm font-semibold text-foreground">{label}</span>
                        {head.fromKind === 'agent' && !isBot ? <span className="rounded bg-primary/10 px-1 text-[11px] font-medium text-primary">{t('Agent')}</span> : null}
                        <span className="text-xs text-muted-foreground">{timeLabel(head.at, korean ? 'ko-KR' : undefined)}</span>
                      </div>
                    ) : null}
                    {pinned ? <div className="text-[11px] font-medium text-primary">{t('📌 Pinned')}</div> : null}
                    {props.editing === m.id ? (
                      <EditBox message={m} onSave={(body) => props.onSaveEdit(m, body)} onCancel={() => props.onEdit(null)} />
                    ) : m.deleted ? (
                      <p className="text-sm italic text-muted-foreground">{t('This message was deleted.')}</p>
                    ) : isToolAsk(m) ? (
                      <ToolAsk message={m} name={label} detail={props.asks?.get(m.id)?.detail} plain={props.asks?.get(m.id)?.plain} answer={props.cards?.[m.id]?.choice} onAnswer={(choice) => props.onAnswer?.(m, choice)} />
                    ) : (
                      <div>
                        {m.fromKind === 'agent' ? <RoomAnswer text={m.body} onSay={(line) => props.onSay(m.from, line)} /> : <AnswerWords text={m.body} by="person" />}
                        {m.editedAt ? <span className="text-[11px] text-muted-foreground">{t('(edited)')}</span> : null}
                      </div>
                    )}
                    {!m.deleted ? <RoomSchedule message={m} onChanged={props.onAutomations} /> : null}
                    {m.shared && !m.deleted ? <SharedCards things={m.shared} mine={m.from === props.me} onBeside={props.onBeside} /> : null}
                    {m.drawings && !m.deleted ? m.drawings.map((change) => <DrawingChanged key={change.board} change={change} onBeside={props.onBeside} />) : null}
                    {m.card && !m.deleted && !isToolAsk(m) ? <DecisionCard me={props.me} message={m} answer={props.cards?.[m.id]} onAnswer={props.onAnswer} /> : null}
                    {chips.length ? (
                      <div className="mt-1 flex flex-wrap gap-1" data-testid="reaction-chips">
                        {chips.map((c) => (
                          <button key={c.emoji} type="button" title={c.who} onClick={() => props.onReact(m, c.emoji)}
                            className={`flex items-center gap-1 rounded-full border px-1.5 py-0 text-xs ${c.mine ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-background text-foreground hover:border-muted-foreground'}`}>
                            <span>{c.emoji}</span><span className="font-medium">{c.count}</span>
                          </button>
                        ))}
                        <button type="button" aria-label={t('Add reaction')} onClick={() => setPicker(picker === m.id ? null : m.id)}
                          className="rounded-full border border-border px-1.5 text-xs text-muted-foreground hover:bg-muted">+</button>
                      </div>
                    ) : null}
                    {props.onThread && (props.replyCounts?.get(m.id) ?? 0) > 0 ? (
                      <button type="button" onClick={() => props.onThread!(m)} className="mt-0.5 text-xs font-semibold text-primary hover:underline">
                        {props.replyCounts!.get(m.id)} {props.replyCounts!.get(m.id) === 1 ? t('reply') : t('replies')}
                      </button>
                    ) : null}
                  </div>
                  {!m.deleted && props.editing !== m.id ? (
                    <div className="absolute -top-3 right-4 z-[2] hidden items-center rounded-md border border-border bg-popover shadow-sm group-hover/msg:flex" role="toolbar" aria-label={t('Message actions')}>
                      {quick.slice(0, 3).map((e) => (
                        <button key={e} type="button" title={t('React {emoji}', { emoji: e })} onClick={() => props.onReact(m, e)} className="px-1.5 py-0.5 text-sm hover:bg-muted">{e}</button>
                      ))}
                      <button type="button" aria-label={t('Add reaction')} onClick={() => setPicker(picker === m.id ? null : m.id)} className="px-1.5 py-0.5 text-sm text-muted-foreground hover:bg-muted">☺</button>
                      {props.onThread ? <button type="button" onClick={() => props.onThread!(m)} className="px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted">{t('Reply in thread')}</button> : null}
                      <button type="button" aria-label={t('More actions')} onClick={() => setMore(more === m.id ? null : m.id)} className="px-1.5 py-0.5 text-sm text-muted-foreground hover:bg-muted">⋯</button>
                    </div>
                  ) : null}
                  {picker === m.id ? (
                    <div className="absolute right-4 top-5 z-10 grid w-56 grid-cols-6 gap-1 rounded-md border border-border bg-popover p-2 shadow-md" role="dialog" aria-label={t('Reactions')}>
                      {all.map((e) => (
                        <button key={e} type="button" onClick={() => { props.onReact(m, e); setPicker(null); }} className="rounded p-1 text-lg hover:bg-muted">{e}</button>
                      ))}
                    </div>
                  ) : null}
                  {more === m.id ? (
                    <div className="absolute right-4 top-5 z-10 w-40 rounded-md border border-border bg-popover py-1 text-sm shadow-md" role="menu">
                      <button type="button" role="menuitem" onClick={() => { props.onPin(m, !pinned); setMore(null); }} className="block w-full px-3 py-1 text-left hover:bg-muted">{pinned ? t('Unpin') : t('Pin to room')}</button>
                      {own ? <button type="button" role="menuitem" onClick={() => { props.onEdit(m); setMore(null); }} className="block w-full px-3 py-1 text-left hover:bg-muted">{t('Edit message')}</button> : null}
                      {own ? <button type="button" role="menuitem" onClick={() => { props.onDelete(m); setMore(null); }} className="block w-full px-3 py-1 text-left text-destructive hover:bg-muted">{t('Delete message')}</button> : null}
                    </div>
                  ) : null}
                </div>
                {work ? <WorkCard work={work} nameOf={nameOf} onStop={() => props.onStop(m.id)} onAgain={(agent) => props.onAgain(agent, m)} onSay={props.onSay} onAutomations={props.onAutomations} onBeside={props.onBeside} /> : null}
                </div>
              );
            });
          })}
        </li>
      ))}
    </ol>
  );
}

function Composer({ room, catalog, me, placeholder, onSend, onArrowUpEmpty, onEscape, target, onInvite }: {
  room: RoomSummaryView;
  catalog: RoomInviteCatalog | null;
  me?: string;
  placeholder: string;
  onSend: (body: string, to: readonly string[]) => Promise<void>;
  onArrowUpEmpty?: () => void;
  onEscape?: () => void;
  /** The bot a line without an @ goes to (a one-person room). */
  target?: string;
  onInvite?: (address: string) => Promise<void>;
}) {
  const t = useWords();
  const [text, setText] = useState('');
  const [to, setTo] = useState<readonly string[]>([]);
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [alone, setAlone] = useState(false);
  // A bot picked in the list that is not here yet: it is invited at once, and the line waits for that.
  const [called, setCalled] = useState<readonly { address: string; label: string }[]>([]);
  const coming = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => { setCalled([]); }, [room.id]);
  const ref = useRef<HTMLTextAreaElement>(null);
  const query = mentionQuery(text, caret);
  const candidates = query ? mentionCandidates(query.query, room, catalog, me, room.space.startsWith('personal:')).slice(0, 8) : [];
  const names = useMemo(() => new Map([...room.members.map((m) => [m.address, m.name ?? m.address] as const), ...(catalog?.agents ?? []).map((a) => [a.address, a.label] as const)]), [room.members, catalog]);
  const bots = useMemo(() => [...room.agents.filter((a) => a.startsWith('bot:')).map((address) => ({ address, label: names.get(address) ?? address })), ...called.filter((c) => !room.agents.includes(c.address))], [room.agents, names, called]);
  const named = useMemo(() => botsNamed(text, bots), [text, bots]);
  const goesTo = named.length ? named : target && !alone ? [target] : [];

  const choose = (candidate: MentionCandidate) => {
    if (!candidate.invited && onInvite && candidate.address.startsWith('bot:')) {
      setCalled((now) => [...now.filter((c) => c.address !== candidate.address), { address: candidate.address, label: candidate.label }]);
      coming.current = Promise.all([coming.current, onInvite(candidate.address)]);
    }
    const next = applyMention(text, caret, candidate, to);
    setText(next.text);
    setTo(next.to);
    setCaret(next.caret);
    setPick(0);
    requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(next.caret, next.caret); });
  };
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      await coming.current;
      // Bots go in the order they stand in the line; that is the order they answer in.
      const others = keepNamed(text, to.filter((a) => !a.startsWith('bot:')), names);
      await onSend(body, [...(others.some((a) => !a.startsWith('human:')) && !named.length ? [] : goesTo), ...others]);
      setText('');
      setTo([]);
      setCalled([]);
    } finally { setBusy(false); }
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // A Korean letter that is still being put together: Enter ends the letter, not the line.
    if (event.nativeEvent.isComposing) return;
    if (candidates.length) {
      if (event.key === 'ArrowDown') { event.preventDefault(); setPick((p) => (p + 1) % candidates.length); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); setPick((p) => (p - 1 + candidates.length) % candidates.length); return; }
      if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); choose(candidates[pick] ?? candidates[0]!); return; }
    }
    if (event.key === 'ArrowUp' && !text && onArrowUpEmpty) { event.preventDefault(); onArrowUpEmpty(); return; }
    if (event.key === 'Escape' && onEscape) { onEscape(); return; }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submit(); }
  };

  return (
    <form onSubmit={submit} className="relative rounded-lg border border-border bg-background focus-within:border-muted-foreground">
      {candidates.length ? (
        <ul role="listbox" aria-label={t('Mention')} className="absolute bottom-full left-0 z-20 mb-1 w-80 max-w-full overflow-hidden rounded-md border border-border bg-popover text-sm shadow-md">
          {candidates.map((c, i) => (
            <li key={c.address} role="option" aria-selected={i === pick}>
              <button type="button" onMouseDown={(e) => { e.preventDefault(); choose(c); }} className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${i === pick ? 'bg-muted' : ''}`}>
                {c.kind === 'broadcast' ? <span className="flex h-9 w-9 items-center justify-center rounded-md bg-muted text-xs">@</span> : <Face address={c.address} label={c.label} />}
                <span className="min-w-0 flex-1"><span className="block truncate">{c.kind === 'broadcast' ? `@${c.label}` : c.label}</span>{c.about ? <span className="block truncate text-xs text-muted-foreground">{c.about}</span> : null}</span>
                <span className="text-xs text-muted-foreground">
                  {c.kind === 'broadcast' ? (c.label === 'here' ? t('Notify everyone here') : t('Notify the whole room')) : c.kind === 'agent' ? (c.address.startsWith('bot:') ? (c.invited ? t('Bot') : onInvite ? t('Invite and call') : t('Not invited')) : c.invited ? t('Agent') : t('Not invited')) : t('Member')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <textarea ref={ref} aria-label={t('Message')} rows={2} value={text} placeholder={placeholder}
        onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); setPick(0); }}
        onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
        onKeyDown={onKey}
        className="block w-full resize-none bg-transparent px-3 py-2 text-base text-foreground outline-none md:text-sm placeholder:text-muted-foreground" />
      <div className="flex items-center justify-between px-2 pb-1.5">
        <span className="hidden text-xs text-muted-foreground md:block">{t('@ mention · ↑ edit last · Shift+Enter new line')}</span>
        <span className="ml-auto flex items-center gap-2">
          {goesTo.length ? <span data-el="room-goes-to" className="flex h-6 max-w-48 items-center gap-1 rounded-full bg-primary/10 px-2 text-xs font-medium text-primary">
            <span className="truncate">{t(goesTo.length > 1 ? 'To {names}, in turn' : 'To {names}', { names: goesTo.map((a) => names.get(a) ?? a).join(', ') })}</span>
            {!named.length ? <button type="button" aria-label={t('Say it to no bot')} className="flex h-4 min-h-0 w-4 items-center justify-center rounded-full border-0 bg-transparent p-0 hover:bg-primary/20" onClick={() => setAlone(true)}><X className="size-3" aria-hidden /></button> : null}
          </span> : target && alone ? <button type="button" onClick={() => setAlone(false)} className="h-6 rounded-full border border-border px-2 text-xs text-muted-foreground">{t('No bot will answer')}</button> : null}
          <Button type="submit" size="icon" disabled={busy || !text.trim()} aria-label={t('Send')}><ArrowUp aria-hidden /></Button>
        </span>
      </div>
    </form>
  );
}

function QuickSwitcher({ rooms, onPick, onClose }: { rooms: readonly RoomSummaryView[]; onPick: (id: string) => void; onClose: () => void }) {
  const t = useWords();
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const found = quickSwitch(rooms, q).slice(0, 8);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-foreground/20 pt-24" onMouseDown={onClose}>
      <div className="w-[28rem] overflow-hidden rounded-lg border border-border bg-popover shadow-xl" role="dialog" aria-label={t('Jump to a room')} onMouseDown={(e) => e.stopPropagation()}>
        <input autoFocus value={q} placeholder={t('Jump to…')} aria-label={t('Jump to a room')}
          onChange={(e) => { setQ(e.target.value); setI(0); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(x + 1, found.length - 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(x - 1, 0)); }
            if (e.key === 'Enter' && found[i]) onPick(found[i]!.id);
          }}
          className="w-full border-b border-border bg-transparent px-4 py-3 text-sm outline-none" />
        <ul>
          {found.map((r, k) => (
            <li key={r.id}>
              <button type="button" onClick={() => onPick(r.id)} className={`flex w-full items-center gap-2 px-4 py-2 text-left text-sm ${k === i ? 'bg-muted' : ''}`}>
                <span className="text-muted-foreground">#</span>
                <span className={`flex-1 ${(r.unread ?? 0) > 0 ? 'font-semibold' : ''}`}>{r.title}</span>
                {(r.unread ?? 0) > 0 ? <span className="rounded-full bg-primary px-1.5 text-[11px] text-primary-foreground">{r.unread}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export default function RoomsPage() {
  const t = useWords(), keys = useKeysHere();
  const korean = useKorean();
  const { client } = useDaemon();
  const [pushId, setPushId] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [home, setHome] = useState<RoomsHome | null>(null);
  const [programs, setPrograms] = useState<RoomInviteCatalog | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'offline'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  useLookingAt(activeId ? `room:${activeId}` : null);
  const [messages, setMessages] = useState<RoomMessageView[]>([]);
  const [working, setWorking] = useState<readonly string[]>([]);
  const [automations, setAutomations] = useState<{ room: string; on: number } | null>(null);
  const [live, setLive] = useState<readonly RoomLiveTurnView[]>([]);
  const [bots, setBots] = useState<readonly RoomAgentView[]>([]);
  /** On a phone one thing fills the screen: the talk, or the list of rooms. */
  const [listOpen, setListOpen] = useState(false);
  const [threadRoot, setThreadRoot] = useState<RoomMessageView | null>(null);
  const [cards, setCards] = useState<Record<string, RoomCardAnswerView>>({});
  const [newFrom, setNewFrom] = useState<number | undefined>(undefined);
  const [editing, setEditing] = useState<string | null>(null);
  const [switcher, setSwitcher] = useState(false);
  const [topicEdit, setTopicEdit] = useState<string | null>(null);
  // ROOMS-DESIGN-BESIDE — the drawing board beside the talk. The list of rooms makes place for it; below xl it covers the talk.
  const [beside, setBeside] = useState<{ readonly id: string; readonly project?: string } | null>(null);
  useEffect(() => { setBeside(null); }, [activeId]);
  // ROOMS-BROWSER-BESIDE — the person's own browser beside the talk (the app only). It is theirs, not the room's, so it stays when they go to another room.
  const [web, setWeb] = useState(false);
  const { desktop } = useDesktopShell();
  const framed = useInScreenCell();
  const [showPins, setShowPins] = useState(false);
  const messagesRef = useRef<RoomMessageView[]>([]);
  messagesRef.current = messages;
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSpace, setNewSpace] = useState('');
  const [inviting, setInviting] = useState(false);
  const [dmPicker, setDmPicker] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const pushKey = home?.me.address ? `elanous.rooms.push.${home.me.address}` : null;
  useEffect(() => {
    try { setPushId(pushKey ? localStorage.getItem(pushKey) : null); } catch { setPushId(null); }
  }, [pushKey]);
  const togglePush = async () => {
    if (!pushKey || pushBusy) return;
    setPushBusy(true); setPushError(null);
    try {
      if (pushId) {
        await disableRoomPush(client, pushId);
        localStorage.removeItem(pushKey); setPushId(null);
      } else {
        if (!('serviceWorker' in navigator) || !('Notification' in window) || !('PushManager' in window)) throw new Error('Push notifications are not supported');
        const id = await enableRoomPush(client, navigator.serviceWorker, () => Notification.requestPermission());
        localStorage.setItem(pushKey, id); setPushId(id);
      }
    } catch (e) { setPushError(e instanceof Error ? e.message : String(e)); }
    finally { setPushBusy(false); }
  };

  const refreshHome = useCallback(async () => {
    const next = await roomsApi.home(client);
    setHome(next);
    writeFlag(ROOMS_ENTERPRISE_KEY, hasEnterpriseSpace(next.spaces));
    return next;
  }, [client]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [h, c] = await Promise.all([roomsApi.home(client), roomsApi.catalog(client)]);
        if (!alive) return;
        setHome(h);
        setPrograms(c);
        void roomsApi.bots(client).then((list) => { if (alive) setBots(list); }).catch(() => undefined);
        writeFlag(ROOMS_ENTERPRISE_KEY, hasEnterpriseSpace(h.spaces));
        setNewSpace(h.spaces.find((s) => s.id.startsWith('org:'))?.id ?? h.spaces[0]?.id ?? '');
        const fromUrl = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('room') : null;
        setActiveId(fromUrl && h.rooms.some((r) => r.id === fromUrl) ? fromUrl : h.rooms[0]?.id ?? null);
        setState('ready');
      } catch (e) {
        if (!alive) return;
        setError(roomsErrorText(e));
        setState('offline');
      }
    })();
    return () => { alive = false; };
  }, [client]);

  // ⌘K / Ctrl+K — quick switcher.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSwitcher((v) => !v); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const room = home?.rooms.find((r) => r.id === activeId) ?? null;
  // The person's own room (nobody else can see it): their bots work here, and the answers are the talk.
  const own = room?.space === 'personal:owner';
  const alone = !!room?.space.startsWith('personal:');
  const catalog = useMemo<RoomInviteCatalog | null>(() => (programs ? { ...programs, agents: [...bots, ...programs.agents ?? []] } : null), [programs, bots]);
  const inviteList = catalog?.agents.filter((a) => !a.bot || own || bots.length > 0) ?? [];

  // One room open: first page, then a long-poll loop for new lines AND changes (reactions · edits · deletions).
  useEffect(() => {
    if (!activeId) return;
    let alive = true;
    const reads = trackVisibleRoomReads(document, (seq) => {
      void roomsApi.markRead(client, activeId, seq).then(() => alive ? refreshHome() : undefined).catch(() => undefined);
    });
    setMessages([]);
    setLive([]);
    setListOpen(false);
    setCards({});
    setThreadRoot(null);
    setEditing(null);
    const opened = home?.rooms.find((r) => r.id === activeId);
    setNewFrom(opened ? firstUnreadSeq(opened.lastSeq, opened.unread) : undefined);
    void (async () => {
      try {
        const first = await roomsApi.messages(client, activeId);
        if (!alive) return;
        setMessages([...first.messages]);
        setCards({ ...(first.cards ?? {}) });
        setWorking(first.working);
        setLive(first.live ?? []);
        let after = first.messages.at(-1)?.seq ?? first.lastSeq;
        let rev = first.rev ?? 0;
        let lost = false;
        reads.observe(after);
        while (alive) {
          let page: Awaited<ReturnType<typeof roomsApi.messages>>;
          try { page = await roomsApi.messages(client, activeId, after, WAIT_MS, undefined, rev); } catch (e) {
            // The connection broke (Elanous starts again, the computer slept): say it once and listen again.
            if (!alive) return;
            setError(roomsErrorText(e)); lost = true;
            // wait: Elanous may be starting again; asking at once would only fail again
            await new Promise((resolve) => setTimeout(resolve, LISTEN_AGAIN_MS));
            continue;
          }
          if (!alive) return;
          if (lost) { lost = false; setError(null); }
          setWorking(page.working);
          setLive(page.live ?? []);
          if (page.rev !== undefined) rev = page.rev;
          if (page.changed?.length) setMessages((prev) => mergeChanged(prev, page.changed));
          if (page.messages.length) {
            for (const card of cardsToRefresh(page.messages, messagesRef.current, {})) {
              void roomsApi.messages(client, activeId, card.seq - 1, undefined, 1).then((p) => { if (alive && p.cards) setCards((c) => ({ ...c, ...p.cards })); }).catch(() => undefined);
            }
            if (page.cards) setCards((c) => ({ ...c, ...page.cards }));
            setMessages((prev) => [...prev, ...page.messages.filter((m) => !prev.some((p) => p.id === m.id))]);
            after = page.messages.at(-1)!.seq;
            reads.observe(after);
          }
        }
      } catch (e) {
        if (alive) setError(roomsErrorText(e));
      }
    })();
    return () => { alive = false; reads.dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the room's unread count is read once, when it opens
  }, [activeId, client, refreshHome]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ block: 'end' }); }, [messages.length, live.length]);
  // A growing answer is followed only while the person stands at the end of the talk.
  const written = live.reduce((sum, turn) => sum + (turn.text?.length ?? 0), 0);
  useEffect(() => {
    const at = scrollRef.current;
    if (at && written && at.scrollHeight - at.scrollTop - at.clientHeight < 240) bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [written]);

  // How many Automations are on in this room: read when the room opens, when a bot said something, and when a card was pressed.
  const readAutomations = useCallback(() => {
    if (!activeId) return;
    void roomsApi.automations(client, activeId).then((list) => setAutomations({ room: activeId, on: list.length })).catch((e) => setError(roomsErrorText(e)));
  }, [client, activeId]);
  useEffect(() => { readAutomations(); }, [readAutomations, messages.length]);

  const works = useMemo<Map<string, RoomWork>>(() => roomWorks(messages, live), [messages, live]);
  const mainLine = useMemo(() => (alone ? talkLines(withoutAskAnswers(messages), works) : sharedLines(messages, works)), [alone, messages, works]);
  const asks = useMemo(() => new Map(live.flatMap((turn) => (turn.asks ? [[turn.asks.card, turn.asks] as const] : []))), [live]);
  const writing = alone ? live.filter((turn) => turn.state === 'working' && !messages.find((m) => m.id === turn.trigger)?.thread) : [];
  // In a one-person room the direct answers stand in the talk; only what was said in the thread counts as a reply.
  const replyCounts = useMemo(() => threadReplyCounts(alone ? withoutAskAnswers(messages).filter((m) => !m.card).filter((m) => !(m.thread && inMainTalk(m))) : withoutCardWork(messages, works)), [alone, messages, works]);
  const threadMessages = threadRoot ? withoutAskAnswers(messages).filter((m) => m.id === threadRoot.id || m.thread === threadRoot.id) : [];
  const me = home?.me.address;
  const nameOf = useCallback((address: string): string => {
    if (address === me) return t('You');
    const member = room?.members.find((m) => m.address === address);
    if (member) return member.name ?? address;
    return catalog?.agents.find((a) => a.address === address)?.label ?? address.replace(/^human:/, '');
  }, [me, room, catalog, t]);
  const label = (a: string) => catalog?.agents.find((c) => c.address === a)?.label ?? a;

  const guard = async (work: () => Promise<unknown>) => { setError(null); try { await work(); } catch (e) { setError(roomsErrorText(e)); } };
  /** `only`: exactly the ones in `to`, whoever the words name; with what was shared in the line that is asked again. */
  const send = (body: string, to: readonly string[], replyTo?: string, only?: { readonly shared?: RoomMessageView['shared'] }, typed = false) => guard(async () => {
    if (!room) return;
    // The person's own typed words, written in the app: then a bot may read the page in front when they ask about it (the chat's rule).
    const posted = await roomsApi.post(client, room.id, body, to, replyTo, only, typed && !!besidePage(body, body).besidePage);
    if (posted.notInvited.length) setError(t('Not invited: {names} — invite them first', { names: posted.notInvited.join(', ') }));
  });
  const react = (m: RoomMessageView, emoji: string) => guard(async () => {
    if (!room) return;
    const res = await roomsApi.react(client, room.id, m.id, emoji);
    setMessages((prev) => mergeChanged(prev, [res.message]));
  });
  const saveEdit = (m: RoomMessageView, body: string) => guard(async () => {
    if (!room) return;
    const res = await roomsApi.edit(client, room.id, m.id, body);
    setMessages((prev) => mergeChanged(prev, [res.message]));
    setEditing(null);
  });
  const remove = (m: RoomMessageView) => guard(async () => {
    if (!room || (typeof window !== 'undefined' && !window.confirm(t('Delete this message?')))) return;
    const res = await roomsApi.removeMessage(client, room.id, m.id);
    setMessages((prev) => mergeChanged(prev, [res.message]));
  });
  const pin = (m: RoomMessageView, pinned: boolean) => guard(async () => {
    if (!room) return;
    await roomsApi.pin(client, room.id, m.id, pinned);
    await refreshHome();
  });
  const saveTopic = (topic: string) => guard(async () => {
    if (!room) return;
    await roomsApi.setTopic(client, room.id, topic);
    setTopicEdit(null);
    await refreshHome();
  });
  const answerCard = (card: RoomMessageView, choice: string) => guard(async () => {
    if (!room) return;
    const res = await roomsApi.answerCard(client, room.id, card.id, choice).catch((cause: unknown) => { if (fingerNeeded(cause)) return null; throw cause; });
    if (!res) return;
    setCards((c) => ({ ...c, [res.card]: res.answer }));
  });
  const createRoom = (event: FormEvent) => {
    event.preventDefault();
    if (!newTitle.trim() || !newSpace) return;
    void guard(async () => {
      const created = await roomsApi.create(client, newSpace, newTitle.trim());
      await refreshHome();
      setActiveId(created.room.id);
      setCreating(false);
      setNewTitle('');
      setInviting(true);
    });
  };
  const invite = (agent: string) => guard(async () => {
    if (!room || !agent.trim()) return;
    await roomsApi.invite(client, room.id, agent.trim());
    await refreshHome();
  });
  const letGo = (agent: RoomAgentView) => guard(async () => {
    if (!room || !window.confirm(t('Let {bot} go from this room? What it said stays.', { bot: agent.label }))) return;
    await roomsApi.remove(client, room.id, agent.address);
    await refreshHome();
  });
  const stop = (trigger: string) => guard(async () => { if (room) await roomsApi.stop(client, room.id, trigger); });
  const openDm = (withAddress: string) => guard(async () => {
    const res = await roomsApi.openDm(client, withAddress);
    await refreshHome();
    setActiveId(res.room.id);
    setDmPicker(false);
  });
  const markAllRead = () => {
    const last = messages.at(-1)?.seq;
    setNewFrom(undefined);
    if (room && last) void roomsApi.markRead(client, room.id, last).then(() => refreshHome()).catch(() => undefined);
  };
  const timelineProps = {
    catalog, me, nameOf, cards, asks, editing, onAnswer: answerCard, onReact: react,
    onEdit: (m: RoomMessageView | null) => setEditing(m?.id ?? null), onSaveEdit: saveEdit, onDelete: remove, onPin: pin,
    pins: room?.pins, works, onAutomations: readAutomations, onBeside: (href: string) => { const at = designStudioAt(href); if (at) { setThreadRoot(null); setWeb(false); setBeside(at); } }, meName: home?.me.name, onStop: stop, onSay: (agent: string, line: string) => { void send(line, [agent], undefined, {}); }, onAgain: (agent: string, line: RoomMessageView) => { void send(line.body, [agent], undefined, { shared: line.shared }, true); },
    asked: (id: string) => messages.find((m) => m.id === id && m.fromKind === 'human'),
  };
  const target = alone && room ? nextBot(messages, room.agents.filter((a) => a.startsWith('bot:') && !catalog?.agents.find((c) => c.address === a)?.off)) : undefined;
  const wake = (address: string): Promise<void> => invite(address).then(() => undefined);
  const roomTitle = (r: RoomSummaryView): string => { const peer = r.dm ? dmPeer(r, me) : undefined; return peer?.startsWith('bot:') ? label(peer) : r.title; };

  // The person's own space has the server's word «Personal»; a company's name stays as its people typed it.
  const spaceName = (id: string) => { const name = home?.spaces.find((s) => s.id === id)?.name ?? id; return id.startsWith('personal:') ? t(name) : name; };
  const roomsBySpace = (home?.spaces ?? []).map((space) => ({ space, rooms: (home?.rooms ?? []).filter((r) => r.space === space.id && !r.dm) }));
  const dms = (home?.rooms ?? []).filter((r) => r.dm);
  const dmTargets = [
    ...(catalog?.agents ?? []).filter((a) => !a.off && (!a.bot || home?.me.address === 'human:owner')).map((a) => ({ address: a.address, label: a.label, agent: true })),
    ...Object.values(home?.people ?? {}).flat().filter((p, i, all) => all.findIndex((q) => q.address === p.address) === i).map((p) => ({ address: p.address, label: p.name ?? p.address, agent: false })),
  ];
  const pinned = (room?.pins ?? []).map((id) => messages.find((m) => m.id === id)).filter((m): m is RoomMessageView => !!m);

  if (state === 'loading') return <div className="p-6 text-sm text-muted-foreground">{t('Loading rooms…')}</div>;
  if (state === 'offline') return <div className="p-6 text-sm text-muted-foreground">{t('Rooms are not available on this daemon.')} {error ? (korean ? (t(error) === error && !/[가-힣]/.test(error) ? t('Something went wrong.') : t(error)) : error) : null}</div>;

  return (
    <div className="relative flex h-full min-h-0 bg-background text-foreground" data-testid="rooms-page">
      {switcher ? <QuickSwitcher rooms={home?.rooms ?? []} onPick={(id) => { setActiveId(id); setSwitcher(false); }} onClose={() => setSwitcher(false)} /> : null}
      {/* Channels */}
      <PageList className={`${beside || web ? 'hidden' : !listOpen ? 'hidden md:flex' : 'flex'} w-full shrink-0 flex-col border-r md:w-64 border-border bg-sidebar text-sidebar-foreground`}>
        <div className="flex items-center justify-between px-3 pb-2 pt-3">
          <h1 className="text-base font-semibold">{t('Rooms')}</h1>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="icon" disabled={pushBusy || !pushKey} onClick={() => void togglePush()} aria-label={pushId ? t('Disable room notifications') : t('Enable room notifications')} title={pushId ? t('Disable room notifications') : t('Enable room notifications')}>
              {pushId ? <Bell aria-hidden /> : <BellOff aria-hidden />}
            </Button>
            <Button type="button" variant="ghost" size="icon" onClick={() => setCreating((v) => !v)} aria-label={t('New room')}><Plus aria-hidden /></Button>
          </div>
        </div>
        {pushError ? <p role="alert" className="mx-3 mb-2 text-xs text-destructive">{korean ? (t(pushError) === pushError ? t('Something went wrong.') : t(pushError)) : pushError}</p> : null}
        <button type="button" onClick={() => setSwitcher(true)} className="mx-3 mb-2 flex items-center justify-between rounded-md border border-sidebar-border bg-background px-2 py-1 text-xs text-muted-foreground">
          <span>{t('Jump to…')}</span><kbd className="rounded border border-border px-1 text-[11px]">{keys('⌘K')}</kbd>
        </button>
        {creating ? (
          <form onSubmit={createRoom} className="mx-3 mb-3 space-y-2 rounded-md border border-border bg-background p-2">
            <input autoFocus value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder={t('Room name')} aria-label={t('Room name')} className="w-full rounded border border-border bg-background px-2 py-1 text-sm" />
            {(home?.spaces.length ?? 0) > 1 ? <select value={newSpace} onChange={(e) => setNewSpace(e.target.value)} aria-label={t('Space')} className="w-full rounded border border-border bg-background px-2 py-1 text-sm">
              {home?.spaces.map((s) => <option key={s.id} value={s.id}>{spaceName(s.id)}</option>)}
            </select> : null}
            <Button type="submit" className="w-full">{t('Create room')}</Button>
          </form>
        ) : null}
        <nav className="min-h-0 flex-1 overflow-y-auto pb-3" aria-label={t('Rooms')}>
          {roomsBySpace.map(({ space, rooms }) => (
            <div key={space.id} className="mb-3">
              {(home?.spaces.length ?? 0) > 1 ? <div className="px-3 pb-1 text-xs font-medium text-muted-foreground">{spaceName(space.id)}</div> : null}
              {rooms.length === 0 ? <div className="px-3 text-xs text-muted-foreground">{t('No rooms yet')}</div> : null}
              <ul>
                {rooms.map((r) => {
                  const unread = r.id !== activeId && (r.unread ?? 0) > 0;
                  return (
                    <li key={r.id}>
                      <button type="button" onClick={() => { setActiveId(r.id); setListOpen(false); }} aria-current={r.id === activeId ? 'page' : undefined}
                        className={`mx-2 flex w-[calc(100%-1rem)] items-center gap-1.5 rounded-md px-2 min-h-12 md:min-h-8 text-left text-sm ${r.id === activeId ? 'bg-primary text-primary-foreground' : 'hover:bg-sidebar-accent'} ${unread ? 'font-bold text-foreground' : r.id === activeId ? '' : 'text-muted-foreground'}`}>
                        <span aria-hidden className="opacity-70">#</span>
                        <span className="flex-1 truncate">{roomTitle(r)}</span>
                        {unread ? <span className="rounded-full bg-destructive px-1.5 text-[11px] font-semibold text-background">{r.unread}</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          <div className="mb-3">
            <div className="flex items-center justify-between px-3 pb-1">
              <span className="text-xs font-medium text-muted-foreground">{t('Direct messages')}</span>
              <button type="button" onClick={() => setDmPicker((v) => !v)} className="rounded px-1 text-sm leading-none text-muted-foreground hover:bg-sidebar-accent" aria-label={t('New direct message')}>+</button>
            </div>
            {dmPicker ? (
              <ul className="mx-3 mb-2 max-h-56 overflow-y-auto rounded-md border border-border bg-popover py-1 text-sm shadow-sm" aria-label={t('Message someone')}>
                {dmTargets.length === 0 ? <li className="px-2 py-1 text-xs text-muted-foreground">{t('No one yet — invite people to a room first')}</li> : null}
                {dmTargets.map((target) => (
                  <li key={target.address}>
                    <button type="button" onClick={() => void openDm(target.address)} className="flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-muted">
                      <PresenceDot state={target.agent ? 'online' : 'idle'} /><span className="flex-1 truncate">{target.label}</span>
                      {target.agent ? <span className="text-[11px] uppercase text-muted-foreground">{t('agent')}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <ul>
              {dms.map((r) => {
                const peer = dmPeer(r, me);
                const unread = r.id !== activeId && (r.unread ?? 0) > 0;
                return (
                  <li key={r.id}>
                    <button type="button" onClick={() => { setActiveId(r.id); setListOpen(false); }} aria-current={r.id === activeId ? 'page' : undefined}
                      className={`mx-2 flex w-[calc(100%-1rem)] items-center gap-2 rounded-md px-2 min-h-12 md:min-h-8 text-left text-sm ${r.id === activeId ? 'bg-primary text-primary-foreground' : 'hover:bg-sidebar-accent'} ${unread ? 'font-bold text-foreground' : r.id === activeId ? '' : 'text-muted-foreground'}`}>
                      <PresenceDot state={peer && working.includes(peer) ? 'working' : peer && !peer.startsWith('human:') ? 'online' : 'idle'} />
                      <span className="flex-1 truncate">{roomTitle(r)}</span>
                      {unread ? <span className="rounded-full bg-destructive px-1.5 text-[11px] font-semibold text-background">{r.unread}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          {room ? (
            <div className="mt-2" hidden={alone && !room.agents.length}>
              <div className="px-3 pb-1 text-xs font-medium text-muted-foreground">{t(alone ? 'My bots' : 'People & agents')}</div>
              <ul>
                {(alone ? [] : room.members).map((m) => (
                  <li key={m.address} className="flex items-center gap-2 px-4 py-0.5 text-sm text-muted-foreground">
                    <PresenceDot state={m.address === me ? 'online' : 'idle'} />
                    <span className="truncate">{m.address === me ? t('You') : m.name ?? m.address}</span>
                  </li>
                ))}
                {room.agents.map((a) => (
                  <li key={a} className="flex items-center gap-2 px-4 py-0.5 text-sm text-muted-foreground">
                    <PresenceDot state={working.includes(a) ? 'working' : 'online'} />
                    <span className="min-w-0 flex-1 truncate">{label(a)}</span>
                    {live.some((turn) => turn.agent === a && (turn.state === 'working' || turn.state === 'waiting')) ? <span className="shrink-0 text-xs">{t(live.some((turn) => turn.agent === a && turn.state === 'working') ? 'Working' : 'Waiting for its turn')}</span>
                      : !a.startsWith('bot:') ? <span className="text-[11px]">{t('agent')}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </nav>
      </PageList>

      {/* Room */}
      <section className={`${listOpen ? 'hidden md:flex' : 'flex'} min-w-0 flex-1 flex-col ${beside ? threadRoot ? 'xl:hidden' : 'xl:w-96 xl:flex-none' : web ? threadRoot ? 'lg:hidden' : 'lg:w-96 lg:flex-none' : ''}`}>
        {room ? (
          <>
            <header className="border-b border-border px-4 py-2">
              <div className="flex min-h-8 items-center gap-2">
                <Button type="button" variant="ghost" size="icon" className="-ml-2 md:hidden" onClick={() => setListOpen(true)} aria-label={t('All rooms')}><ChevronLeft aria-hidden /></Button>
                <h2 className="min-w-0 truncate text-base font-semibold">{roomTitle(room)}</h2>
                {!alone ? <span className="hidden text-xs text-muted-foreground md:inline">{spaceName(room.space)}</span> : null}
                <div className="ml-auto flex shrink-0 items-center gap-2" data-testid="room-chips">
                  <div className="relative">
                    <button type="button" onClick={() => setShowPins((v) => !v)} className={`h-8 rounded-lg px-2 text-xs hover:bg-muted ${room.pins?.length ? '' : 'hidden'}`} aria-label={t('Pinned messages')}>📌 {room.pins?.length ?? 0}</button>
                    {showPins && room.pins?.length ? (
                      <div className="absolute right-0 z-10 mt-1 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover p-2 shadow-md">
                        {pinned.length === 0 ? <p className="text-xs text-muted-foreground">{t('Nothing pinned yet — pin a message from its ⋯ menu.')}</p> : pinned.map((m) => (
                          <div key={m.id} className="border-b border-border py-1 text-sm last:border-0">
                            <span className="font-semibold">{m.from === me ? t('You') : senderLabel(m, catalog)}</span> <span className="text-muted-foreground">{m.body.slice(0, 120)}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <span className="hidden items-center -space-x-1 md:flex">
                    {(alone ? [] : room.members).map((m) => <span key={m.address} title={m.name ?? m.address}><Face address={m.address} label={m.name ?? m.address} small /></span>)}
                    {room.agents.map((a) => <span key={a} title={label(a)}><Face address={a} label={label(a)} small /></span>)}
                  </span>
                  {automations?.on && automations.room === activeId ? <Link href="/automations" data-el="room-automations" title={t('Automations that are on in this room')} className="flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted"><Clock aria-hidden className="size-3.5" />{t('{count} on', { count: automations.on })}</Link> : null}
                  {own && desktop && !framed && !web ? <Button type="button" variant="ghost" size="icon" data-el="room-browser-open" title={t('Open the browser beside the talk')} aria-label={t('Open the browser beside the talk')} onClick={() => { setBeside(null); setWeb(true); }}><Globe aria-hidden /></Button> : null}
                  {!room.dm ? <Button type="button" variant="outline" onClick={() => setInviting(true)} aria-label={t('Invite a bot')} data-el="room-invite-open"><UserPlus aria-hidden /><span className="hidden md:inline">{t('Invite a bot')}</span></Button> : null}
                </div>
              </div>
              {topicEdit !== null ? (
                <form onSubmit={(e) => { e.preventDefault(); void saveTopic(topicEdit); }} className="flex min-w-0 gap-1">
                  <input autoFocus value={topicEdit} onChange={(e) => setTopicEdit(e.target.value)} aria-label={t('What this room is for')} placeholder={t('For example: open a small show on 16 January')}
                    onKeyDown={(e) => { if (e.key === 'Escape') setTopicEdit(null); }}
                    className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-base md:text-sm" />
                  <Button type="submit" variant="outline">{t('Save')}</Button>
                </form>
              ) : (
                <button type="button" data-el="room-topic" onClick={() => setTopicEdit(room.topic ?? '')} className="flex min-h-8 max-w-full items-center gap-1.5 text-left text-xs text-muted-foreground hover:text-foreground md:min-h-0" title={t('Change what this room is for')}>
                  <Target aria-hidden className="size-3.5 shrink-0" />{room.topic ? <span className="truncate">{room.topic}</span> : <><span className="md:hidden">{t('Write the topic')}</span><span className="hidden truncate md:inline">{t('Write in one line what this room is for')}</span></>}
                </button>
              )}
            </header>
            <InviteBots open={inviting} onOpenChange={setInviting} agents={inviteList} inRoom={room.agents} own={own} onInvite={wake} onRemove={(a) => void letGo(a)} />
            <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto py-2">
              {alone && !mainLine.some((m) => m.fromKind !== 'server') ? (
                <div className="px-4 py-6" data-el="room-start">
                  <p className="text-base font-semibold">{room.agents.length ? t('Say what you want done here') : t('Call a bot into this room')}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{room.agents.length ? t('Call one with @, or several in one line: they answer in turn and read each other.') : t('It answers here in its own way, with tables, charts and small apps like in the chat.')}</p>
                  {!room.agents.length ? <Button type="button" className="mt-3" onClick={() => setInviting(true)}>{t('Invite a bot')}</Button> : null}
                </div>
              ) : null}
              {mainLine.length === 0 ? alone ? null : (
                <div className="px-4 py-6">
                  <p className="text-lg font-bold">{t('This is the very beginning of # {room}', { room: room.title })}</p>
                  <p className="text-sm text-muted-foreground">{t("Invite an agent and mention it with @ to ask it something. React with 👍 to accept an agent's answer, 👀 to have it look again, ❌ to redo.")}</p>
                </div>
              ) : (
                <Timeline {...timelineProps} messages={mainLine} newFrom={newFrom} onThread={setThreadRoot} replyCounts={replyCounts} />
              )}
              {writing.map((turn) => <LiveLine key={`${turn.trigger} ${turn.agent}`} turn={turn} label={label(turn.agent)} {...(works.has(turn.trigger) ? {} : { onStop: () => void stop(turn.trigger) })} />)}
              <div ref={bottomRef} />
            </div>
            {error ? <p className="px-4 pb-1 text-xs text-destructive" role="alert">{korean ? (t(error) === error && !/[가-힣]/.test(error) ? t('Something went wrong.') : t(error)) : error}</p> : null}
            <div className="px-3 pb-3 md:px-4">
              <p className={`px-1 text-xs text-muted-foreground ${alone ? 'sr-only' : 'h-4'}`} data-testid="room-working" aria-live="polite">
                {working.length ? t(working.length === 1 ? '{names} is working…' : '{names} are working…', { names: working.map(label).join(', ') }) : ''}
              </p>
              <Composer room={room} catalog={catalog} me={me} placeholder={alone ? t(room.agents.length ? 'Call with @, or just say it' : 'Invite a bot first, then say what you want') : room.dm ? t('Message {room}', { room: room.title }) : t('Message # {room}', { room: room.title })} onSend={(body, to) => send(body, to, undefined, undefined, true)}
                target={target} {...(own && !room.dm ? { onInvite: wake } : {})}
                onArrowUpEmpty={() => { const last = lastOwnMessage(mainLine, me); if (last) setEditing(last.id); }}
                onEscape={markAllRead} />
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center" data-testid="rooms-empty">
            <h2 className="text-base font-semibold text-foreground">{t('Make your first room')}</h2>
            <p className="max-w-md text-sm text-muted-foreground">{t('One room for one piece of work. Call your bots into it, and they do it together.')}</p>
            <Button type="button" onClick={() => { setCreating(true); setListOpen(true); }}>{t('Create a room')}</Button>
          </div>
        )}
      </section>

      {/* Thread */}
      {room && threadRoot ? (
        <aside className="absolute inset-0 z-30 flex flex-col border-l border-border bg-background md:static md:w-96 md:shrink-0" aria-label={t('Thread')}>
          <div className="flex items-center justify-between border-b border-border px-4 py-2">
            <h3 className="text-sm font-bold">{t('Thread')} <span className="text-xs font-normal text-muted-foreground">{roomTitle(room)}</span></h3>
            <button type="button" onClick={() => setThreadRoot(null)} aria-label={t('Close thread')} className="text-muted-foreground hover:text-foreground">×</button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto py-2">
            <Timeline {...timelineProps} works={alone ? works : undefined} messages={threadMessages} />
            {live.filter((turn) => turn.state === 'working' && messages.find((m) => m.id === turn.trigger)?.thread === threadRoot.id).map((turn) => <LiveLine key={turn.trigger + turn.agent} turn={turn} label={label(turn.agent)} onStop={() => void stop(turn.trigger)} />)}
          </div>
          <div className="px-3 pb-3">
            <Composer room={room} catalog={catalog} me={me} placeholder={t('Reply…')} target={target} onSend={(body, to) => send(body, to, threadMessages.at(-1)?.id ?? threadRoot.id, undefined, true)} />
          </div>
        </aside>
      ) : null}

      {web ? (
        <aside data-el="room-web" aria-label={t('Browser beside the talk')} className="absolute inset-0 z-30 border-border bg-background lg:static lg:min-w-0 lg:flex-1 lg:border-l">
          <BrowserBeside readable={home?.readsPageBeside === true} covered={inviting || switcher} onLeave={() => setWeb(false)} />
        </aside>
      ) : null}

      {beside ? (
        <aside data-el="room-beside" aria-label={t('Design beside the talk')} className="absolute inset-0 z-30 border-border bg-background xl:static xl:min-w-0 xl:flex-1 xl:border-l">
          <Suspense fallback={null}><StudioOf id={beside.id} project={beside.project} leave={{ go: () => setBeside(null), words: 'Back to the room' }} /></Suspense>
        </aside>
      ) : null}
    </div>
  );
}
