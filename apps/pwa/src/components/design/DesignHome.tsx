'use client';

// DESIGN-RAIL-HOME (대표 12-12 · ELANOUS-DESIGN §2 · Figma xq2JyLt9 ED1 24:2) — the Design home the rail 🎨 Design opens:
// «무엇을 만들까요?» · start in words · five start cards · recent projects (the project's design boards) · start from a theme.
// Data = /v1/design/boards through lib/design/design-boards-client (the desktop design store · `.elanous/design`, not git).
// A card whose feature is not built yet says «곧» and is inert — never a dead click that pretends.
// Stable ids: data-el="design.home" and design.home.* on every interactive part.
// ⛔ Nothing here reads `window` during render (static export · hydration).

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import {
  createDesignBoard,
  designBoardHref,
  listDesignBoards,
  type DesignBoard,
  type DesignBoardRow,
  type DesignBoardsListReason,
} from '@/lib/design/design-boards-client';
import { canvasHref } from '@/lib/design/board-flow-view';
import { DesignThemeStart } from './DesignThemeStart';

export type DesignHomeLang = 'ko' | 'en';

/** Screen words — Korean first, English second (same keys). */
export const DESIGN_HOME_WORDS = {
  ko: {
    title: '무엇을 만들까요?',
    placeholder: '예: «예약 앱 가입→결제 흐름이랑 화면 만들어줘»',
    send: '시작',
    recent: '최근 프로젝트',
    themes: '테마로 시작',
    soon: '곧',
    open: '열기',
    empty: '아직 디자인 프로젝트가 없어요 — 위에 한 줄로 시작하거나 «새 보드»를 누르세요.',
    loading: '불러오는 중…',
    created: '보드를 만들었어요',
    createFailed: '보드를 만들지 못했어요',
    frames: '화면',
    steps: '단계',
    reason: {
      'no-repository': '프로젝트 폴더를 찾지 못했어요 — 설정의 기본 저장소(harness.defaultRepo)를 확인하세요.',
      'no-directory': '설정된 프로젝트 폴더가 없어요 — 경로를 확인하세요.',
      unreadable: '디자인 보드 파일 하나를 읽지 못했어요 — .elanous/design/boards 를 확인하세요.',
      offline: '이 컴퓨터의 Elanous 에 연결되지 않았어요. 잠시 뒤 다시 열어 보세요.',
    },
  },
  en: {
    title: 'What shall we make?',
    placeholder: 'e.g. «Make the sign-up → payment flow and screens for a booking app»',
    send: 'Start',
    recent: 'Recent projects',
    themes: 'Start from a theme',
    soon: 'Soon',
    open: 'Open',
    empty: 'No design projects yet — start with one line above or press «New board».',
    loading: 'Loading…',
    created: 'Board created',
    createFailed: 'Could not create the board',
    frames: 'screens',
    steps: 'steps',
    reason: {
      'no-repository': 'No project folder found — check the default repository (harness.defaultRepo) in Settings.',
      'no-directory': 'The configured project folder does not exist — check the path.',
      unreadable: 'One design board file could not be read — check .elanous/design/boards.',
      offline: 'Could not reach Elanous on this computer. Try again in a moment.',
    },
  },
} as const;

export type DesignStartCardId = 'canvas' | 'board' | 'clone' | 'copy' | 'figma';

/** The five start cards in Figma order. `ready: false` = drawn with «곧», inert. */
export const DESIGN_START_CARDS: readonly { readonly id: DesignStartCardId; readonly emoji: string; readonly ko: string; readonly en: string; readonly ready: boolean }[] = [
  { id: 'canvas', emoji: '🎨', ko: '새 캔버스', en: 'New canvas', ready: true },
  { id: 'board', emoji: '🗺️', ko: '새 보드 (플로우)', en: 'New board (flow)', ready: true },
  { id: 'clone', emoji: '🌐', ko: '사이트에서 시작 (클론)', en: 'Start from a site (clone)', ready: false },
  { id: 'copy', emoji: '📋', ko: '기존 프로젝트 복사', en: 'Copy an existing project', ready: false },
  { id: 'figma', emoji: '🔄', ko: 'Figma 파일 열기', en: 'Open a Figma file', ready: false },
];

/** A board's day in the viewer's own time zone (the store keeps UTC ISO; a 09:00 KST board is «today», not yesterday). */
export function localDay(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** «새 캔버스»: a board with one screen step and its frame, so the canvas editor has a frame to open. */
export function newCanvasInput(title: string): { title: string; steps: DesignBoard['steps']; frames: DesignBoard['frames'] } {
  return {
    title,
    steps: [{ id: 'screen-1', title, kind: 'screen', frameId: 'frame-1', nextStepIds: [] }],
    frames: [{ id: 'frame-1', title, stepId: 'screen-1', device: 'web', width: 1440, height: 900, layers: [] }],
  };
}

/** A board title from the first words of a «start in words» line. */
export function boardTitleFromPrompt(prompt: string): string {
  const line = prompt.replace(/\s+/g, ' ').trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

export type DesignHomeCreate =
  | { readonly state: 'idle' }
  | { readonly state: 'busy' }
  | { readonly state: 'done'; readonly id: string; readonly title: string; readonly href: string }
  | { readonly state: 'error'; readonly message: string };

export interface DesignHomeViewProps {
  readonly lang?: DesignHomeLang;
  readonly boards: readonly DesignBoardRow[];
  readonly reason: DesignBoardsListReason;
  readonly loading?: boolean;
  /** No daemon on this page: the prompt and the start cards are disabled (the reason line says why). */
  readonly offline?: boolean;
  readonly create?: DesignHomeCreate;
  /** Start in words → a new board titled by the line. */
  readonly onStart?: (prompt: string) => void;
  /** A ready start card. */
  readonly onCard?: (id: DesignStartCardId) => void;
  /** «Start from a theme» block (the themes come from the daemon's 52 systems · see DesignThemeStart). */
  readonly themes?: ReactNode;
}

/** Pure view — tests and the sim scene render it with real rows. */
export function DesignHomeView({ lang = 'ko', boards, reason, loading = false, offline = false, create = { state: 'idle' }, onStart, onCard, themes }: DesignHomeViewProps) {
  const w = DESIGN_HOME_WORDS[lang];
  const [prompt, setPrompt] = useState('');
  const busy = create.state === 'busy' || offline;
  const submit = () => {
    if (!prompt.trim() || busy) return;
    onStart?.(prompt);
  };
  return (
    <div data-el="design.home" className="mx-auto max-w-5xl space-y-8 px-6 py-8">
      <section className="space-y-4">
        <h1 data-el="design.home.title" className="text-2xl font-semibold tracking-tight">{w.title}</h1>
        <form
          data-el="design.home.prompt"
          className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2"
          onSubmit={(event) => { event.preventDefault(); submit(); }}
        >
          <input
            data-el="design.home.prompt.input"
            aria-label={w.title}
            value={prompt}
            disabled={offline}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={w.placeholder}
            className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none placeholder:text-muted-foreground"
          />
          <button
            type="submit"
            data-el="design.home.prompt.send"
            disabled={busy || !prompt.trim()}
            className="rounded-full bg-foreground px-4 py-2 text-sm font-medium text-background disabled:opacity-40"
          >
            {w.send}
          </button>
        </form>
        <ul data-el="design.home.start" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {DESIGN_START_CARDS.map((card) => (
            <li key={card.id}>
              <button
                type="button"
                data-el={`design.home.start.${card.id}`}
                data-ready={card.ready ? 'true' : 'false'}
                aria-disabled={card.ready ? undefined : 'true'}
                disabled={!card.ready || busy}
                onClick={() => { if (card.ready) onCard?.(card.id); }}
                className="flex h-20 w-full items-start justify-between gap-2 rounded-xl border border-border bg-muted/40 p-3 text-left text-sm font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span>{card.emoji} {card[lang]}</span>
                {!card.ready && (
                  <span data-el={`design.home.start.${card.id}.soon`} className="shrink-0 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                    {w.soon}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
        {create.state === 'done' && (
          <p data-el="design.home.created" className="text-sm">
            {w.created}: <Link href={create.href as never} className="font-medium underline underline-offset-4">{create.title} — {w.open}</Link>
          </p>
        )}
        {create.state === 'error' && (
          <p data-el="design.home.create-error" className="rounded-md bg-error/10 p-2 text-sm text-error">{w.createFailed}: {create.message}</p>
        )}
      </section>

      <section data-el="design.home.recent" className="space-y-3">
        <h2 className="text-sm font-semibold">{w.recent}</h2>
        {loading ? (
          <p className="text-sm text-muted-foreground">{w.loading}</p>
        ) : boards.length === 0 ? (
          <p data-el="design.home.recent.empty" data-reason={reason ?? 'none'} className="text-sm text-muted-foreground">
            {reason ? w.reason[reason] : w.empty}
          </p>
        ) : (
          <ul className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {boards.map((board) => (
              <li key={board.id}>
                <Link
                  href={designBoardHref(board.id) as never}
                  data-el={`design.home.recent.${board.id}`}
                  className="block space-y-2 rounded-xl border border-border p-2 hover:bg-muted/50"
                >
                  <span className="block h-28 rounded-lg bg-muted" aria-hidden />
                  <span className="block truncate text-sm font-medium">{board.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {board.device} · {board.frameCount} {w.frames} · {board.stepCount} {w.steps} · {localDay(board.updatedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {themes && (
        <section data-el="design.home.themes" className="space-y-3">
          <h2 className="text-sm font-semibold">{w.themes}</h2>
          {themes}
        </section>
      )}
    </div>
  );
}

/** The home's list state from the daemon — the one read the live container and the sim scene both use. */
export async function loadDesignHomeState(client: Parameters<typeof listDesignBoards>[0] | null): Promise<{ boards: readonly DesignBoardRow[]; reason: DesignBoardsListReason }> {
  if (!client) return { boards: [], reason: 'offline' };
  const got = await listDesignBoards(client);
  return { boards: got.boards, reason: got.reason };
}

/** Live container: lists the project's boards and creates new ones through the daemon. */
export function DesignHome({ lang = 'ko' }: { readonly lang?: DesignHomeLang }) {
  const daemon = useOptionalDaemon();
  const client = daemon?.client ?? null;
  const [list, setList] = useState<{ boards: readonly DesignBoardRow[]; reason: DesignBoardsListReason; loading: boolean }>(
    { boards: [], reason: client ? null : 'offline', loading: !!client },
  );
  const [create, setCreate] = useState<DesignHomeCreate>({ state: 'idle' });
  const asked = useRef(0);

  const reload = useCallback(() => {
    if (!client) return;
    const ticket = ++asked.current;
    void loadDesignHomeState(client).then((got) => {
      if (ticket === asked.current) setList({ boards: got.boards, reason: got.reason, loading: false });
    });
  }, [client]);
  useEffect(reload, [reload]);

  const make = async (title: string, canvas = false) => {
    if (!client) return;
    setCreate({ state: 'busy' });
    const made = await createDesignBoard(client, canvas ? newCanvasInput(title) : { title });
    if (made.ok) {
      // The canvas editor (ED2) opens on the new board's one frame; until its screen ships the line is a plain link.
      const href = canvas ? canvasHref(made.board.id, made.board.frames[0]?.id ?? 'frame-1') : designBoardHref(made.board.id);
      setCreate({ state: 'done', id: made.board.id, title: made.board.title, href });
      reload();
    } else {
      const reason = DESIGN_HOME_WORDS[lang].reason[made.reason as keyof typeof DESIGN_HOME_WORDS.ko.reason];
      setCreate({ state: 'error', message: reason ?? made.errors?.join('; ') ?? made.reason });
    }
  };

  return (
    <DesignHomeView
      lang={lang}
      boards={list.boards}
      reason={list.reason}
      loading={list.loading}
      offline={!client}
      create={create}
      onStart={(prompt) => void make(boardTitleFromPrompt(prompt))}
      onCard={(id) => {
        if (id === 'board') void make(lang === 'ko' ? '새 보드' : 'New board');
        if (id === 'canvas') void make(lang === 'ko' ? '새 캔버스' : 'New canvas', true);
      }}
      themes={<DesignThemeStart />}
    />
  );
}
