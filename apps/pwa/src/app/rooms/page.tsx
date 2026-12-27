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
// New lines and changes (reactions · edits) arrive by long-poll (`waitMs` ⊕ `rev`) — no polling loop. English UI.

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import { useWords, useKorean } from '@/lib/screen-words';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { enableRoomPush, disableRoomPush } from '@/lib/rooms-push';
import { MARKDOWN_REMARK_PLUGINS } from '@/lib/markdown-render';
import { writeFlag } from '@/components/shell/nav-visibility-prefs';
import {
  applyMention, cardsToRefresh, dmPeer, hasEnterpriseSpace, keepNamed, mentionCandidates, mentionQuery, roomsApi, roomsErrorText, senderLabel,
  ROOMS_ENTERPRISE_KEY, type MentionCandidate, type RoomCardAnswerView, type RoomInviteCatalog, type RoomMessageView, type RoomsHome, type RoomSummaryView,
} from '@/lib/rooms-client';
import {
  dayKey, dayLabel, firstUnreadSeq, groupRoomMessages, lastOwnMessage, mergeChanged, quickSwitch, reactionChips, threadReplyCounts, trackVisibleRoomReads,
} from '@/lib/rooms-view';

/** Long-poll window per request — the daemon caps it (graphs/policies/rooms.yaml ledger.waitMaxMs). */
const WAIT_MS = 25_000; // 출처: graphs/policies/rooms.yaml ledger.waitMaxMs
/** Shown when the daemon's catalog has no reaction set yet (older daemon). */
const FALLBACK_QUICK = ['👍', '✅', '👀', '🎉', '❤️']; // 출처: graphs/policies/rooms.yaml reactions.quick

function timeLabel(at: number, locale?: string): string {
  return new Date(at).toLocaleTimeString(locale ? [locale] : [], { hour: '2-digit', minute: '2-digit' });
}

function Avatar({ label, agent }: { label: string; agent: boolean }) {
  return (
    <span aria-hidden className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-sm font-semibold ${agent ? 'bg-primary/15 text-primary' : 'bg-secondary text-secondary-foreground'}`}>
      {label.slice(0, 1).toUpperCase()}
    </span>
  );
}

function PresenceDot({ state }: { state: 'online' | 'working' | 'idle' }) {
  const t = useWords();
  const tone = state === 'working' ? 'bg-amber-500 animate-pulse' : state === 'online' ? 'bg-emerald-500' : 'bg-muted-foreground/40';
  return <span aria-label={t(state)} className={`inline-block h-2 w-2 shrink-0 rounded-full ${tone}`} />;
}

/** ROOMS-DM-MARKDOWN: a line renders as Markdown (GFM) — links open in a new tab; no raw HTML. */
function RoomLink({ href, children }: { href?: string; children?: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline">{children}</a>;
}
function RoomBody({ text }: { text: string }) {
  return (
    <div className="prose prose-sm max-w-none break-words text-[15px] leading-snug text-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-[13px] [&_ol]:my-1 [&_p]:my-0 [&_pre]:my-1 [&_pre]:rounded [&_pre]:bg-muted [&_pre]:p-2 [&_ul]:my-1">
      <ReactMarkdown remarkPlugins={MARKDOWN_REMARK_PLUGINS} components={{ a: RoomLink }}>{text}</ReactMarkdown>
    </div>
  );
}

function DecisionCard({ message, answer, onAnswer }: { message: RoomMessageView; answer?: RoomCardAnswerView; onAnswer?: (card: RoomMessageView, choice: string) => void }) {
  const t = useWords();
  const options = message.card?.options ?? [];
  const chosen = answer ? options.find((o) => o.key === answer.choice)?.label ?? answer.choice : null;
  return (
    <div className="mt-1 max-w-md rounded-md border border-border bg-card p-2" data-testid="room-card">
      <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{t('Decision')}{message.card?.decisionRef ? ` · ${message.card.decisionRef}` : ''}</div>
      {chosen ? (
        <p className="text-sm text-foreground">✓ {chosen} <span className="text-xs text-muted-foreground">— {answer?.byName ?? answer?.by.replace(/^human:/, '')}</span></p>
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
  onReact: (m: RoomMessageView, emoji: string) => void;
  onEdit: (m: RoomMessageView | null) => void;
  onSaveEdit: (m: RoomMessageView, body: string) => void;
  onDelete: (m: RoomMessageView) => void;
  onPin: (m: RoomMessageView, pinned: boolean) => void;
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
            <div className="sticky top-0 z-[1] my-2 flex items-center gap-2 px-4" role="separator">
              <div className="h-px flex-1 bg-border" />
              <span className="rounded-full border border-border bg-background px-3 py-0.5 text-xs font-medium text-foreground">{segment.day}</span>
              <div className="h-px flex-1 bg-border" />
            </div>
          ) : null}
          {segment.isNew ? (
            <div className="my-1 flex items-center gap-2 px-4" role="separator" aria-label={t('New messages')}>
              <div className="h-px flex-1 bg-destructive/60" />
              <span className="text-xs font-semibold text-destructive">{t('New')}</span>
            </div>
          ) : null}
          {groupRoomMessages(segment.messages).map((group) => {
            const head = group.messages[0]!;
            if (head.fromKind === 'server') {
              return group.messages.map((m) => <div key={m.id} className="px-4 py-0.5 text-xs text-muted-foreground">{m.body}</div>);
            }
            const label = senderLabel(head, catalog);
            return group.messages.map((m, i) => {
              const chips = reactionChips(m.reactions, me, nameOf);
              const own = !!me && m.from === me && !m.deleted;
              const pinned = props.pins?.includes(m.id);
              const mentionsMe = !!me && (m.to ?? []).includes(me);
              return (
                <div key={m.id} data-testid="room-message"
                  className={`group/msg relative flex gap-2 px-4 hover:bg-muted/50 ${i === 0 ? 'mt-1.5 pt-1' : ''} ${mentionsMe ? 'border-l-2 border-amber-500 bg-amber-500/10' : ''} ${pinned ? 'bg-primary/5' : ''}`}>
                  <div className="w-9 shrink-0">
                    {i === 0 ? <Avatar label={label} agent={head.fromKind === 'agent'} /> : (
                      <span className="hidden pt-0.5 text-[10px] text-muted-foreground group-hover/msg:block">{timeLabel(m.at, korean ? 'ko-KR' : undefined)}</span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1 pb-0.5">
                    {i === 0 ? (
                      <div className="flex items-baseline gap-2">
                        <span className="text-sm font-bold text-foreground">{label}</span>
                        {head.fromKind === 'agent' ? <span className="rounded bg-primary/10 px-1 text-[10px] font-medium uppercase text-primary">{t('Agent')}</span> : null}
                        <span className="text-xs text-muted-foreground">{timeLabel(head.at, korean ? 'ko-KR' : undefined)}</span>
                      </div>
                    ) : null}
                    {pinned ? <div className="text-[10px] font-medium text-primary">{t('📌 Pinned')}</div> : null}
                    {props.editing === m.id ? (
                      <EditBox message={m} onSave={(body) => props.onSaveEdit(m, body)} onCancel={() => props.onEdit(null)} />
                    ) : m.deleted ? (
                      <p className="text-sm italic text-muted-foreground">{t('This message was deleted.')}</p>
                    ) : (
                      <div>
                        <RoomBody text={m.body} />
                        {m.editedAt ? <span className="text-[10px] text-muted-foreground">{t('(edited)')}</span> : null}
                      </div>
                    )}
                    {m.card && !m.deleted ? <DecisionCard message={m} answer={props.cards?.[m.id]} onAnswer={props.onAnswer} /> : null}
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
              );
            });
          })}
        </li>
      ))}
    </ol>
  );
}

function Composer({ room, catalog, me, placeholder, onSend, onArrowUpEmpty, onEscape }: {
  room: RoomSummaryView;
  catalog: RoomInviteCatalog | null;
  me?: string;
  placeholder: string;
  onSend: (body: string, to: readonly string[]) => Promise<void>;
  onArrowUpEmpty?: () => void;
  onEscape?: () => void;
}) {
  const t = useWords();
  const [text, setText] = useState('');
  const [to, setTo] = useState<readonly string[]>([]);
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const query = mentionQuery(text, caret);
  const candidates = query ? mentionCandidates(query.query, room, catalog, me).slice(0, 8) : [];
  const names = useMemo(() => new Map(room.members.map((m) => [m.address, m.name ?? m.address] as const)), [room.members]);

  const choose = (candidate: MentionCandidate) => {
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
      await onSend(body, keepNamed(text, to, names));
      setText('');
      setTo([]);
    } finally { setBusy(false); }
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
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
        <ul role="listbox" aria-label={t('Mention')} className="absolute bottom-full left-0 mb-1 w-80 overflow-hidden rounded-md border border-border bg-popover text-sm shadow-md">
          {candidates.map((c, i) => (
            <li key={c.address} role="option" aria-selected={i === pick}>
              <button type="button" onMouseDown={(e) => { e.preventDefault(); choose(c); }} className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${i === pick ? 'bg-muted' : ''}`}>
                {c.kind === 'broadcast' ? <span className="flex h-9 w-9 items-center justify-center rounded-md bg-muted text-xs">@</span> : <Avatar label={c.label} agent={c.kind === 'agent'} />}
                <span className="flex-1 truncate">{c.kind === 'broadcast' ? `@${c.label}` : c.label}</span>
                <span className="text-xs text-muted-foreground">
                  {c.kind === 'broadcast' ? (c.label === 'here' ? t('Notify everyone here') : t('Notify the whole room')) : c.kind === 'agent' ? (c.invited ? t('Agent') : t('Not invited')) : t('Member')}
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
        className="block w-full resize-none bg-transparent px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground" />
      <div className="flex items-center justify-between px-2 pb-1.5">
        <span className="text-[11px] text-muted-foreground">{t('@ mention · ↑ edit last · Shift+Enter new line')}</span>
        <button type="submit" disabled={busy || !text.trim()} className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground disabled:opacity-40">{t('Send')}</button>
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
                {(r.unread ?? 0) > 0 ? <span className="rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">{r.unread}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export default function RoomsPage() {
  const t = useWords();
  const korean = useKorean();
  const { client } = useDaemon();
  const [pushId, setPushId] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [home, setHome] = useState<RoomsHome | null>(null);
  const [catalog, setCatalog] = useState<RoomInviteCatalog | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'offline'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<RoomMessageView[]>([]);
  const [working, setWorking] = useState<readonly string[]>([]);
  const [threadRoot, setThreadRoot] = useState<RoomMessageView | null>(null);
  const [cards, setCards] = useState<Record<string, RoomCardAnswerView>>({});
  const [newFrom, setNewFrom] = useState<number | undefined>(undefined);
  const [editing, setEditing] = useState<string | null>(null);
  const [switcher, setSwitcher] = useState(false);
  const [topicEdit, setTopicEdit] = useState<string | null>(null);
  const [showPins, setShowPins] = useState(false);
  const messagesRef = useRef<RoomMessageView[]>([]);
  messagesRef.current = messages;
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSpace, setNewSpace] = useState('');
  const [inviting, setInviting] = useState(false);
  const [inviteValue, setInviteValue] = useState('');
  const [dmPicker, setDmPicker] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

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
        setCatalog(c);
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

  // One room open: first page, then a long-poll loop for new lines AND changes (reactions · edits · deletions).
  useEffect(() => {
    if (!activeId) return;
    let alive = true;
    const reads = trackVisibleRoomReads(document, (seq) => {
      void roomsApi.markRead(client, activeId, seq).then(() => alive ? refreshHome() : undefined).catch(() => undefined);
    });
    setMessages([]);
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
        let after = first.messages.at(-1)?.seq ?? first.lastSeq;
        let rev = first.rev ?? 0;
        reads.observe(after);
        while (alive) {
          const page = await roomsApi.messages(client, activeId, after, WAIT_MS, undefined, rev);
          if (!alive) return;
          setWorking(page.working);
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

  useEffect(() => { bottomRef.current?.scrollIntoView({ block: 'end' }); }, [messages.length]);

  const mainLine = messages.filter((m) => !m.thread);
  const replyCounts = useMemo(() => threadReplyCounts(messages), [messages]);
  const threadMessages = threadRoot ? messages.filter((m) => m.id === threadRoot.id || m.thread === threadRoot.id) : [];
  const me = home?.me.address;
  const nameOf = useCallback((address: string): string => {
    if (address === me) return t('You');
    const member = room?.members.find((m) => m.address === address);
    if (member) return member.name ?? address;
    return catalog?.agents.find((a) => a.address === address)?.label ?? address.replace(/^human:/, '');
  }, [me, room, catalog, t]);
  const label = (a: string) => catalog?.agents.find((c) => c.address === a)?.label ?? a;

  const guard = async (work: () => Promise<unknown>) => { setError(null); try { await work(); } catch (e) { setError(roomsErrorText(e)); } };
  const send = (body: string, to: readonly string[], replyTo?: string) => guard(async () => {
    if (!room) return;
    const posted = await roomsApi.post(client, room.id, body, to, replyTo);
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
    const res = await roomsApi.answerCard(client, room.id, card.id, choice);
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
    });
  };
  const invite = (agent: string) => guard(async () => {
    if (!room || !agent.trim()) return;
    await roomsApi.invite(client, room.id, agent.trim());
    await refreshHome();
    setInviting(false);
    setInviteValue('');
  });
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
    catalog, me, nameOf, cards, editing, onAnswer: answerCard, onReact: react,
    onEdit: (m: RoomMessageView | null) => setEditing(m?.id ?? null), onSaveEdit: saveEdit, onDelete: remove, onPin: pin,
    pins: room?.pins,
  };

  const spaceName = (id: string) => home?.spaces.find((s) => s.id === id)?.name ?? id;
  const roomsBySpace = (home?.spaces ?? []).map((space) => ({ space, rooms: (home?.rooms ?? []).filter((r) => r.space === space.id && !r.dm) }));
  const dms = (home?.rooms ?? []).filter((r) => r.dm);
  const dmTargets = [
    ...(catalog?.agents ?? []).map((a) => ({ address: a.address, label: a.label, agent: true })),
    ...Object.values(home?.people ?? {}).flat().filter((p, i, all) => all.findIndex((q) => q.address === p.address) === i).map((p) => ({ address: p.address, label: p.name ?? p.address, agent: false })),
  ];
  const pinned = (room?.pins ?? []).map((id) => messages.find((m) => m.id === id)).filter((m): m is RoomMessageView => !!m);

  if (state === 'loading') return <div className="p-6 text-sm text-muted-foreground">{t('Loading rooms…')}</div>;
  if (state === 'offline') return <div className="p-6 text-sm text-muted-foreground">{t('Rooms are not available on this daemon.')} {error ? (korean ? (t(error) === error && !/[가-힣]/.test(error) ? t('Something went wrong.') : t(error)) : error) : null}</div>;

  return (
    <div className="flex h-full min-h-0 bg-background text-foreground" data-testid="rooms-page">
      {switcher ? <QuickSwitcher rooms={home?.rooms ?? []} onPick={(id) => { setActiveId(id); setSwitcher(false); }} onClose={() => setSwitcher(false)} /> : null}
      {/* Channels */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-sidebar text-sidebar-foreground">
        <div className="flex items-center justify-between px-3 pb-2 pt-3">
          <h1 className="text-[15px] font-bold">{t('Rooms')}</h1>
          <button type="button" onClick={() => setCreating((v) => !v)} className="rounded px-1.5 text-lg leading-none text-muted-foreground hover:bg-sidebar-accent" aria-label={t('New room')}>+</button>
        </div>
        <button type="button" disabled={pushBusy || !pushKey} onClick={() => void togglePush()} className="mx-3 mb-2 rounded border border-sidebar-border px-2 py-1 text-xs">{pushId ? t('Disable room notifications') : t('Enable room notifications')}</button>
        {pushError ? <p role="alert" className="mx-3 mb-2 text-xs text-red-500">{korean ? (t(pushError) === pushError ? t('Something went wrong.') : t(pushError)) : pushError}</p> : null}
        <button type="button" onClick={() => setSwitcher(true)} className="mx-3 mb-2 flex items-center justify-between rounded-md border border-sidebar-border bg-background px-2 py-1 text-xs text-muted-foreground">
          <span>{t('Jump to…')}</span><kbd className="rounded border border-border px-1 text-[10px]">⌘K</kbd>
        </button>
        {creating ? (
          <form onSubmit={createRoom} className="mx-3 mb-3 space-y-2 rounded-md border border-border bg-background p-2">
            <input autoFocus value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder={t('Room name')} aria-label={t('Room name')} className="w-full rounded border border-border bg-background px-2 py-1 text-sm" />
            <select value={newSpace} onChange={(e) => setNewSpace(e.target.value)} aria-label={t('Space')} className="w-full rounded border border-border bg-background px-2 py-1 text-sm">
              {home?.spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <button type="submit" className="w-full rounded bg-primary py-1 text-xs font-medium text-primary-foreground">{t('Create room')}</button>
          </form>
        ) : null}
        <nav className="min-h-0 flex-1 overflow-y-auto pb-3" aria-label={t('Rooms')}>
          {roomsBySpace.map(({ space, rooms }) => (
            <div key={space.id} className="mb-3">
              <div className="px-3 pb-1 text-xs font-medium text-muted-foreground">{space.name}</div>
              {rooms.length === 0 ? <div className="px-3 text-xs text-muted-foreground">{t('No rooms yet')}</div> : null}
              <ul>
                {rooms.map((r) => {
                  const unread = r.id !== activeId && (r.unread ?? 0) > 0;
                  return (
                    <li key={r.id}>
                      <button type="button" onClick={() => setActiveId(r.id)} aria-current={r.id === activeId ? 'page' : undefined}
                        className={`mx-2 flex w-[calc(100%-1rem)] items-center gap-1.5 rounded-md px-2 py-[3px] text-left text-[15px] ${r.id === activeId ? 'bg-primary text-primary-foreground' : 'hover:bg-sidebar-accent'} ${unread ? 'font-bold text-foreground' : r.id === activeId ? '' : 'text-muted-foreground'}`}>
                        <span aria-hidden className="opacity-70">#</span>
                        <span className="flex-1 truncate">{r.title}</span>
                        {unread ? <span className="rounded-full bg-destructive px-1.5 text-[10px] font-semibold text-background">{r.unread}</span> : null}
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
                      {target.agent ? <span className="text-[10px] uppercase text-muted-foreground">{t('agent')}</span> : null}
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
                    <button type="button" onClick={() => setActiveId(r.id)} aria-current={r.id === activeId ? 'page' : undefined}
                      className={`mx-2 flex w-[calc(100%-1rem)] items-center gap-2 rounded-md px-2 py-[3px] text-left text-[15px] ${r.id === activeId ? 'bg-primary text-primary-foreground' : 'hover:bg-sidebar-accent'} ${unread ? 'font-bold text-foreground' : r.id === activeId ? '' : 'text-muted-foreground'}`}>
                      <PresenceDot state={peer && working.includes(peer) ? 'working' : peer && !peer.startsWith('human:') ? 'online' : 'idle'} />
                      <span className="flex-1 truncate">{r.title}</span>
                      {unread ? <span className="rounded-full bg-destructive px-1.5 text-[10px] font-semibold text-background">{r.unread}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          {room ? (
            <div className="mt-2">
              <div className="px-3 pb-1 text-xs font-medium text-muted-foreground">{t('People & agents')}</div>
              <ul>
                {room.members.map((m) => (
                  <li key={m.address} className="flex items-center gap-2 px-4 py-0.5 text-sm text-muted-foreground">
                    <PresenceDot state={m.address === me ? 'online' : 'idle'} />
                    <span className="truncate">{m.name ?? m.address}{m.address === me ? t(' (you)') : ''}</span>
                  </li>
                ))}
                {room.agents.map((a) => (
                  <li key={a} className="flex items-center gap-2 px-4 py-0.5 text-sm text-muted-foreground">
                    <PresenceDot state={working.includes(a) ? 'working' : 'online'} />
                    <span className="truncate">{label(a)}</span>
                    <span className="text-[10px] uppercase">{t('agent')}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </nav>
      </aside>

      {/* Room */}
      <section className="flex min-w-0 flex-1 flex-col">
        {room ? (
          <>
            <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-2">
              <h2 className="text-[17px] font-bold">{room.dm ? room.title : `# ${room.title}`}</h2>
              <span className="text-xs text-muted-foreground">{spaceName(room.space)}</span>
              {topicEdit !== null ? (
                <form onSubmit={(e) => { e.preventDefault(); void saveTopic(topicEdit); }} className="flex min-w-0 flex-1 gap-1">
                  <input autoFocus value={topicEdit} onChange={(e) => setTopicEdit(e.target.value)} aria-label={t('Topic')} placeholder={t('Add a topic')}
                    onKeyDown={(e) => { if (e.key === 'Escape') setTopicEdit(null); }}
                    className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-0.5 text-xs" />
                </form>
              ) : (
                <button type="button" onClick={() => setTopicEdit(room.topic ?? '')} className="min-w-0 max-w-md truncate text-left text-xs text-muted-foreground hover:text-foreground" title={t('Edit topic')}>
                  {room.topic || t('Add a topic')}
                </button>
              )}
              <div className="ml-auto flex flex-wrap items-center gap-1" data-testid="room-chips">
                <div className="relative">
                  <button type="button" onClick={() => setShowPins((v) => !v)} className="rounded-md border border-border px-2 py-0.5 text-xs hover:bg-muted" aria-label={t('Pinned messages')}>📌 {room.pins?.length ?? 0}</button>
                  {showPins ? (
                    <div className="absolute right-0 z-10 mt-1 w-80 rounded-md border border-border bg-popover p-2 shadow-md">
                      {pinned.length === 0 ? <p className="text-xs text-muted-foreground">{t('Nothing pinned yet — pin a message from its ⋯ menu.')}</p> : pinned.map((m) => (
                        <div key={m.id} className="border-b border-border py-1 text-sm last:border-0">
                          <span className="font-semibold">{senderLabel(m, catalog)}</span> <span className="text-muted-foreground">{m.body.slice(0, 120)}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
                {room.members.map((m) => (
                  <span key={m.address} className="rounded-full border border-border px-2 py-0.5 text-xs">{m.name ?? m.address}</span>
                ))}
                {room.agents.map((a) => (
                  <span key={a} className="flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 px-2 py-0.5 text-xs text-primary">
                    <PresenceDot state={working.includes(a) ? 'working' : 'online'} />{label(a)}
                  </span>
                ))}
                <div className="relative">
                  <button type="button" onClick={() => setInviting((v) => !v)} className="rounded-md border border-border px-2 py-0.5 text-xs font-medium hover:bg-muted">{t('Invite agent')}</button>
                  {inviting ? (
                    <div className="absolute right-0 z-10 mt-1 w-64 space-y-1 rounded-md border border-border bg-popover p-2 shadow-md">
                      {catalog?.agents.filter((a) => !room.agents.includes(a.address)).map((a) => (
                        <button key={a.address} type="button" onClick={() => void invite(a.address)} className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-sm hover:bg-muted">
                          <span>{a.label}</span><span className="text-xs text-muted-foreground">@{a.address.replace(/^agent:/, '')}</span>
                        </button>
                      ))}
                      <form onSubmit={(e) => { e.preventDefault(); void invite(inviteValue); }} className="flex gap-1 pt-1">
                        <input value={inviteValue} onChange={(e) => setInviteValue(e.target.value)} placeholder={t('elan:name · seat:ID · hand:ID')} aria-label={t('Agent address')} className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs" />
                        <button type="submit" className="rounded bg-primary px-2 text-xs text-primary-foreground">{t('Invite')}</button>
                      </form>
                    </div>
                  ) : null}
                </div>
              </div>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto py-2">
              {mainLine.length === 0 ? (
                <div className="px-4 py-6">
                  <p className="text-lg font-bold">{t('This is the very beginning of # {room}', { room: room.title })}</p>
                  <p className="text-sm text-muted-foreground">{t("Invite an agent and mention it with @ to ask it something. React with 👍 to accept an agent's answer, 👀 to have it look again, ❌ to redo.")}</p>
                </div>
              ) : (
                <Timeline {...timelineProps} messages={mainLine} newFrom={newFrom} onThread={setThreadRoot} replyCounts={replyCounts} />
              )}
              <div ref={bottomRef} />
            </div>
            {error ? <p className="px-4 pb-1 text-xs text-destructive" role="alert">{korean ? (t(error) === error && !/[가-힣]/.test(error) ? t('Something went wrong.') : t(error)) : error}</p> : null}
            <div className="px-4 pb-3">
              <p className="h-4 px-1 text-xs text-muted-foreground" data-testid="room-working" aria-live="polite">
                {working.length ? t(working.length === 1 ? '{names} is working…' : '{names} are working…', { names: working.map(label).join(', ') }) : ''}
              </p>
              <Composer room={room} catalog={catalog} me={me} placeholder={room.dm ? t('Message {room}', { room: room.title }) : t('Message # {room}', { room: room.title })} onSend={(body, to) => send(body, to)}
                onArrowUpEmpty={() => { const last = lastOwnMessage(mainLine, me); if (last) setEditing(last.id); }}
                onEscape={markAllRead} />
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center" data-testid="rooms-empty">
            <h2 className="text-lg font-semibold text-foreground">{t('Create your first room and invite an agent')}</h2>
            <p className="max-w-md text-sm text-muted-foreground">
              {t('A room is a channel for you, your team and your agents. Invite @codex, @claude or an Elan, mention them with @, and they answer in the thread.')}
            </p>
            <button type="button" onClick={() => { setCreating(true); setNewTitle((t) => t || 'general'); }} className="rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground">
              {t('Create a room')}
            </button>
          </div>
        )}
      </section>

      {/* Thread */}
      {room && threadRoot ? (
        <aside className="flex w-96 shrink-0 flex-col border-l border-border" aria-label={t('Thread')}>
          <div className="flex items-center justify-between border-b border-border px-4 py-2">
            <h3 className="text-[15px] font-bold">{t('Thread')} <span className="text-xs font-normal text-muted-foreground">{room.dm ? room.title : `# ${room.title}`}</span></h3>
            <button type="button" onClick={() => setThreadRoot(null)} aria-label={t('Close thread')} className="text-muted-foreground hover:text-foreground">×</button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto py-2">
            <Timeline {...timelineProps} messages={threadMessages} />
          </div>
          <div className="px-3 pb-3">
            <Composer room={room} catalog={catalog} me={me} placeholder={t('Reply…')} onSend={(body, to) => send(body, to, threadMessages.at(-1)?.id ?? threadRoot.id)} />
          </div>
        </aside>
      ) : null}
    </div>
  );
}
