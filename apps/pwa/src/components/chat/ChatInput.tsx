'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Send, Paperclip, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { KoreanDictation } from './KoreanDictation';
import { ChatSnippets, expandSnippet, findSnippet } from './ChatSnippets';
import { isMetaCommand, META_COMMANDS } from '@/lib/chat-runtime';
import { SHARE_PREFILL_EVENT, takeSharePrefill } from '@/lib/share-prefill';
import { useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';
import { FileAttachButton } from '@/components/terminal/FileAttachButton';
import { useDaemon } from '@/components/providers/DaemonProvider';
import type { AttachmentMeta } from '@/lib/upload-attachment';
import {
  clearSnapshot,
  loadSnapshot,
  saveSnapshot,
  snapshotKey,
} from '@/lib/snapshot';
import type { AcpConnection, SeatSummary } from '@/lib/daemon-client';
import { debugLog } from '@/lib/debug';
import { randomId } from '@/lib/random-id';
import { createBrowserVoiceRouter } from '@/lib/browser-voice-command';
import { useIsDesktopApp } from './use-stage-link';
import { parseFillRequest, parseNotepadRequest, parseScreenCommand, submitDictatedScreenTask, type ScreenChatGate } from '@/lib/chat-screen-gate';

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

function filterSlashCommands(query: string): readonly { name: string; description: string }[] {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return META_COMMANDS;
  return META_COMMANDS.filter((c) => c.name.toLowerCase().startsWith(trimmed));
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
 *  no whitespace. */
function detectSlashQuery(value: string): string | null {
  if (!value.startsWith('/')) return null;
  if (/\s/.test(value)) return null;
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
  onSubmit: (text: string) => void;
  disabled?: boolean;
  /** More buttons beside attach and dictation. */
  tools?: ReactNode;
  /** WT-N-1b/2b — pending attachment queue rendered as removable chips
   *  above the textarea. Source of truth lives in ChatLayout so submit
   *  can drain the queue atomically with the user text. */
  attachments?: AttachmentMeta[];
  onAttached?: (entries: AttachmentMeta[]) => void;
  onRemoveAttachment?: (id: string) => void;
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
  prefill?: { text: string; id: number; replace?: boolean; restore?: boolean };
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

export function ChatInput({
  onSubmit,
  disabled,
  tools,
  attachments = EMPTY_ATTACHMENTS,
  onAttached,
  onRemoveAttachment,
  onLocalFiles,
  onListFiles,
  onListSkills,
  prefill,
  responseActive,
  writing = false,
  screenGate,
}: Props) {
  const t = useWords();
  // True while the draft holds dictated text (on-device recognition first); a manual edit does not clear it.
  const voiceDraftRef = useRef(false);
  const desktop = useIsDesktopApp();
  const voiceRouter = useRef(createBrowserVoiceRouter(line => {
    debugLog('voice.browser', { action: 'expand' });
    // The desktop's existing browser-widget transport.
    console.info(line);
  }));
  const { client, config, sessionId } = useDaemon();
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
  const [seatPending, setSeatPending] = useState(false);
  useEffect(() => {
    setSeats([]); setRecipientId(''); setMail([]); setSeatPending(false); setSeatError('');
    if (!sessionId || localFilesOnly || !config.baseUrl || !client?.connectAcp) return;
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
  const [value, setValue] = useState<string>(() => {
    const stash = loadSnapshot<string>(persistKey);
    return typeof stash === 'string' ? stash : '';
  });
  const valueRef = useRef(value);
  valueRef.current = value;
  const userEditedRef = useRef(false);
  const snippetAttemptRef = useRef(0);

  // DEMO-1121-WEBCHAT-LONG-TEXT — 긴 초안 폴드 · 응답 스트리밍 표시.
  // foldExpanded: 폴드 프리뷰 펼침 여부. awaitingResponse: responseActive 를
  // 주지 않은 소비자용 폴백 락 — 제출 직후 켜고 새 편집 시작(value>0)에서 끈다.
  const [foldExpanded, setFoldExpanded] = useState(false);
  const [awaitingResponse, setAwaitingResponse] = useState(false);
  const longDraft = value.length >= COMPOSER_FOLD_CHAR_THRESHOLD;
  const responseStreaming = responseActive ?? awaitingResponse;
  // 제출 직후(value='')에는 이 이펙트가 스트리밍 라인을 끄지 않는다.
  useEffect(() => {
    if (value.length > 0) setAwaitingResponse(false);
  }, [value]);

  // PWA Phase 1·E+H — promptHistory state (cross-session via localStorage).
  // historyIndex: -1 = current draft · 0+ = recall index.
  // historyDraft: pre-recall buffer (restore on -1 transition).
  const [promptHistory, setPromptHistory] = useState<string[]>(() => loadPromptHistory());
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const historyDraftRef = useRef<string>('');

  // PWA Phase 1·D — slash menu state. detectSlashQuery 결과를 derived
  // (매 render 평가) 으로 사용 · selectedIndex 만 별 state.
  const slashQuery = detectSlashQuery(value);
  const slashFiltered = slashQuery !== null ? filterSlashCommands(slashQuery) : [];
  const [slashSelectedIndex, setSlashSelectedIndex] = useState<number>(0);
  // slash menu 의 selection 이 query 변경 시 reset.
  useEffect(() => {
    setSlashSelectedIndex(0);
  }, [slashQuery]);

  // Only a committed selection addresses mail. Literal mentions remain ordinary chat text.
  const atQuery = detectTrailingToken(value, '@');
  const seatEntries = (!recipientId && atQuery !== null)
    ? seats.filter(s => [s.id, s.title].some(label => label.toLowerCase().startsWith(atQuery.toLowerCase())))
    : [];
  const [fileEntries, setFileEntries] = useState<FsPickerEntry[]>([]);
  const [atCwd, setAtCwd] = useState<string>('');
  const [atSelectedIndex, setAtSelectedIndex] = useState(0);
  useEffect(() => {
    if (atQuery === null || !onListFiles) return;
    let active = true;
    const handle = setTimeout(() => {
      onListFiles(atQuery).then((res) => {
        if (!active) return;
        setFileEntries(res.entries);
        setAtCwd(res.cwd);
      }).catch(() => { /* swallow */ });
    }, 200);
    return () => { active = false; clearTimeout(handle); };
  }, [atQuery, onListFiles]);
  useEffect(() => {
    if (atQuery === null) {
      setFileEntries([]);
      setAtCwd('');
    }
  }, [atQuery]);
  const visibleFileEntries = fileEntries.slice(0, 12);
  type AtPickerItem =
    | { kind: 'seat'; seat: SeatSummary }
    | { kind: 'file'; entry: FsPickerEntry };
  const atItems: AtPickerItem[] = [
    ...seatEntries.map((seat): AtPickerItem => ({ kind: 'seat', seat })),
    ...visibleFileEntries.map((entry): AtPickerItem => ({ kind: 'file', entry })),
  ];
  useEffect(() => setAtSelectedIndex(0), [atQuery]);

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
      toast.success(`📥 ${t('Received a share. Check it, then send.')}`);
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
      toast.success(`📥 ${t('Received a share. Check it, then send.')}`);
    };
    window.addEventListener(SHARE_PREFILL_EVENT, receiveSharePrefill);
    return () => window.removeEventListener(SHARE_PREFILL_EVENT, receiveSharePrefill);
  }, []);

  useEffect(() => {
    if (!prefill) return;
    // A restored snapshot or user keystroke is already the user's draft.
    // Leave the share handoff in sessionStorage so it can be recovered later.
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
  const submit = (): void => submitText(value);
  const submitText = (text: string): void => {
    if (disabled || seatPending) return;
    let trimmed = text.trim();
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
    const plainFill = !!screenGate && !voiceDraftRef.current && !!(parseFillRequest(trimmed) ?? parseNotepadRequest(trimmed)) && !attachments.length;
    if (screenGate && (voiceDraftRef.current || plainFill || parseScreenCommand(trimmed))) {
      void screenGate.submit({ text: trimmed, via: voiceDraftRef.current ? 'voice' : 'text' })
        .then(result => {
          if (result.state === 'busy') {
            setSeatError('A screen task is already running. Your draft is kept; try again when it finishes.');
            return;
          }
          if (plainFill && result.state === 'ignored') {
            void Promise.resolve(onSubmit(trimmed)).then(() => {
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
      if (!trimmed) { setSeatError('보낼 내용을 입력해 주세요'); return; }
      void sendMail(trimmed);
      return;
    }
    // Allow attachment-only sends (no body text) so the user can ship a
    // file with no caption — LLM still gets the path lines prepended.
    if (!trimmed && attachments.length === 0) return;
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
    onSubmit(trimmed);
    setValue('');
    valueRef.current = '';
    userEditedRef.current = false;
    clearSnapshot(persistKey);
  };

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
  const commitAtSelection = (): void => {
    if (atItems.length === 0) return;
    const idx = Math.min(Math.max(atSelectedIndex, 0), atItems.length - 1);
    const item = atItems[idx];
    if (item.kind === 'seat') insertSeatToken(item.seat);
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
      if (item.kind === 'seat') {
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
      commitSlashSelection(slashFiltered[idx]);
      return true;
    }
    return false;
  };

  const commitSlashSelection = (cmd = slashFiltered[Math.min(Math.max(slashSelectedIndex, 0), slashFiltered.length - 1)]): void => {
    if (cmd) setValue(`:${cmd.name} `);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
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
          const found = input.selectionEnd === caret ? findSnippet(original, caret, window.localStorage) : null;
          if (found) {
            e.preventDefault();
            setSeatError('');
            const attempt = ++snippetAttemptRef.current;
            void (async () => {
              try {
                const clipboard = found.template.includes('{{clipboard}}') ? await navigator.clipboard.readText() : '';
                if (attempt !== snippetAttemptRef.current || document.activeElement !== input || valueRef.current !== original || input.selectionStart !== caret || input.selectionEnd !== caret) return;
                const expanded = expandSnippet(found.template, new Date(), clipboard);
                const next = original.slice(0, found.start) + expanded.text + original.slice(caret);
                valueRef.current = next;
                userEditedRef.current = true;
                setValue(next);
                requestAnimationFrame(() => {
                  if (input.value === next && document.activeElement === input) input.setSelectionRange(found.start + expanded.cursor, found.start + expanded.cursor);
                });
              } catch { setSeatError('Could not read the clipboard. Your draft is unchanged.'); }
            })();
            return;
          }
        } catch { setSeatError('Could not read saved snippets.'); }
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
        const action = slashEnterAction(slashQuery, slashFiltered, slashSelectedIndex);
        if (action?.kind === 'run') submitText(action.line);
        else if (action) setValue(action.value);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashSelectedIndex((idx) => Math.max(0, idx - 1));
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashSelectedIndex((idx) => Math.min(slashFiltered.length - 1, idx + 1));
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

  return (
    <div className="border-t border-border/60 bg-background px-4 pb-4 pt-3">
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
      {recipientId && <button type="button" disabled={seatPending} className="mb-2 rounded-full bg-accent px-3 py-1 text-sm"
        aria-label={`${recipientId} 수신자 제거`} onClick={() => { setRecipientId(''); setSeatError(''); }}>@{recipientId} ×</button>}
      {seatAskMessages.map((message) => <p key={message.id} role="status" className="mb-2 rounded-md border border-border px-3 py-2 text-sm">{message.text}</p>)}
      {seatError && <p role="alert" className="mb-2 text-sm text-destructive">{seatError}</p>}
      {/* PWA Phase 4·F — reverse history search overlay (priority 최상위). */}
      {reverseSearchActive && (
        <div className="mb-2 overflow-hidden rounded-md border border-border bg-card shadow-md">
          <div className="flex items-center justify-between px-3 py-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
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
                <div className="px-3 py-1 text-[10px] text-muted-foreground">+ {reverseSearchMatches.length - 8} more (refine query)</div>
              )}
            </>
          )}
        </div>
      )}
      {seatEntries.length > 0 && <div aria-label="받는 자리" className="mb-2 flex flex-wrap gap-2">
        {seatEntries.map((entry, index) => <button type="button" key={entry.id}
          className={cn('rounded-md border px-3 py-2 text-sm', index === atSelectedIndex && 'bg-accent')}
          onMouseDown={e => e.preventDefault()} onClick={() => insertSeatToken(entry)}>
          @{entry.id} · {entry.title}
        </button>)}
      </div>}
      {/* PWA Phase 2·A — `@` file picker overlay. */}
      {atQuery !== null && fileEntries.length > 0 && (
        <div className="mb-2 overflow-hidden rounded-md border border-border bg-card shadow-md">
          <div className="flex items-center justify-between px-3 py-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
            <span title={atCwd}>📁 {atCwd.length > 48 ? '…' + atCwd.slice(-45) : atCwd}</span>
            <span className="text-xs font-semibold">{fileEntries.length}</span>
          </div>
          <ul className="divide-y divide-border">
            {visibleFileEntries.map((entry, idx) => {
              const selected = seatEntries.length + idx === atSelectedIndex;
              return (
                <li
                  key={entry.relPath}
                  role="button"
                  tabIndex={-1}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setAtSelectedIndex(seatEntries.length + idx);
                    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => insertFileToken(entry));
                    else insertFileToken(entry);
                  }}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm',
                    selected ? 'bg-accent/15' : 'hover:bg-accent/8',
                  )}
                >
                  <span className="text-xs">{entry.isDir ? '📂' : '📄'}</span>
                  <span className={cn('font-mono', selected ? 'font-semibold' : 'font-normal')}>
                    {entry.name}{entry.isDir ? '/' : ''}
                  </span>
                  {entry.isDir && (
                    <span className="ml-auto text-[10px] uppercase text-muted-foreground">dir</span>
                  )}
                </li>
              );
            })}
          </ul>
          {fileEntries.length > 12 && (
            <div className="px-3 py-1 text-[10px] text-muted-foreground">+ {fileEntries.length - 12} more (refine query)</div>
          )}
        </div>
      )}
      {/* PWA Phase 2·B — `$` skill picker overlay. */}
      {skillQuery !== null && skillEntries.length > 0 && (
        <div className="mb-2 overflow-hidden rounded-md border border-border bg-card shadow-md">
          <div className="flex items-center justify-between px-3 py-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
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
          <div className="flex items-center justify-between px-3 py-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
            <span>slash commands</span>
            <span className="text-xs font-semibold">{slashFiltered.length}</span>
          </div>
          {slashFiltered.length === 0 ? (
            <div className="px-3 py-2 text-xs text-muted-foreground">{t('No such command')}</div>
          ) : (
            <ul className="divide-y divide-border">
              {slashFiltered.map((cmd, idx) => {
                const selected = idx === slashSelectedIndex;
                return (
                  <li
                    key={cmd.name}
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
                      :{cmd.name}
                    </span>
                    <span className="text-xs text-muted-foreground">{cmd.description}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {attachments.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-1.5">
          {attachments.map((a) => {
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
      {/* 폰 폭(2026-09-30 실측 390px): 도구 묶음이 한 줄을 다 먹어 입력칸이 손가락 폭으로 줄었다 →
          좁은 화면에선 도구를 윗줄 전체 폭으로, 입력칸·보내기를 아랫줄로.
          The box asks for 160 px, so the column's own width decides, not the window's: beside a terminal it wraps on a wide window too. */}
      <div className="@container relative flex flex-wrap items-end gap-2">
        {/* WEB-CHAT-MINIMAL-SURFACE (대표 11-17): one attach button (files and photos; the phone offers its camera
            from the same picker). Camera, note, voice memo and provider chips were removed
            (backup tag archive/pwa-pre-minimal-20261117). */}
        {/* Three buttons wide: a fourth tool goes above them, beside the two-line box, so the box keeps its place. In a narrow column the send button stands in the tools' row and the box has its own: two rows, not three. */}
        <div className="flex max-w-[8.75rem] shrink-0 flex-wrap-reverse items-center gap-x-0.5 pb-1 @max-[22rem]:max-w-full" data-elanous-composer-tools>
          <FileAttachButton onAttached={onAttached} chatLimits onLocalFiles={onLocalFiles} />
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
          {tools}
        </div>
        <ChatSnippets />
        <textarea
          value={value}
          onChange={(e) => {
            userEditedRef.current = true;
            if (!e.target.value.trim()) voiceDraftRef.current = false;
            setValue(e.target.value);
          }}
          onKeyDown={onKey}
          placeholder={t(writing ? 'What to send next' : 'Message Elanous · :help for commands')}
          rows={2}
          disabled={disabled || seatPending}
          className={cn(
            'min-h-[44px] max-h-[180px] min-w-0 shrink grow basis-40 @max-[22rem]:order-1 @max-[22rem]:basis-full resize-y rounded-xl border border-input bg-surface-elevated px-3.5 py-2.5 text-sm leading-6 placeholder:text-muted-foreground/80 transition-colors focus:border-ring/60 focus:outline-none focus:ring-2 focus:ring-ring/25',
            isMeta && 'border-accent text-accent-foreground bg-accent/10',
            disabled && 'opacity-60',
          )}
        />
        <Button onClick={submit} disabled={disabled || seatPending || (!value.trim() && attachments.length === 0)} size="icon" className="mb-1 rounded-full @max-[22rem]:ml-auto" aria-label={t('Send')}>
          <Send className="h-4 w-4" />
        </Button>
      </div>
      {isMeta && (
        <p className="mt-1 text-[11px] text-muted-foreground">
          meta command — handled locally, not sent to LLM
        </p>
      )}
    </div>
  );
}
