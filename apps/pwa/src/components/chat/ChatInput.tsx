'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { oneBox, browserSources, composingEnter, type OneBoxRow } from '../../../../../src/one-box';
import { chatCommandSource, chatPages, chatPageSource, type ChatPage } from '../../../../../src/one-box/chat';
import { loadOneBoxSources, runNativeOneBox, EMPTY_BROWSER_SOURCES } from '@/lib/one-box-native';
import { PageRefused, readPickedPages, SIDE_CHAT_POLICY, type SentAlong } from '@/lib/side-chat-pages';
import Link from 'next/link';
import { ArrowUp, AtSign, Crop, PenLine, Plus, Send, Paperclip, X, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { KoreanDictation } from './KoreanDictation';
import { LookButton } from '@/components/look/LookButton';
import { expandSnippet, moveOffered, snippetAt, stampOf, type SharedText } from './ChatSnippets';
import { QuickTextAsk, QuickTextMove } from './QuickTextLines';
import { HandOutButton } from '@/components/saved/HandOutButton';
import { isMetaCommand, META_COMMANDS } from '@/lib/chat-runtime';
import { SHARE_PREFILL_EVENT, takeSharePrefill } from '@/lib/share-prefill';
import { usePhoneLook } from '@/lib/phone-look';
import { botAbout, botCallName } from '@/lib/bot-called';
import { noLiveLine } from '@/lib/hq-outside';
import { hqOutsideNow } from '@/lib/hq-outside-rules';
import { useKorean, useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';
import { FileAttachButton } from '@/components/terminal/FileAttachButton';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import type { PersonaWireEntry } from '@/nexus/client';
import type { AttachmentMeta } from '@/lib/upload-attachment';
import { PicturesWaiting } from './PicturesWaiting';
import {
  clearSnapshot,
  saveSnapshot,
  snapshotKey,
} from '@/lib/snapshot';
import { draftAtFirst, leaveDraft, openDraft } from '@/lib/chat-draft';
import { useDraftFollows } from '@/lib/use-draft-follows';
import { DraftFromElsewhere } from './DraftFromElsewhere';
import type { AcpConnection, SeatSummary } from '@/lib/daemon-client';
import { debugLog } from '@/lib/debug';
import { randomId } from '@/lib/random-id';
import { createBrowserVoiceRouter } from '@/lib/browser-voice-command';
import { rememberSpoken } from '@/voice/spoken-answers';
import { useIsDesktopApp } from './use-stage-link';
import { parseFillRequest, parseNotepadRequest, parseScreenCommand, submitDictatedScreenTask, type ScreenChatGate } from '@/lib/chat-screen-gate';
import { calledBot, calledSo, firstCalled } from '@/lib/bot-called';
import { recognizeSteeringWords } from '../../../../../src/rtcu/multi-os/steer-words';

const INPUT_PERSIST_DEBOUNCE_MS = 300;
const EMPTY_ATTACHMENTS: AttachmentMeta[] = [];
const SEAT_ASK_CLIENT_KEY = 'elanous.seat-ask.client';
let seatAskClientFallback: string | null = null;

const REPLY_REFRESH_MS = 10_000;
type MailThread = { seats: SeatSummary[]; items: Array<{ id: number; from: string; to: string; body: string }> };

function seatAskClientIdForBrowser(): string {
  let id: string | null = null;
  try { id = window.sessionStorage.getItem(SEAT_ASK_CLIENT_KEY); } catch { /* cookie fallback */ }
  try {
    // 출처: #39459 — cookie 회복 경로도 폴백(지속본)을 읽어 교체하지 않는다. OP #123699 —
    // 수리 폴백 rand 는 64bit hex 16자(⊆ base36 ≤16자)라 레거시와 같은 정책으로 그대로 읽는다.
    id ??= /(?:^|; )elanous\.seat-ask\.client=((?:[a-f0-9-]{36}|s-[0-9a-z]{1,16}-[0-9a-z]{1,16}))(?:;|$)/i.exec(document.cookie)?.[1] ?? null;
  } catch { /* keep the in-memory identifier for remounts */ }
  // 출처: #39459 — crypto.randomUUID 는 secure context 전용; http 랜 원점 폴백(randomId).
  id ??= seatAskClientFallback ?? randomId();
  seatAskClientFallback = id;
  try { window.sessionStorage.setItem(SEAT_ASK_CLIENT_KEY, id); } catch { /* cookie fallback */ }
  try { document.cookie = `${SEAT_ASK_CLIENT_KEY}=${id}; Path=/; SameSite=Lax; Max-Age=2592000`; } catch { /* remount still uses memory */ }
  return id;
}

// PWA Phase 1·E+H (RESEARCH-ios-companion-tui-parity-2026-05-17 · Phase 1b)
// — TUI src/chat/input-edit-key.ts:36-48 의 PWA 등가. localStorage 에
// cross-session promptHistory persist. iOS @AppStorage("ios.chat.
// promptHistory.v1") 와 sibling — 본 키는 별 namespace (per-surface
// browsing context).
const PROMPT_HISTORY_KEY = 'elanous.pwa.chat.promptHistory.v1';
const PROMPT_HISTORY_CAP = 50;

function loadPromptHistory(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PROMPT_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string');
  } catch {
    return [];
  }
}

function savePromptHistory(history: readonly string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PROMPT_HISTORY_KEY, JSON.stringify(history));
  } catch { /* swallow — quota or disabled */ }
}

/** 슬래시 메뉴가 열린 채 Enter — 친 글이 명령 이름과 «정확히» 같으면 바로 실행(`:name` 전송),
 *  아니면 지금처럼 고른 항목으로 완성(`:name ` 을 입력창에). 2026-09-27 시나리오 러너 C2b:
 *  `/help` ⊕ Enter 가 입력창만 `:help ` 로 바꾸고 아무것도 안 보냈다. */
export function slashEnterAction(
  query: string,
  filtered: readonly { name: string }[],
  selectedIndex: number,
): { kind: 'run'; line: string } | { kind: 'complete'; value: string } | null {
  const exact = filtered.find((c) => c.name.toLowerCase() === query.trim().toLowerCase());
  if (exact) return { kind: 'run', line: `:${exact.name}` };
  const picked = filtered[Math.min(Math.max(selectedIndex, 0), filtered.length - 1)];
  return picked ? { kind: 'complete', value: `:${picked.name} ` } : null;
}

/** Detect trailing `/<query>` for the slash menu. Returns the prefix or
 *  null when inactive. Active only when input begins with `/` and contains
 *  no second slash (a filesystem path stays ordinary text). */
function detectSlashQuery(value: string): string | null {
  if (!value.startsWith('/')) return null;
  if (/[\r\n]/.test(value) || value.slice(1).includes('/')) return null;
  return value.slice(1);
}

// PWA Phase 2·A+B (RESEARCH §1.1·A/B) — iOS PR #2807 + #2808 의 PWA 등가.
// daemon-side `elanous/fs/list` + `elanous/skills/list` ACP method 통해 fetch.

export interface FsPickerEntry {
  name: string;
  isDir: boolean;
  relPath: string;
}

export interface SkillPickerEntry {
  name: string;
  description: string;
}

/** Detect trailing `@<query>` or `$<query>` token. trigger char 가 word 의
 *  시작 위치 (string 시작 또는 whitespace 뒤) + no whitespace following. */
function detectTrailingToken(value: string, trigger: '@' | '$'): string | null {
  const idx = value.lastIndexOf(trigger);
  if (idx < 0) return null;
  const after = value.slice(idx + 1);
  if (/[\s]/.test(after)) return null;
  if (idx > 0) {
    const before = value[idx - 1];
    if (!/\s/.test(before)) return null;
  }
  return after;
}

interface Props {
  onSubmit: (text: string, personaId?: string, along?: SentAlong) => void;
  /** The bot this conversation belongs to; none: Elanous. */
  talksTo?: string;
  /** This chat takes picked browser pages along (`along.pages`). Without it «@» offers none. */
  takesPages?: boolean;
  canSubmitBot?: () => boolean;
  disabled?: boolean;
  /** More buttons beside attach and dictation. */
  tools?: ReactNode;
  /** WT-N-1b/2b — pending attachment queue rendered as removable chips
   *  above the textarea. Source of truth lives in ChatLayout so submit
   *  can drain the queue atomically with the user text. */
  attachments?: AttachmentMeta[];
  onAttached?: (entries: AttachmentMeta[]) => void;
  /** Picked files, sent up by the chat itself. */
  onPicked?: (files: File[]) => void;
  /** A file is still on its way or did not arrive: the chat holds a message back until that is settled. */
  uploading?: boolean;
  onRemoveAttachment?: (id: string) => void;
  /** CHAT-DRAWING — opens the drawing sheet: empty, or on a picture that waits. Not given where nothing can draw. */
  onDraw?: (on?: AttachmentMeta) => void;
  /** A part of the window is taken and opened for drawing. Not given where nothing can be taken. */
  onArea?: () => void;
  onUndraw?: (id: string) => void;
  onEarlier?: (id: string) => void;
  /** Grows when the drawing itself was sent off: what stands in the box goes with it. */
  sendNow?: number;
  /** Bare webchat: picked files are read in the browser instead of uploaded. */
  onLocalFiles?: (files: File[]) => void;
  /** PWA Phase 2·A — `@` file picker fetcher. parent (ChatLayout) 가
   *  AcpConnection.send('elanous/fs/list', ...) 으로 wire. nil 시 file picker
   *  disabled. */
  onListFiles?: (query: string) => Promise<{ cwd: string; entries: FsPickerEntry[] }>;
  /** PWA Phase 2·B — `$` skill picker fetcher. parent (ChatLayout) 가
   *  AcpConnection.send('elanous/skills/list', ...) 으로 wire. */
  onListSkills?: (query: string) => Promise<{ entries: SkillPickerEntry[] }>;
  /** New shared text from the parent after mount. The id distinguishes repeat actions. */
  prefill?: { text: string; id: number; replace?: boolean; restore?: boolean; /** These words are sent now: the box gives them back, and keeps any others. */ takeBack?: boolean };
  /**
   * DEMO-1121-WEBCHAT-LONG-TEXT — 이 composer 의 챗 턴 응답이 지금 스트리밍 중인가.
   * 주어지면 그 값이 표시를 지배한다(ChatLayout·TerminalChatDock 은 pending 을 전달).
   * 생략 시 제출 직후 자체 락(다음 편집 시작으로 해제)이 폴백으로 표시된다.
   */
  responseActive?: boolean;
  /** The row above already says that an answer is being written; what is typed now is sent after it. */
  writing?: boolean;
  /** RTCU-CHAT-VOICE-SCREEN — the host's gate for `:screen <App>: <task>` background runs (disclosure · consent · Esc twice). */
  screenGate?: ScreenChatGate;
  /** Most recent conversational text, if it can be referred to unambiguously. */
  notepadContext?: string;
  /** Optional native live-voice path. It owns consent before opening a microphone. */
  liveVoice?: { start(): Promise<{ microphone: boolean }> };
}

function fmtKB(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Build a fully-qualified download URL for an attachment served by
 *  the daemon. Mirrors TerminalControls.downloadHref — bearer auth is
 *  promoted to a `?auth=…` query param since `<img src>` can't carry
 *  custom headers. */
function attachmentSrc(downloadUrl: string, baseUrl?: string, token?: string): string {
  if (!downloadUrl) return '';
  const base = baseUrl ?? '';
  const sep = downloadUrl.includes('?') ? '&' : '?';
  const auth = token ? `${sep}auth=${encodeURIComponent(token)}` : '';
  return `${base}${downloadUrl}${auth}`;
}

// DEMO-1121-WEBCHAT-LONG-TEXT — composer 폴드 임계(자). 이보다 긴 붙여넣기
// (강의 노트 정본 1,513자 포함)는 textarea 를 compact 로 유지하고 프리뷰를 접는다.
const COMPOSER_FOLD_CHAR_THRESHOLD = 1000;
const ROW_BUTTON = 'mb-1.5 flex h-11 shrink-0 items-center justify-center rounded-full disabled:opacity-50 [&_svg]:size-6';
/** Who gets the message, inside the box. A phone gets 16 px letters and a 44 px target. */
const TO_CHIP = 'inline-flex min-h-11 max-w-full items-center gap-1 rounded-full bg-accent px-3 text-lg text-accent-foreground sm:min-h-7 sm:px-2.5 sm:text-[13px]';

/** Says where the words in the box came from. In the phone app they come from a button just pressed, and the note would lie over the box. */
function sayShared(t: (text: string) => string): void {
  if (!document.documentElement?.hasAttribute?.('data-phone-app')) toast.success(`📥 ${t('Received a share. Check it, then send.')}`);
}

export function ChatInput({
  onSubmit,
  talksTo,
  takesPages = false,
  canSubmitBot,
  disabled,
  tools,
  attachments = EMPTY_ATTACHMENTS,
  onAttached,
  onPicked,
  uploading = false,
  onRemoveAttachment,
  onDraw,
  onArea,
  onUndraw,
  onEarlier,
  sendNow = 0,
  onLocalFiles,
  onListFiles,
  onListSkills,
  prefill,
  responseActive,
  writing = false,
  screenGate,
  notepadContext,
  liveVoice,
}: Props) {
  const t = useWords();
  const korean = useKorean();
  const phone = usePhoneLook();
  const field = useRef<HTMLTextAreaElement | null>(null);
  const [more, setMore] = useState(false);
  // True while the draft holds dictated text (on-device recognition first); a manual edit does not clear it.
  const voiceDraftRef = useRef(false);
  const desktop = useIsDesktopApp();
  const voiceRouter = useRef(createBrowserVoiceRouter(line => {
    debugLog('voice.browser', { action: 'expand' });
    // The desktop's existing browser-widget transport.
    console.info(line);
  }));
  const { client, config, sessionId } = useDaemon();
  const nexus = useOptionalNexusClient();
  const [bots, setBots] = useState<PersonaWireEntry[]>([]);
  /** Why the list of bots is empty. Said only to somebody who pressed the button: a typed «@» may mean a file. */
  const [noBots, setNoBots] = useState('');
  /** The name a line was sent with when no bot has it. */
  const [noBotCalled, setNoBotCalled] = useState('');
  const [botsCalled, setBotsCalled] = useState(false);
  const [selectedBot, setSelectedBot] = useState<PersonaWireEntry | null>(null);
  const [botPending, setBotPending] = useState(false);
  const selectedBotRef = useRef(selectedBot);
  selectedBotRef.current = selectedBot;
  const canSubmitBotRef = useRef(canSubmitBot);
  canSubmitBotRef.current = canSubmitBot;
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const localFilesOnly = !!onLocalFiles;
  const [seats, setSeats] = useState<SeatSummary[]>([]);
  const [recipientId, setRecipientId] = useState('');
  const [mail, setMail] = useState<MailThread['items']>([]);
  const mailConnection = useRef<AcpConnection | null>(null);
  const [seatAskMessages, setSeatAskMessages] = useState<Array<{ id: string; text: string }>>([]);
  const seatAskClientId = useRef<string | null>(null);
  if (!seatAskClientId.current && typeof window !== 'undefined') seatAskClientId.current = seatAskClientIdForBrowser();
  useEffect(() => {
    if (typeof client?.listSeatAskAnswers !== 'function') return () => {};
    let active = true;
    if (!seatAskClientId.current) return () => { active = false; };
    let fetching = false;
    try {
      const saved = JSON.parse(window.sessionStorage.getItem('elanous.seat-ask.messages') ?? '[]') as Array<{ id: string; text: string }>;
      if (saved.length) setSeatAskMessages((previous) => [...previous.filter(({ id }) => !saved.some((item) => item.id === id)), ...saved]);
    } catch { /* browsing without session storage still permits server polling */ }
    const refresh = async () => {
      if (fetching) return;
      fetching = true;
      try {
        const { items } = await client.listSeatAskAnswers(seatAskClientId.current!);
        if (!active || !items.length) return;
        const incoming = items.map(({ id, text }) => ({ id, text }));
        setSeatAskMessages((previous) => [...previous, ...incoming.filter(({ id }) => !previous.some((entry) => entry.id === id))]);
        // Do not ACK unless the answer survives a remount; without storage, server polling retains it.
        try {
          const previous = JSON.parse(window.sessionStorage.getItem('elanous.seat-ask.messages') ?? '[]') as Array<{ id: string; text: string }>;
          const next = [...previous, ...incoming.filter(({ id }) => !previous.some((entry) => entry.id === id))];
          window.sessionStorage.setItem('elanous.seat-ask.messages', JSON.stringify(next));
          if (active) await client.acknowledgeSeatAskAnswers(seatAskClientId.current!, items.map(({ id }) => id));
        } catch { /* answer remains displayed and available on the server */ }
      } catch { /* retry on the next poll */ }
      finally { fetching = false; }
    };
    const timer = setInterval(refresh, REPLY_REFRESH_MS);
    refresh();
    return () => { active = false; clearInterval(timer); };
  }, [client]);
  const [seatError, setSeatError] = useState('');
  /** The words an Enter found nothing for; the line about it goes as soon as they change. */
  const [foundNothing, setFoundNothing] = useState('');
  const [seatPending, setSeatPending] = useState(false);
  useEffect(() => {
    setSeats([]); setRecipientId(''); setMail([]); setSeatPending(false); setSeatError('');
    if (!sessionId || localFilesOnly || !config.baseUrl || !client?.connectAcp || noLiveLine()) return;
    let acp: AcpConnection;
    try { acp = client.connectAcp({ sessionId }); } catch { return; }
    let active = true;
    let fetching = false;
    const refresh = async () => {
      if (fetching) return;
      fetching = true;
      try {
        if (await acp.ready !== sessionId || !active) return;
        const thread = await acp.send('elanous/mail/thread', { sessionId }) as MailThread;
        if (!active) return;
        if (!Array.isArray(thread?.seats) || !Array.isArray(thread?.items)) throw new Error('mail unavailable');
        mailConnection.current = acp;
        setSeats(thread.seats);
        setMail(thread.items);
      } catch {
        if (active) { setSeats([]); setMail([]); }
      } finally { fetching = false; }
    };
    void refresh();
    const timer = setInterval(refresh, REPLY_REFRESH_MS);
    return () => { active = false; clearInterval(timer); mailConnection.current = null; acp.close(); };
  }, [client, sessionId, localFilesOnly, config.baseUrl]);
  const persistKey = snapshotKey('chatInput');
  const [value, setValue] = useState<string>(() => draftAtFirst(sessionId));
  const valueRef = useRef(value);
  valueRef.current = value;
  const keptRef = useRef(value);
  // The words belong to the chat in sight: leaving it puts them away with it, and its own come back when it is opened again.
  useEffect(() => {
    const words = openDraft(sessionId);
    if (words !== null && words !== valueRef.current) { setValue(words); valueRef.current = words; }
    keptRef.current = valueRef.current;
    return () => leaveDraft(sessionId, keptRef.current, valueRef.current);
  }, [sessionId]);
  // Its computer keeps them too, for the person's next device.
  const elsewhere = useDraftFollows(sessionId, value, () => valueRef.current, (text) => { setValue(text); valueRef.current = text; },
    !localFilesOnly && typeof client?.fetchResponse === 'function' ? (path, init) => client.fetchResponse(path, init) : null);
  const userEditedRef = useRef(false);
  const snippetAttemptRef = useRef(0);
  const [sharedSnippets, setSharedSnippets] = useState<SharedText[] | null>(null);
  const [textAsk, setTextAsk] = useState<{ names: string[]; draft: string; put(values: Record<string, string>): void } | null>(null);
  const [ownText, setOwnText] = useState<SharedText | null>(null);
  useEffect(() => {
    let active = true;
    const refresh = () => { void Promise.resolve().then(() => client.fetchResponse('/v1/quick/texts', { signal: AbortSignal.timeout(8000) })).then(async response => { // wait-reason: an unreachable computer must not leave local snippets unavailable indefinitely
      if (!response.ok) throw new Error('unavailable');
      const body: unknown = await response.json();
      if (!body || typeof body !== 'object' || !Array.isArray((body as { texts?: unknown }).texts)) throw new Error('invalid');
      const rows = (body as { texts: unknown[] }).texts;
      if (!rows.every(row => row && typeof row === 'object' && typeof (row as { word?: unknown }).word === 'string' && typeof (row as { text?: unknown }).text === 'string')) throw new Error('invalid');
      if (active) setSharedSnippets(rows as SharedText[]);
    }).catch(() => { if (active) setSharedSnippets(null); }); };
    refresh();
    if (typeof window !== 'undefined') window.addEventListener('focus', refresh);
    return () => { active = false; if (typeof window !== 'undefined') window.removeEventListener('focus', refresh); };
  }, [client]);

  // DEMO-1121-WEBCHAT-LONG-TEXT — 긴 초안 폴드 · 응답 스트리밍 표시.
  // foldExpanded: 폴드 프리뷰 펼침 여부. awaitingResponse: responseActive 를
  // 주지 않은 소비자용 폴백 락 — 제출 직후 켜고 새 편집 시작(value>0)에서 끈다.
  const [foldExpanded, setFoldExpanded] = useState(false);
  const [awaitingResponse, setAwaitingResponse] = useState(false);
  const longDraft = value.length >= COMPOSER_FOLD_CHAR_THRESHOLD;
  const responseStreaming = responseActive ?? awaitingResponse;
  // 제출 직후(value='')에는 이 이펙트가 스트리밍 라인을 끄지 않는다.
  useEffect(() => {
    if (value.length > 0) { setAwaitingResponse(false); setNoBotCalled(''); }
  }, [value]);

  // PWA Phase 1·E+H — promptHistory state (cross-session via localStorage).
  // historyIndex: -1 = current draft · 0+ = recall index.
  // historyDraft: pre-recall buffer (restore on -1 transition).
  const [promptHistory, setPromptHistory] = useState<string[]>(() => loadPromptHistory());
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const historyDraftRef = useRef<string>('');

  // PWA Phase 1·D — slash menu state. detectSlashQuery 결과를 derived
  // (매 render 평가) 으로 사용 · selectedIndex 만 별 state.
  const [dismissedDraft, setDismissedDraft] = useState<string | null>(null);
  const [nativeSources, setNativeSources] = useState(EMPTY_BROWSER_SOURCES);
  const [pageChips, setPageChips] = useState<ChatPage[]>([]);
  const [pagePending, setPagePending] = useState(false);
  const pageSending = useRef(false);
  const pageEpoch = useRef(0);
  useEffect(() => {
    pageEpoch.current++; setPageChips([]); pageSending.current = false; setPagePending(false);
    return () => { pageEpoch.current++; };
  }, [sessionId]);
  const slashDraft = value === dismissedDraft ? null : detectSlashQuery(value);
  const slashRows = slashDraft === null ? [] : oneBox(slashDraft,
    [chatCommandSource(META_COMMANDS), ...browserSources(nativeSources)], SIDE_CHAT_POLICY.slash_max, t('Ask AI')).filter(row => row.kind !== 'calculation');
  const slashQuery = slashDraft !== null && /\s/.test(slashDraft) && slashRows.every(row => row.action.type === 'ask') ? null : slashDraft;
  // The last row sends what was typed, slash included.
  const slashFiltered = (slashQuery === null ? [] : slashRows).map(row => ({ name: row.action.type === 'ask' ? `${t('Ask AI')}: ${value}` : row.title, description: row.detail, row }));
  const [slashMoved, setSlashSelectedIndex] = useState<number | null>(null);
  // Enter alone runs a command or sends the words. A visited page or an open tab that only looks alike needs the arrow keys or a click.
  const slashSelectedIndex = slashMoved ?? Math.max(0, slashFiltered.findIndex(({ row }) => row.kind === 'command' || row.kind === 'recipe' || row.id.startsWith('quicklink:')));
  const slashListRef = useRef<HTMLUListElement>(null);
  useEffect(() => { slashListRef.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [slashSelectedIndex, slashRows.length]);
  // slash menu 의 selection 이 query 변경 시 reset.
  useEffect(() => {
    setSlashSelectedIndex(null);
  }, [slashQuery]);

  // Only a committed selection addresses mail. Literal mentions remain ordinary chat text.
  const atQuery = value === dismissedDraft ? null : detectTrailingToken(value, '@');
  const listMode = atQuery !== null ? 'at' : slashDraft !== null ? 'slash' : null;
  useEffect(() => {
    setSelectedBot(null);
    setNoBotCalled('');
    return () => { selectedBotRef.current = null; };
  }, [sessionId]);
  useEffect(() => {
    setNativeSources(EMPTY_BROWSER_SOURCES);
    if (!listMode) return;
    let active = true;
    void loadOneBoxSources().then(snapshot => { if (active) setNativeSources(snapshot); })
      .catch(() => { if (active) setNativeSources(EMPTY_BROWSER_SOURCES); });
    return () => { active = false; };
  }, [listMode, sessionId]);
  useEffect(() => {
    if (atQuery === null) setBotsCalled(false);
    setNoBots('');
    if (atQuery === null || !nexus || !canSubmitBot) { setBots([]); return; }
    let active = true;
    void Promise.all([nexus.getPersonas(), nexus.getBotControl()]).then(([list, control]) => {
      if (!active) return;
      const ready = control.stopped ? [] : list.personas.filter(p => p.bot && p.bot.enabled !== false);
      setBots(ready);
      setNoBots(control.stopped ? 'All bots are stopped.' : ready.length ? '' : 'No bots yet.');
    }).catch(() => { if (active) { setBots([]); setNoBots('Could not read your bots.'); } });
    return () => { active = false; };
  }, [atQuery === null, nexus, Boolean(canSubmitBot)]);
  const initials = (text: string) => Array.from(text.toLowerCase(), char => {
    const code = char.charCodeAt(0);
    return code >= 0xac00 && code <= 0xd7a3 ? 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'[Math.floor((code - 0xac00) / 588)] : char;
  }).join('');
  const query = atQuery?.toLowerCase() ?? '';
  const pages = takesPages ? chatPages(nativeSources) : [];
  const pageRows = atQuery === null ? [] : oneBox(atQuery, [chatPageSource(pages)], SIDE_CHAT_POLICY.pages_max)
    .filter(row => row.action.type !== 'ask');
  const pageEntries = pageRows.map(row => pages.find(page => page.id === row.id)!).filter(Boolean);
  const botEntries = atQuery !== null && !selectedBot && !recipientId
    ? bots.filter(bot => bot.displayName.toLowerCase().includes(query) || initials(bot.displayName).includes(query)) : [];
  const seatEntries = (!recipientId && !selectedBot && atQuery !== null)
    ? seats.filter(s => [s.id, s.title].some(label => label.toLowerCase().startsWith(atQuery.toLowerCase())))
    : [];
  const [fileSnapshot, setFileEntries] = useState<FsPickerEntry[]>([]);
  const fileEntries = atQuery === null ? [] : fileSnapshot.filter(entry => entry.name.toLowerCase().includes(atQuery.toLowerCase()));
  const [atCwd, setAtCwd] = useState<string>('');
  const [atSelectedIndex, setAtSelectedIndex] = useState(0);
  const atListRef = useRef<HTMLUListElement>(null);
  const atOpen = atQuery !== null;
  // A folder with more files than one answer holds is asked again for what was typed.
  const [folderCut, setFolderCut] = useState(false);
  useEffect(() => { if (!atOpen) setFolderCut(false); }, [atOpen, sessionId]);
  const fileQuery = folderCut ? atQuery ?? '' : '';
  // The connection may come after the «@»: the files are asked for as soon as it is there.
  const canListFiles = Boolean(onListFiles);
  const listFilesRef = useRef(onListFiles);
  listFilesRef.current = onListFiles;
  useEffect(() => {
    if (!atOpen || !listFilesRef.current) return;
    let active = true;
    const handle = setTimeout(() => {
      listFilesRef.current?.(fileQuery).then((res) => {
        if (!active) return;
        if (!fileQuery && res.entries.length >= SIDE_CHAT_POLICY.file_snapshot_max) setFolderCut(true);
        setFileEntries(res.entries);
        setAtCwd(res.cwd);
      }).catch(() => { /* swallow */ });
    }, SIDE_CHAT_POLICY.file_debounce_ms); // Let the directory query settle before listing project files.
    return () => { active = false; clearTimeout(handle); };
  }, [atOpen, canListFiles, fileQuery, sessionId]);
  useEffect(() => {
    if (atQuery === null) {
      setFileEntries([]);
      setAtCwd('');
    }
  }, [atQuery]);
  const visibleFileEntries = fileEntries.slice(0, 12);
  type AtPickerItem =
    | { kind: 'bot'; bot: PersonaWireEntry }
    | { kind: 'page'; page: ChatPage }
    | { kind: 'seat'; seat: SeatSummary }
    | { kind: 'file'; entry: FsPickerEntry };
  const atItems: AtPickerItem[] = [
    ...botEntries.map((bot): AtPickerItem => ({ kind: 'bot', bot })),
    ...pageEntries.map((page): AtPickerItem => ({ kind: 'page', page })),
    ...seatEntries.map((seat): AtPickerItem => ({ kind: 'seat', seat })),
    ...visibleFileEntries.map((entry): AtPickerItem => ({ kind: 'file', entry })),
  ];
  useEffect(() => setAtSelectedIndex(0), [atQuery]);
  useEffect(() => { atListRef.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [atSelectedIndex, atItems.length]);

  // PWA Phase 4·F — Reverse history search (Ctrl+R). TUI src/chat/
  // reverse-history-search.ts 의 PWA 등가. promptHistory 위 case-
  // insensitive substring search · ↑↓ cycle · Enter commit · Esc cancel.
  const [reverseSearchActive, setReverseSearchActive] = useState<boolean>(false);
  const [reverseSearchSelectedIndex, setReverseSearchSelectedIndex] = useState<number>(0);
  const reverseSearchDraftRef = useRef<string>('');
  const reverseSearchMatches = reverseSearchActive
    ? (value.trim().length === 0
        ? promptHistory
        : promptHistory.filter((p) => p.toLowerCase().includes(value.trim().toLowerCase())))
    : [];

  const beginReverseSearch = (): void => {
    // 다른 picker 자동 dismiss — input clear 시 picker 들 derived null.
    reverseSearchDraftRef.current = value;
    setReverseSearchActive(true);
    setReverseSearchSelectedIndex(0);
    setValue('');
  };

  const dismissReverseSearch = (): void => {
    setValue(reverseSearchDraftRef.current);
    setReverseSearchActive(false);
    setReverseSearchSelectedIndex(0);
    reverseSearchDraftRef.current = '';
  };

  const commitReverseSearch = (): void => {
    if (reverseSearchMatches.length === 0) {
      dismissReverseSearch();
      return;
    }
    const idx = Math.min(Math.max(reverseSearchSelectedIndex, 0), reverseSearchMatches.length - 1);
    const match = reverseSearchMatches[idx];
    setReverseSearchActive(false);
    setReverseSearchSelectedIndex(0);
    reverseSearchDraftRef.current = '';
    setValue(match);
  };

  // PWA Phase 2·B — `$` skill picker state. 같은 pattern.
  const skillQuery = onListSkills ? detectTrailingToken(value, '$') : null;
  const [skillEntries, setSkillEntries] = useState<SkillPickerEntry[]>([]);
  const [skillSelectedIndex, setSkillSelectedIndex] = useState<number>(0);
  useEffect(() => {
    if (skillQuery === null || !onListSkills) return;
    setSkillSelectedIndex(0);
    const handle = setTimeout(() => {
      onListSkills(skillQuery).then((res) => {
        setSkillEntries(res.entries);
      }).catch(() => { /* swallow */ });
    }, 200);
    return () => clearTimeout(handle);
  }, [skillQuery, onListSkills]);
  useEffect(() => {
    if (skillQuery === null) {
      setSkillEntries([]);
      setSkillSelectedIndex(0);
    }
  }, [skillQuery]);
  // WT-N-6 — when a share handoff stashed text in
  // sessionStorage we prefill the textarea on mount. One-shot: drain
  // the key after the composer accepts it. Toast hint so the user
  // understands where the unexpected text came from. Existing drafts win.
  useEffect(() => {
    // A persisted snapshot is an in-progress user draft, so a second share
    // must stay staged instead of replacing it on remount.
    if (userEditedRef.current || valueRef.current.length > 0) return;
    const stash = takeSharePrefill();
    if (stash) {
      setValue(stash);
      valueRef.current = stash;
      sayShared(t);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const receiveSharePrefill = (): void => {
      // A completed upload may notify the composer after the user has
      // started typing. Keep that draft and leave the handoff in storage.
      if (userEditedRef.current || valueRef.current.length > 0) return;
      const stash = takeSharePrefill();
      if (!stash) return;
      setValue(stash);
      valueRef.current = stash;
      sayShared(t);
    };
    window.addEventListener(SHARE_PREFILL_EVENT, receiveSharePrefill);
    return () => window.removeEventListener(SHARE_PREFILL_EVENT, receiveSharePrefill);
  }, []);

  useEffect(() => {
    if (!prefill) return;
    // A restored snapshot or user keystroke is already the user's draft.
    // Leave the share handoff in sessionStorage so it can be recovered later.
    if (prefill.takeBack) {
      if (valueRef.current.trim() === prefill.text.trim()) { setValue(''); valueRef.current = ''; }
      return;
    }
    if (prefill.restore) {
      const restored = valueRef.current ? `${prefill.text}\n${valueRef.current}` : prefill.text;
      setValue(restored);
      valueRef.current = restored;
      return;
    }
    if (!prefill.replace && (userEditedRef.current || valueRef.current.length > 0)) return;
    setValue(prefill.text);
    valueRef.current = prefill.text;
    if (!prefill.replace) takeSharePrefill();
  }, [prefill]);

  // BACKLOG #3 — debounce-persist textarea value so an LRU-frozen
  // unmount doesn't drop a half-typed prompt. Empty value clears the
  // entry to keep storage tidy.
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => {
      keptRef.current = value;
      if (value.length === 0) clearSnapshot(persistKey);
      else saveSnapshot(persistKey, value);
    }, INPUT_PERSIST_DEBOUNCE_MS);
    return () => {
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    };
  }, [value, persistKey]);

  const sendMail = async (body: string) => {
    const acp = mailConnection.current;
    if (!acp || !seats.some(s => s.id === recipientId)) { setSeatError('수신 권한을 확인할 수 없습니다'); return; }
    setSeatPending(true);
    setSeatError('');
    try {
      const result = await acp.send('elanous/mail/post', {
        sessionId, recipientId, body, attachmentIds: attachments.map(a => a.id),
      }) as MailThread & { id: number };
      if (mailConnection.current !== acp) return;
      if (!result?.id || !Array.isArray(result.items)) throw new Error('missing receipt');
      setMail(previous => [...previous.filter(m => m.id !== result.id), ...result.items]);
      for (const attachment of attachments) onRemoveAttachment?.(attachment.id);
      setRecipientId('');
      setValue('');
      clearSnapshot(persistKey);
    } catch {
      if (mailConnection.current === acp) setSeatError('발송을 확인하지 못했습니다. 대화 내역을 확인해 주세요.');
    } finally {
      if (mailConnection.current === acp) setSeatPending(false);
    }
  };
  const finishChat = (trimmed: string, along?: SentAlong, expectedDraft?: string): void => {
    // PWA Phase 1·E — record to promptHistory before clearing the buffer.
    // text-only or attachment-only turn 의 text 가 empty 일 수 있으니
    // trimmed.length > 0 만 record.
    if (trimmed.length > 0) {
      setPromptHistory((prev) => {
        if (prev[0] === trimmed) return prev;
        const next = [trimmed, ...prev].slice(0, PROMPT_HISTORY_CAP);
        savePromptHistory(next);
        return next;
      });
      setHistoryIndex(-1);
      historyDraftRef.current = '';
    }
    // DEMO-1121-WEBCHAT-LONG-TEXT — 제출 직후 응답 스트리밍 표시 락 + 폴드 초기화.
    setAwaitingResponse(true);
    setFoldExpanded(false);
    if (along) onSubmit(trimmed, undefined, along); else onSubmit(trimmed);
    if (expectedDraft !== undefined && valueRef.current !== expectedDraft) return;
    setValue('');
    valueRef.current = '';
    userEditedRef.current = false;
    clearSnapshot(persistKey);
  };
  const refusalWords = (error: unknown): string => error instanceof PageRefused
    ? `«${error.page.title}» — ${t(error.why)} ${t('Nothing was sent. Your draft is kept.')}` : t('Could not share the selected pages. Your draft is kept.');
  const deliverChat = (trimmed: string, submittedDraft = valueRef.current, literal = false): void => {
    if (pageChips.length && (literal || !isMetaCommand(trimmed))) {
      const epoch = pageEpoch.current;
      pageSending.current = true; setPagePending(true); setSeatError('');
      void readPickedPages([...pageChips]).then(pages => {
        if (epoch !== pageEpoch.current) return;
        finishChat(trimmed, { pages, ...(literal ? { literal } : {}) }, submittedDraft);
        setPageChips([]);
      }).catch(error => { if (epoch === pageEpoch.current) setSeatError(refusalWords(error)); })
        .finally(() => { if (epoch === pageEpoch.current) { pageSending.current = false; setPagePending(false); } });
      return;
    }
    finishChat(trimmed, literal ? { literal } : undefined, submittedDraft);
  };
  /** Sends `text` to a bot: the picked one, or the one the draft calls by name. The draft stays when it does not go. */
  const sendToBot = (chosen: PersonaWireEntry, text: string, draft: string): Promise<void> => {
    if (responseActive || writing || !canSubmitBot?.()) { setSeatError(t('Wait for the current answer before sending to a bot.')); return Promise.resolve(); }
    if (!nexus) { setSeatError(t('Could not check this bot. Your message is still here.')); return Promise.resolve(); }
    const chosenSession = sessionId;
    const chip = selectedBot?.personaId;
    setBotPending(true);
    const moved = () => valueRef.current !== draft || selectedBotRef.current?.personaId !== chip || sessionRef.current !== chosenSession;
    return Promise.all([nexus.getPersonas(), nexus.getBotControl()]).then(async ([list, control]) => {
      if (moved()) return;
      if (!canSubmitBotRef.current?.()) { setSeatError(t('Wait for the current answer before sending to a bot.')); return; }
      const found = list.personas.find(p => p.personaId === chosen.personaId && p.bot && p.bot.enabled !== false);
      if (!found || control.stopped) { setSeatError(t('This bot is no longer available. Your message is still here.')); return; }
      let along: SentAlong | undefined;
      if (pageChips.length) {
        try { along = { pages: await readPickedPages([...pageChips]) }; } catch (error) { if (!moved()) setSeatError(refusalWords(error)); return; }
        if (moved()) return;
        if (!canSubmitBotRef.current?.()) { setSeatError(t('Wait for the current answer before sending to a bot.')); return; }
      }
      setSeatError('');
      const trimmed = text.trim();
      setPromptHistory(previous => {
        if (previous[0] === trimmed) return previous;
        const next = [trimmed, ...previous].slice(0, PROMPT_HISTORY_CAP);
        savePromptHistory(next);
        return next;
      });
      setHistoryIndex(-1); historyDraftRef.current = '';
      setAwaitingResponse(true); setFoldExpanded(false);
      if (along) onSubmit(trimmed, chosen.personaId, along); else onSubmit(trimmed, chosen.personaId);
      setPageChips([]);
      setSelectedBot(null);
      setValue(''); valueRef.current = ''; userEditedRef.current = false; clearSnapshot(persistKey);
    }).catch(() => setSeatError(t('Could not check this bot. Your message is still here.')))
      .finally(() => setBotPending(false));
  };
  /** A line that begins with «@name»: the bot of that name gets it; with no such bot Elanous answers, and says so when nothing else fits the word. */
  const sendCalled = (word: string, text: string, api: NonNullable<typeof nexus>): void => {
    const session = sessionId;
    const moved = () => valueRef.current !== text || sessionRef.current !== session;
    setBotPending(true);
    void Promise.all([api.getPersonas(), api.getBotControl()]).then(([list]) => {
      if (moved()) return undefined;
      const called = calledBot(text, list.personas.filter(p => p.bot));
      if (called?.said) return sendToBot(called.bot, called.said, text);
      if (called) { setSelectedBot(called.bot); setValue(''); valueRef.current = ''; return undefined; }
      submitText(text, false, true);
      void otherFit(word).then(fits => { if (!fits && sessionRef.current === session) setNoBotCalled(word); });
      return undefined;
    }, () => { if (!moved()) submitText(text, false, true); }).finally(() => setBotPending(false));
  };
  /** Whether a word after «@» is a file, a page or a seat rather than a bot. */
  const otherFit = async (word: string): Promise<boolean> => {
    const w = word.toLowerCase();
    if (/[/\\.]/.test(w) || seats.some(s => [s.id, s.title].some(label => label.toLowerCase().startsWith(w)))) return true;
    const [files, sources] = await Promise.all([
      listFilesRef.current?.(word).catch(() => null) ?? null,
      takesPages ? loadOneBoxSources().catch(() => EMPTY_BROWSER_SOURCES) : EMPTY_BROWSER_SOURCES,
    ]);
    return Boolean(files?.entries.some(entry => entry.name.toLowerCase().includes(w))) || chatPages(sources).some(page => page.title.toLowerCase().includes(w));
  };
  const submit = (): void => {
    // «@bank» alone looks for a page. Nothing was found, so it is no message: it would use up the picked bot, and the words after it would go without one.
    if (takesPages && atQuery && atItems.length === 0 && value.trim() === `@${atQuery}`) { setFoundNothing(value); return; }
    submitText(value);
  };
  const submitText = (text: string, literal = false, looked = false): void => {
    if (disabled || seatPending || (botPending && !looked) || pageSending.current) return;
    if (selectedBot) { if (text.trim()) void sendToBot(selectedBot, text, text); return; }
    setNoBotCalled('');
    const word = literal || looked || recipientId || !canSubmitBot ? null : firstCalled(text);
    if (word && nexus) { sendCalled(word, text, nexus); return; }
    let trimmed = text.trim();
    const spoken = voiceDraftRef.current;
    // Hosts without the optional RTCU adapter still must not turn ambient dictation into a chat action.
    if (voiceDraftRef.current && !screenGate) {
      const decision = voiceRouter.current({ kind: 'final', text: trimmed }, desktop);
      if (decision.kind === 'ignored') {
        setSeatError(decision.message);
        return;
      }
      if (decision.kind === 'browser') {
        voiceDraftRef.current = false;
        setValue('');
        valueRef.current = '';
        userEditedRef.current = false;
        clearSnapshot(persistKey);
        setSeatError('');
        return;
      }
      text = trimmed = decision.text;
      voiceDraftRef.current = false;
    }
    // RTCU-CHAT-VOICE-SCREEN — `:screen <App>: <task>` (typed, or dictated into the draft) starts one background run
    // behind the first-use disclosure; the gate answers with one result card, never a chat turn.
    const plainFill = !!screenGate && !voiceDraftRef.current && !!(parseFillRequest(trimmed) ?? parseNotepadRequest(trimmed, notepadContext)) && !attachments.length && !uploading;
    if (screenGate && (voiceDraftRef.current || plainFill || parseScreenCommand(trimmed) || (screenGate.running() && recognizeSteeringWords(trimmed).kind !== 'unrelated'))) {
      void screenGate.submit({ text: trimmed, via: voiceDraftRef.current ? 'voice' : 'text', notepadContext })
        .then(result => {
          if (result.state === 'busy') {
            setSeatError('A screen task is already running. Your draft is kept; try again when it finishes.');
            return;
          }
          // Dictated words that are no screen task are a message like any other: the person read them and pressed Send.
          if ((plainFill || spoken) && result.state === 'ignored') {
            if (spoken) rememberSpoken(trimmed);
            // deliverChat clears valueRef synchronously, so the guard below would
            // early-return and leave voiceDraftRef set — reset it here instead.
            voiceDraftRef.current = false;
            void Promise.resolve(deliverChat(trimmed, text)).then(() => {
              if (result.notice) screenGate.notify?.(t(result.notice));
            });
          }
          if (valueRef.current !== text) return;
          voiceDraftRef.current = false;
          setValue('');
          valueRef.current = '';
          userEditedRef.current = false;
          clearSnapshot(persistKey);
        }).catch(() => setSeatError('Screen task could not finish. Your draft is kept.'));
      return;
    }
    if (recipientId) {
      if (uploading) { setSeatError(t('The file is still on its way. Send this when it is there.')); return; }
      if (!trimmed) { setSeatError('보낼 내용을 입력해 주세요'); return; }
      void sendMail(trimmed);
      return;
    }
    // Allow attachment-only sends (no body text) so the user can ship a
    // file with no caption — LLM still gets the path lines prepended.
    if (!trimmed && attachments.length === 0 && pageChips.length === 0 && !uploading) return;
    if (spoken) rememberSpoken(trimmed);
    deliverChat(trimmed, undefined, literal);
  };

  const sentNow = useRef(sendNow);
  useEffect(() => { if (sentNow.current !== sendNow) { sentNow.current = sendNow; submit(); } }, [sendNow]);

  // PWA Phase 1·E — ↑ recall. textarea 의 single-line (no `\n`) 시만 ·
  // multi-line 시 cursor 이동에 양보. clamped at last entry.
  const navHistoryPrev = (): boolean => {
    if (promptHistory.length === 0) return false;
    if (value.includes('\n')) return false;
    if (historyIndex === -1) historyDraftRef.current = value;
    const next = Math.min(historyIndex + 1, promptHistory.length - 1);
    if (next === historyIndex) return true;
    setHistoryIndex(next);
    setValue(promptHistory[next]);
    return true;
  };

  // PWA Phase 1·E — ↓ recall. -1 으로 복귀 시 draft restore.
  const navHistoryNext = (): boolean => {
    if (historyIndex < 0) return false;
    if (value.includes('\n')) return false;
    if (historyIndex === 0) {
      setHistoryIndex(-1);
      setValue(historyDraftRef.current);
      return true;
    }
    const next = historyIndex - 1;
    setHistoryIndex(next);
    setValue(promptHistory[next]);
    return true;
  };

  const insertBotToken = (entry: PersonaWireEntry): void => {
    setSelectedBot(entry);
    setValue(value.slice(0, value.lastIndexOf('@')));
    setSeatError('');
  };
  const insertSeatToken = (entry: SeatSummary): void => {
    setRecipientId(entry.id);
    setValue(value.slice(0, value.lastIndexOf('@')));
    setSeatError('');
  };
  // PWA Phase 2·A — `@` file picker commit. dir 시 `@path/` (picker 유지) ·
  // file 시 `@path ` (trailing space · dismiss).
  const insertFileToken = (entry: FsPickerEntry): void => {
    const atIdx = value.lastIndexOf('@');
    if (atIdx < 0) return;
    const before = value.slice(0, atIdx);
    const suffix = entry.isDir ? `${entry.relPath}/` : entry.relPath;
    setValue(`${before}@${suffix}${entry.isDir ? '' : ' '}`);
  };
  const insertPageChip = (page: ChatPage): void => {
    if (pageSending.current) return;
    if (!pageChips.some(chip => chip.id === page.id) && pageChips.length >= SIDE_CHAT_POLICY.chips_max) {
      setSeatError(t('Remove a page before adding another.')); return;
    }
    // Picked again: the tab as it stands now takes the place of what was picked before.
    setPageChips(previous => previous.some(chip => chip.id === page.id) ? previous.map(chip => chip.id === page.id ? page : chip) : [...previous, page]);
    setSeatError('');
    setValue(value.slice(0, value.lastIndexOf('@')));
  };
  const commitAtSelection = (): void => {
    if (atItems.length === 0) return;
    const idx = Math.min(Math.max(atSelectedIndex, 0), atItems.length - 1);
    const item = atItems[idx];
    if (item.kind === 'bot') insertBotToken(item.bot);
    else if (item.kind === 'page') insertPageChip(item.page);
    else if (item.kind === 'seat') insertSeatToken(item.seat);
    else insertFileToken(item.entry);
  };

  // PWA Phase 2·B — `$` picker commit. Keep text before the picker as the task,
  // but put the command first so it reaches the local skill executor.
  const insertSkillToken = (entry: SkillPickerEntry): void => {
    const dollarIdx = value.lastIndexOf('$');
    if (dollarIdx < 0) return;
    const task = value.slice(0, dollarIdx).trim();
    setValue(`/run-skill ${entry.name} ${task ? `${task} ` : ''}`);
  };
  const commitSkillSelection = (): void => {
    if (skillEntries.length === 0) return;
    const idx = Math.min(Math.max(skillSelectedIndex, 0), skillEntries.length - 1);
    insertSkillToken(skillEntries[idx]);
  };

  // PWA Phase 2·I — Tab autofill. picker active 시 selection 의 name 으로
  // query 완성. dir 시 trailing `/` (J escalate).
  const handleTabAutofill = (): boolean => {
    if (atQuery !== null && atItems.length > 0) {
      const idx = Math.min(Math.max(atSelectedIndex, 0), atItems.length - 1);
      const item = atItems[idx];
      if (item.kind === 'bot') {
        insertBotToken(item.bot);
      } else if (item.kind === 'page') {
        insertPageChip(item.page);
      } else if (item.kind === 'seat') {
        insertSeatToken(item.seat);
      } else {
        const atIdx = value.lastIndexOf('@');
        if (atIdx < 0) return false;
        const before = value.slice(0, atIdx);
        const token = item.entry.isDir ? `${item.entry.name}/` : item.entry.name;
        setValue(`${before}@${token}`);
      }
      return true;
    }
    if (skillQuery !== null && skillEntries.length > 0) {
      const idx = Math.min(Math.max(skillSelectedIndex, 0), skillEntries.length - 1);
      const entry = skillEntries[idx];
      const dollarIdx = value.lastIndexOf('$');
      if (dollarIdx < 0) return false;
      const before = value.slice(0, dollarIdx);
      setValue(`${before}$${entry.name}`);
      return true;
    }
    if (slashQuery !== null && slashFiltered.length > 0) {
      const idx = Math.min(Math.max(slashSelectedIndex, 0), slashFiltered.length - 1);
      const item = slashFiltered[idx];
      if (item.row.id.startsWith('chat:')) commitSlashSelection(item);
      else if (item.row.action.type !== 'ask') setValue(`/${item.name}`);
      return true;
    }
    return false;
  };

  const commitSlashSelection = (cmd = slashFiltered[Math.min(Math.max(slashSelectedIndex, 0), slashFiltered.length - 1)]): void => {
    if (!cmd) return;
    if (cmd.row.id.startsWith('chat:')) setValue(`:${cmd.name} `);
    else pickSharedCommand(cmd.row);
  };

  const pickSharedCommand = (row: OneBoxRow): void => {
    if (row.action.type === 'ask') { submitText(value, true); return; }
    setDismissedDraft(value);
    runNativeOneBox(row.action);
    setValue('');
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (pageSending.current) { e.preventDefault(); return; }
    if (composingEnter({ key: e.key, isComposing: e.nativeEvent?.isComposing, keyCode: e.nativeEvent?.keyCode ?? e.keyCode })) {
      e.preventDefault(); return;
    }
    if (e.key === 'Escape' && (atQuery !== null || slashQuery !== null)) {
      e.preventDefault(); setDismissedDraft(value); return;
    }

    // RTCU-CHAT-VOICE-SCREEN — Esc twice stops a running screen task (the first press only arms).
    if (e.key === 'Escape' && screenGate?.running()) {
      e.preventDefault();
      screenGate.escape();
      return;
    }
    // PWA Phase 4·F — Ctrl+R reverse search trigger. browser default
    // (page reload) preventDefault.
    if (e.ctrlKey && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      if (!reverseSearchActive) {
        beginReverseSearch();
      }
      return;
    }
    // Reverse search 활성 시 priority chain 최상위.
    if (reverseSearchActive) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commitReverseSearch();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setReverseSearchSelectedIndex((idx) => Math.max(0, idx - 1));
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setReverseSearchSelectedIndex((idx) => Math.min(reverseSearchMatches.length - 1, idx + 1));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        dismissReverseSearch();
        return;
      }
      // 그 외 키 (사용자 typing) — value 변경 → matches refresh (derived).
    }
    // PWA Phase 2·I — Tab autofill (picker priority chain).
    if (e.key === 'Tab' && !e.shiftKey) {
      if (handleTabAutofill()) {
        e.preventDefault();
        return;
      }
      if (!e.nativeEvent?.isComposing) {
        const input = e.currentTarget;
        const caret = input.selectionStart;
        const original = input.value;
        try {
          const found = input.selectionEnd === caret ? snippetAt(original, caret, sharedSnippets, window.localStorage) : null;
          if (found) {
            e.preventDefault();
            setSeatError(''); setTextAsk(null); setOwnText(null);
            const attempt = ++snippetAttemptRef.current;
            const same = () => attempt === snippetAttemptRef.current && valueRef.current === original;
            const failed = () => setSeatError(t('Could not expand the snippet. Your draft is unchanged.'));
            const put = (expanded: { text: string; cursor: number }) => {
              const next = original.slice(0, found.start) + expanded.text + original.slice(caret);
              valueRef.current = next;
              userEditedRef.current = true;
              setValue(next);
              requestAnimationFrame(() => {
                if (input.value === next && document.activeElement === input) input.setSelectionRange(found.start + expanded.cursor, found.start + expanded.cursor);
              });
            };
            void (async () => {
              try {
                const clipboard = found.template.includes('{{clipboard}}') ? await navigator.clipboard.readText() : '';
                const still = () => same() && document.activeElement === input && input.selectionStart === caret && input.selectionEnd === caret;
                if (!still()) return;
                if (found.from === 'own') {
                  put(expandSnippet(found.template, new Date(), clipboard));
                  if (sharedSnippets !== null && !moveOffered(found.word, window.localStorage)) setOwnText({ word: found.word, text: found.template });
                  return;
                }
                const ask = async (values: Record<string, string>) => {
                  const response = await client.fetchResponse('/v1/quick/texts/expand', { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ word: found.word, clipboard, values, at: stampOf(new Date()) }) }); // wait-reason: failed snippet expansion must release the unchanged draft
                  if (!response.ok) throw new Error('unavailable');
                  const result = await response.json() as { text: string; cursor: number; needs: string[] };
                  if (typeof result.text !== 'string' || typeof result.cursor !== 'number' || !Array.isArray(result.needs) || !result.needs.every(name => typeof name === 'string')) throw new Error('invalid');
                  return result;
                };
                const result = await ask({});
                if (!still()) return;
                if (!result.needs.length) { put(result); return; }
                setTextAsk({ names: result.needs, draft: original, put: (values) => {
                  setTextAsk(null); input.focus();
                  void ask(values).then(filled => { if (filled.needs.length) throw new Error('invalid'); if (same()) put(filled); }).catch(failed);
                } });
              } catch { failed(); }
            })();
            return;
          }
        } catch { setSeatError(t('Could not read saved snippets.')); }
      }
    }
    // Picker priority chain: at > skill > slash > history > send.
    if (atQuery !== null && atItems.length > 0) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commitAtSelection();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAtSelectedIndex((idx) => Math.max(0, idx - 1));
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAtSelectedIndex((idx) => Math.min(atItems.length - 1, idx + 1));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        // input 의 @<query> 부분 만 제거.
        const atIdx = value.lastIndexOf('@');
        if (atIdx >= 0) setValue(value.slice(0, atIdx));
        return;
      }
    }
    if (skillQuery !== null && skillEntries.length > 0) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commitSkillSelection();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSkillSelectedIndex((idx) => Math.max(0, idx - 1));
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSkillSelectedIndex((idx) => Math.min(skillEntries.length - 1, idx + 1));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        const dollarIdx = value.lastIndexOf('$');
        if (dollarIdx >= 0) setValue(value.slice(0, dollarIdx));
        return;
      }
    }
    // PWA Phase 1·D — slash menu 활성 시.
    if (slashQuery !== null && slashFiltered.length > 0) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const picked = slashFiltered[Math.min(slashSelectedIndex, slashFiltered.length - 1)];
        if (picked && !picked.row.id.startsWith('chat:')) { pickSharedCommand(picked.row); return; }
        const chatRows = slashFiltered.filter(cmd => cmd.row.id.startsWith('chat:'));
        const action = slashEnterAction(slashQuery, chatRows, chatRows.indexOf(picked));
        if (action?.kind === 'run') submitText(action.line);
        else if (action) setValue(action.value);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashSelectedIndex(Math.max(0, slashSelectedIndex - 1));
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashSelectedIndex(Math.min(slashFiltered.length - 1, slashSelectedIndex + 1));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        voiceDraftRef.current = false;
        setValue('');
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
      return;
    }
    // PWA Phase 1·E — ↑↓ history nav (single-line only).
    if (e.key === 'ArrowUp') {
      if (navHistoryPrev()) {
        e.preventDefault();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      if (navHistoryNext()) {
        e.preventDefault();
      }
      return;
    }
  };

  // PWA Phase 1·E — 사용자가 history 항목 보다 직접 edit 시 historyIndex
  // 를 -1 으로 reset (draft 화). navHistory* 자체 의 setValue 는 그대로
  // promptHistory[historyIndex] 와 일치 → reset 안 됨.
  useEffect(() => {
    if (historyIndex < 0) return;
    if (!promptHistory[historyIndex]) return;
    if (value !== promptHistory[historyIndex]) {
      setHistoryIndex(-1);
      historyDraftRef.current = '';
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // PWA Phase 1·H (RESEARCH §1.2·H) — bracketed paste 의 PWA equivalent.
  // HTML5 textarea 가 paste 자체 atomic · Enter 가 newline default (textarea
  // base behavior · 우리 onKey 가 Enter = submit override 하지만 Shift+Enter
  // 는 native newline pass through). paste multi-line content 는 그대로
  // value 에 set 되며 submit 은 명시 Enter 만 trigger — iOS 의 `\n` suffix
  // auto-send hack 가 PWA 에는 필요 없음 · paste 자연 보존.

  const isMeta = isMetaCommand(value);

  const nothing = disabled || seatPending || (!value.trim() && attachments.length === 0 && !uploading);
  /** «@» opens the list of bots over the box, as if it had been typed. */
  const callBot = (): void => {
    setBotsCalled(true);
    userEditedRef.current = true;
    setValue((draft) => /(^|\s)@$/.test(draft) ? draft : draft && !/\s$/.test(draft) ? `${draft} @` : `${draft}@`);
    field.current?.focus();
  };
  const words = (
    <textarea
      data-draft-kept
      ref={field}
      value={value}
      onChange={(e) => {
        userEditedRef.current = true;
        if (!e.target.value.trim()) voiceDraftRef.current = false;
        setValue(e.target.value);
      }}
      onKeyDown={onKey}
      placeholder={t(writing ? 'What to send next' : !talksTo && (phone || hqOutsideNow()) ? 'Ask anything' : talksTo ? 'Message {name}' : 'Message Elanous · :help for commands', { name: talksTo ?? '' })}
      rows={1}
      disabled={disabled || seatPending}
      className={cn(
        phone ? 'max-h-[180px] min-h-14 min-w-0 flex-1 resize-none bg-transparent py-4 text-base leading-6 placeholder:text-muted-foreground [field-sizing:content] focus:outline-none'
          : 'max-h-[180px] min-h-11 w-full resize-none bg-transparent px-3 pt-2.5 text-lg sm:min-h-10 sm:text-sm placeholder:text-muted-foreground/80 [field-sizing:content] focus:outline-none',
        isMeta && 'text-accent-foreground',
        disabled && 'opacity-60',
      )}
    />
  );
  const dictation = (
    <KoreanDictation key={sessionId} disabled={disabled || seatPending} onTranscript={async (text) => {
      if (screenGate && !valueRef.current.trim() && voiceRouter.current({ kind: 'final', text }, desktop).kind === 'browser') {
        setSeatError('');
        return;
      }
      try {
        if (await submitDictatedScreenTask(screenGate, text, valueRef.current)) return;
      } catch {
        setSeatError('Screen task could not finish. Your words are kept below; check the result before retrying.');
      }
      userEditedRef.current = true;
      voiceDraftRef.current = true;
      setValue((draft) => draft.trim() ? `${draft.trimEnd()} ${text}` : text);
    }} />
  );

  return (
    <div className="relative border-t border-border/60 bg-background px-4 pb-4 pt-3">
      {sharedSnippets && sharedSnippets.length > 0 && <details className="mb-2 text-sm" data-quick-texts>
        <summary className="cursor-pointer text-muted-foreground">{t('Quick texts')}</summary>
        <ul className="max-h-40 overflow-y-auto">
          {sharedSnippets.map((item) => <li key={item.word} data-quick-text={item.word} className="flex flex-wrap items-center gap-2 py-1">
            <span className="min-w-0 flex-1"><strong>{item.word}</strong><span className="ml-2 whitespace-pre-wrap break-words text-muted-foreground">{item.text}</span></span>
            <HandOutButton text={item.text} />
          </li>)}
        </ul>
      </details>}
      {/* DEMO-1121-WEBCHAT-LONG-TEXT — 긴 초안(강의 노트 붙여넣기) 폴드 프리뷰 */}
      {longDraft && (
        <div
          data-elanous-composer-fold="1"
          className="mb-2 rounded-md border border-border bg-muted/40"
        >
          <button
            type="button"
            data-elanous-composer-fold-label="1"
            className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/70"
            onClick={() => setFoldExpanded((expanded) => !expanded)}
          >
            📎 {t(foldExpanded ? 'Pasted text, {count} characters — fold' : 'Pasted text, {count} characters — unfold', { count: value.length.toLocaleString('en-US') })}
          </button>
          {foldExpanded && (
            <div className="max-h-40 overflow-y-auto whitespace-pre-wrap border-t border-border px-3 py-2 text-xs text-foreground">
              {value}
            </div>
          )}
        </div>
      )}
      {/* DEMO-1121-WEBCHAT-LONG-TEXT — 제출 직후 응답 스트리밍 라인 */}
      {responseStreaming && !writing && (
        <div
          data-elanous-composer-streaming="1"
          role="status"
          aria-live="polite"
          className="mb-2 flex items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground"
        >
          {t('Writing the answer…')}
        </div>
      )}
      {mail.length > 0 && <div role="log" aria-label="자리 우편" className="mb-2 max-h-40 overflow-auto">
        {mail.map(m => <p key={m.id} className="whitespace-pre-wrap break-words text-sm"><strong>{m.from} → {m.to}</strong> {m.body}</p>)}
      </div>}
      {seatAskMessages.map((message) => <p key={message.id} role="status" className="mb-2 rounded-md border border-border px-3 py-2 text-sm">{message.text}</p>)}
      {textAsk && value === textAsk.draft && <QuickTextAsk key={textAsk.draft} names={textAsk.names} onDone={textAsk.put} onLeave={() => { setTextAsk(null); field.current?.focus(); }} />}
      {ownText && <QuickTextMove key={ownText.word} text={ownText} client={client} onLeave={() => setOwnText(null)} onMoved={() => { setSharedSnippets(rows => [...(rows ?? []), ownText]); setOwnText(null); }} />}
      {seatError && <p role="alert" className="mb-2 text-sm text-destructive">{seatError}</p>}
      {atQuery && foundNothing === value && atItems.length === 0 && <p role="alert" className="mb-2 text-sm text-muted-foreground">{[t('Nothing here is called «{name}».', { name: atQuery }), ...(pages.length ? [t('Bank pages are not offered.')] : [])].join(' ')}</p>}
      {/* PWA Phase 4·F — reverse history search overlay (priority 최상위). */}
      {reverseSearchActive && (
        <div className="mb-2 overflow-hidden rounded-md border border-border bg-card shadow-md">
          <div className="flex items-center justify-between px-3 py-1.5 text-[11px] uppercase tracking-wide text-muted-foreground">
            <span>🔎 reverse-i-search</span>
            <span className="text-xs font-semibold">
              {reverseSearchMatches.length} match{reverseSearchMatches.length === 1 ? '' : 'es'}
            </span>
          </div>
          {reverseSearchMatches.length === 0 ? (
            <div className="px-3 py-2 text-xs text-muted-foreground">
              {value.length === 0 ? t('Nothing sent yet') : t('No match: {text}', { text: value })}
            </div>
          ) : (
            <>
              <ul className="divide-y divide-border">
                {reverseSearchMatches.slice(0, 8).map((match, idx) => {
                  const selected = idx === reverseSearchSelectedIndex;
                  return (
                    <li
                      key={`${match}-${idx}`}
                      role="button"
                      tabIndex={-1}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setReverseSearchSelectedIndex(idx);
                        requestAnimationFrame(() => {
                          setReverseSearchActive(false);
                          reverseSearchDraftRef.current = '';
                          setValue(match);
                        });
                      }}
                      className={cn(
                        'flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm',
                        selected ? 'bg-accent/15 font-semibold' : 'hover:bg-accent/8',
                      )}
                    >
                      <span className="line-clamp-2">{match}</span>
                    </li>
                  );
                })}
              </ul>
              {reverseSearchMatches.length > 8 && (
                <div className="px-3 py-1 text-[11px] text-muted-foreground">+ {reverseSearchMatches.length - 8} more (refine query)</div>
              )}
            </>
          )}
        </div>
      )}
      {noBotCalled && !responseStreaming && <p role="status" data-elanous-no-such-bot className="mb-2 text-xs text-muted-foreground">{t('There is no bot called {name}, so Elanous answered.', { name: noBotCalled, so: calledSo(noBotCalled) })}</p>}
      {atQuery === '' && botsCalled && noBots && botEntries.length === 0 && <div role="status" data-elanous-no-bots
        className="mb-2 flex min-h-11 flex-wrap items-center gap-x-3 rounded-lg border border-border bg-card px-3 text-lg sm:text-sm">
        <span>{t(noBots)}</span><Link href="/bots" className="flex min-h-11 items-center font-semibold text-primary">{t(noBots === 'No bots yet.' ? 'Make a bot' : 'Your bots')}</Link>
      </div>}
      {atQuery !== null && atItems.length > 0 && <div className="absolute inset-x-4 bottom-full z-30 max-h-[40dvh] overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-md">
      {botEntries.length > 0 && <div aria-label={t('Bots')}>
        {botEntries.map((bot, index) => <button type="button" key={bot.personaId} data-el="chat.bot.option"
          className={cn('flex min-h-11 w-full flex-col justify-center rounded-md px-3 py-1.5 text-left text-lg sm:text-sm', index === atSelectedIndex && 'bg-accent')}
          onMouseDown={e => e.preventDefault()} onClick={() => insertBotToken(bot)}>
          <span className="font-semibold">{botCallName(bot.displayName)}</span><span className="line-clamp-1 text-lg text-muted-foreground sm:text-xs">{botAbout(bot.description, korean, t)}</span>
        </button>)}
      </div>}
      {seatEntries.length > 0 && <div aria-label="받는 자리" className="mb-2 flex flex-wrap gap-2">
        {seatEntries.map((entry, index) => <button type="button" key={entry.id}
          className={cn('min-h-11 rounded-md border px-3 py-2 text-lg sm:text-sm', botEntries.length + pageEntries.length + index === atSelectedIndex && 'bg-accent')}
          onMouseDown={e => e.preventDefault()} onClick={() => insertSeatToken(entry)}>
          @{entry.id} · {entry.title}
        </button>)}
      </div>}
      {/* PWA Phase 2·A — `@` file picker overlay. */}
      {atQuery !== null && (fileEntries.length > 0 || pageEntries.length > 0) && (
        <div className="mb-2 overflow-hidden rounded-md border border-border bg-card shadow-md">
          <div className="flex items-center justify-between px-3 py-1.5 text-[11px] uppercase tracking-wide text-muted-foreground">
            <span title={atCwd}>{t('Pages and files')} {atCwd.length > 48 ? '…' + atCwd.slice(-45) : atCwd}</span>
            <span className="text-xs font-semibold">{pageEntries.length + fileEntries.length}</span>
          </div>
          <ul ref={atListRef} className="max-h-[40vh] divide-y divide-border overflow-y-auto">
            {pageEntries.map((page, idx) => <li key={page.id} data-one-box="page" data-selected={botEntries.length + idx === atSelectedIndex} role="button" tabIndex={-1}
              onMouseDown={e => { e.preventDefault(); insertPageChip(page); }}
              className={cn('flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm', botEntries.length + idx === atSelectedIndex ? 'bg-accent/15' : 'hover:bg-accent/8')}>
              <small>{t(page.kind === 'tab' ? 'Open tab' : page.kind === 'bookmark' ? 'Bookmark' : 'History')}</small>
              <span>{page.title}</span><span className="truncate text-xs text-muted-foreground">{page.url}</span>
            </li>)}
            {visibleFileEntries.map((entry, idx) => {
              const selected = botEntries.length + pageEntries.length + seatEntries.length + idx === atSelectedIndex;
              return (
                <li
                  key={entry.relPath}
                  data-selected={selected}
                  role="button"
                  tabIndex={-1}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setAtSelectedIndex(botEntries.length + pageEntries.length + seatEntries.length + idx);
                    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => insertFileToken(entry));
                    else insertFileToken(entry);
                  }}
                  className={cn(
                    'flex min-h-11 cursor-pointer items-center gap-2 px-3 py-1.5 text-sm',
                    selected ? 'bg-accent/15' : 'hover:bg-accent/8',
                  )}
                >
                  <small>{t(entry.isDir ? 'Folder' : 'File')}</small>
                  <span className={cn('font-mono', selected ? 'font-semibold' : 'font-normal')}>
                    {entry.name}{entry.isDir ? '/' : ''}
                  </span>
                  {entry.isDir && (
                    <span className="ml-auto text-[11px] uppercase text-muted-foreground">dir</span>
                  )}
                </li>
              );
            })}
          </ul>
          {fileEntries.length > 12 && (
            <div className="px-3 py-1 text-[11px] text-muted-foreground">+ {fileEntries.length - 12} more (refine query)</div>
          )}
        </div>
      )}
      </div>}
      {/* PWA Phase 2·B — `$` skill picker overlay. */}
      {skillQuery !== null && skillEntries.length > 0 && (
        <div className="mb-2 overflow-hidden rounded-md border border-border bg-card shadow-md">
          <div className="flex items-center justify-between px-3 py-1.5 text-[11px] uppercase tracking-wide text-muted-foreground">
            <span>✨ skills</span>
            <span className="text-xs font-semibold">{skillEntries.length}</span>
          </div>
          <ul className="divide-y divide-border">
            {skillEntries.map((entry, idx) => {
              const selected = idx === skillSelectedIndex;
              return (
                <li
                  key={entry.name}
                  role="button"
                  tabIndex={-1}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setSkillSelectedIndex(idx);
                    requestAnimationFrame(() => insertSkillToken(entry));
                  }}
                  className={cn(
                    'flex cursor-pointer flex-col gap-0.5 px-3 py-1.5',
                    selected ? 'bg-accent/15' : 'hover:bg-accent/8',
                  )}
                >
                  <span className={cn('font-mono text-sm', selected ? 'font-semibold' : 'font-normal')}>
                    {entry.name}
                  </span>
                  {entry.description.length > 0 && (
                    <span className="text-xs text-muted-foreground">{entry.description}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {/* Local meta commands, filtered by the runtime's handler catalog. */}
      {slashQuery !== null && (
        <div className="mb-2 overflow-hidden rounded-md border border-border bg-card shadow-md">
          <div className="flex items-center justify-between px-3 py-1.5 text-[11px] uppercase tracking-wide text-muted-foreground">
            <span>{t('Commands')}</span>
            <span className="text-xs font-semibold">{slashFiltered.length}</span>
          </div>
          {slashFiltered.length === 0 ? (
            <div className="px-3 py-2 text-xs text-muted-foreground">{t('No matching commands')}</div>
          ) : (
            <ul ref={slashListRef} data-one-box-list="slash" className="max-h-[40vh] divide-y divide-border overflow-y-auto">
              {slashFiltered.map((cmd, idx) => {
                const selected = idx === slashSelectedIndex;
                return (
                  <li
                    key={cmd.row.id}
                    data-one-box="slash" data-selected={selected} data-chat-command={cmd.row.id.startsWith('chat:') ? cmd.name : undefined}
                    role="button"
                    tabIndex={-1}
                    onMouseDown={(e) => {
                      // mouseDown — focus 이동 회피 (textarea 의 blur 가
                      // slashQuery 를 derived = null 으로 만들기 전 commit).
                      e.preventDefault();
                      setSlashSelectedIndex(idx);
                      commitSlashSelection(cmd);
                    }}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm',
                      selected ? 'bg-accent/15' : 'hover:bg-accent/8',
                    )}
                  >
                    <span className={cn(
                      'font-mono',
                      selected ? 'font-semibold text-foreground' : 'text-foreground/86',
                    )}>
                      {cmd.row.id.startsWith('chat:') ? `:${cmd.name}` : t(cmd.name)}
                    </span>
                    <small>{t(cmd.row.kind)}</small>
                    <span className="text-xs text-muted-foreground">{t(cmd.description)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {pageChips.length > 0 && <div className="mb-2 flex flex-wrap gap-2">
        {pageChips.map(page => <button type="button" key={page.id} data-one-box="chip" disabled={pagePending}
          className="max-w-full rounded-md border border-border bg-card px-2 py-1 text-left text-xs"
          aria-label={`${t('Remove page')}: ${page.title}`} onClick={() => setPageChips(previous => previous.filter(chip => chip.id !== page.id))}>
          <span>{page.title} · {new URL(page.url).hostname} ×</span>
          {!page.tabId && <small className="ml-2 text-muted-foreground">{t('Address and title only')}</small>}
        </button>)}
      </div>}
      <PicturesWaiting files={attachments} src={(a) => attachmentSrc(a.downloadUrl, config.baseUrl, config.token)} onRemove={onRemoveAttachment} onDraw={onDraw} onUndraw={onUndraw} onEarlier={onEarlier} />
      {attachments.some((a) => !onDraw || !a.mediaType?.startsWith('image/')) && (
        <ul className="mb-2 flex flex-wrap gap-1.5">
          {attachments.filter((a) => !onDraw || !a.mediaType?.startsWith('image/')).map((a) => {
            const isImage = typeof a.mediaType === 'string' && a.mediaType.startsWith('image/');
            return (
              <li
                key={a.id}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-1.5 py-0.5 text-[11px]"
                title={a.path ?? a.filename}
              >
                {isImage ? (
                  // eslint-disable-next-line @next/next/no-img-element -- daemon serves arbitrary user uploads, Image() optimisation isn't useful
                  <img
                    data-el="chat.composer.image"
                    src={attachmentSrc(a.downloadUrl, config.baseUrl, config.token)}
                    alt={a.filename}
                    className="h-6 w-6 rounded-sm object-cover"
                    loading="lazy"
                  />
                ) : (
                  <Paperclip className="h-3 w-3 text-muted-foreground" aria-hidden />
                )}
                <span className="max-w-[160px] truncate font-mono">{a.filename}</span>
                <span className="text-muted-foreground">{fmtKB(a.size)}</span>
                {onRemoveAttachment && (
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(a.id)}
                    aria-label={t('Remove {name}', { name: a.filename })}
                    className="rounded text-muted-foreground hover:text-rose-500"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <DraftFromElsewhere news={elsewhere.news} value={value} onTake={elsewhere.take} onClose={elsewhere.close} onClear={elsewhere.clear} />
      {/* One box: the words on top, the tools and Send under them. The box takes the focus ring, not the field inside it. */}
      <div className={cn('@container relative rounded-xl border border-input bg-surface-elevated transition-colors focus-within:border-ring/60 focus-within:ring-2 focus-within:ring-ring/25',
        phone && 'rounded-[28px] border-[#d5dae6] bg-card shadow-[0_2px_10px_#1d275114] dark:border-input', isMeta && 'border-accent bg-accent/10')} data-elanous-composer>
        {(selectedBot || recipientId) && <div className="flex flex-wrap gap-1.5 px-2.5 pt-2" data-elanous-composer-to>
          {selectedBot && <button type="button" className={TO_CHIP} aria-label={t('Remove bot recipient')}
            onClick={() => { setSelectedBot(null); setSeatError(''); }}><span className="truncate">@{botCallName(selectedBot.displayName)}</span><X className="size-4 shrink-0" aria-hidden /></button>}
          {recipientId && <button type="button" disabled={seatPending} className={TO_CHIP}
            aria-label={`${recipientId} 수신자 제거`} onClick={() => { setRecipientId(''); setSeatError(''); }}><span className="truncate">@{recipientId}</span><X className="size-4 shrink-0" aria-hidden /></button>}
        </div>}
        {phone ? <div className="flex items-end" data-elanous-composer-row>
          <button type="button" aria-label={t('More')} aria-expanded={more} onClick={() => setMore(!more)} className={`${ROW_BUTTON} ml-1 w-11 text-foreground`}><Plus aria-hidden /></button>
          {words}
          <button type="button" aria-label={t('Call a bot')} disabled={disabled || seatPending} onClick={callBot} className={`${ROW_BUTTON} w-[38px] text-muted-foreground`}><AtSign aria-hidden /></button>
          {dictation}
          <Button onClick={submit} disabled={nothing} size="icon" className="mx-1.5 mb-1.5 size-11 shrink-0 rounded-full" aria-label={t('Send')}><ArrowUp className="size-[22px]" /></Button>
          {more && <button type="button" tabIndex={-1} aria-label={t('Close')} onClick={() => setMore(false)} className="fixed inset-0 z-20 cursor-default" />}
          {/* It stays in the page while closed: the file picker and the sheet of the tool servers answer after it closed. */}
          <div data-elanous-composer-more hidden={!more} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setMore(false); } }}
            onClick={(event) => { if (!(event.target as Element).closest('[data-chat-context-room]')) setMore(false); }} className="absolute bottom-full left-0 z-30 mb-2 w-64 rounded-2xl border border-border bg-card p-2 shadow-lg">
            <FileAttachButton onAttached={onAttached} chatLimits onLocalFiles={onLocalFiles} onPicked={onPicked} named />
            {onDraw && <button type="button" data-elanous-draw onClick={() => onDraw()} className="flex min-h-11 w-full items-center gap-1 rounded p-1.5 text-left text-muted-foreground hover:bg-accent hover:text-foreground"><PenLine className="h-3.5 w-3.5" aria-hidden /><span>{t('Draw')}</span></button>}
            {onArea && <button type="button" data-elanous-area onClick={() => onArea()} className="flex min-h-11 w-full items-center gap-1 rounded p-1.5 text-left text-muted-foreground hover:bg-accent hover:text-foreground"><Crop className="h-3.5 w-3.5" aria-hidden /><span>{t('Capture a part')}</span></button>}
            <Link href="/quick" data-elanous-quick className="flex min-h-11 w-full items-center gap-1 rounded p-1.5 text-left text-muted-foreground hover:bg-accent hover:text-foreground"><Zap className="h-3.5 w-3.5" aria-hidden /><span>{t('Quick things')}</span></Link>
            {liveVoice && (
              <Button type="button" size="sm" variant="ghost" disabled={disabled || seatPending}
                aria-label="Start live voice" title="Start live voice"
                onClick={() => { void liveVoice.start().then(result => {
                  if (!result.microphone) setSeatError('Live voice is unavailable. Type your task instead.');
                }); }}>
                Live voice
              </Button>
            )}
            {tools}
          </div>
        </div> : <>
        {words}
        <div className="flex items-end gap-2 px-1.5 pb-1.5">
          {/* WEB-CHAT-MINIMAL-SURFACE (대표 11-17): one attach button (files and photos; the phone offers its camera
              from the same picker). Camera, note, voice memo and provider chips were removed
              (backup tag archive/pwa-pre-minimal-20261117). */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-0.5" data-elanous-composer-tools>
            <FileAttachButton onAttached={onAttached} chatLimits onLocalFiles={onLocalFiles} onPicked={onPicked} />
            {onDraw && <Button type="button" size="icon" variant="ghost" className="max-sm:size-11" data-elanous-draw aria-label={t('Draw')} title={t('Draw')} onClick={() => onDraw()}><PenLine className="h-4 w-4" aria-hidden /></Button>}
            {onArea && <Button type="button" size="icon" variant="ghost" className="max-sm:size-11" data-elanous-area aria-label={t('Capture a part')} title={t('Capture a part')} onClick={() => onArea()}><Crop className="h-4 w-4" aria-hidden /></Button>}
            {canSubmitBot && <Button type="button" size="icon" variant="ghost" className="max-sm:size-11" aria-label={t('Call a bot')} title={t('Call a bot')}
              disabled={disabled || seatPending} onClick={callBot}><AtSign className="h-4 w-4" aria-hidden /></Button>}
            {dictation}
            <LookButton />
            {liveVoice && (
              <button type="button" disabled={disabled || seatPending}
                className="inline-flex h-8 items-center justify-center rounded-md px-3 text-xs font-medium hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50"
                aria-label="Start live voice" title="Start live voice"
                onClick={() => { void liveVoice.start().then(result => {
                  if (!result.microphone) setSeatError('Live voice is unavailable. Type your task instead.');
                }); }}>
                Live voice
              </button>
            )}
            {tools}
          </div>
          <Button onClick={submit} disabled={nothing} size="icon" className="ml-auto shrink-0 rounded-full max-sm:size-11" aria-label={t('Send')}>
            <Send className="h-4 w-4" />
          </Button>
        </div>
        </>}
      </div>
      {isMeta && (
        <p className="mt-1 text-[11px] text-muted-foreground">
          meta command — handled locally, not sent to LLM
        </p>
      )}
    </div>
  );
}
