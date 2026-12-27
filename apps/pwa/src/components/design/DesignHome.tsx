'use client';

// DESIGN-RAIL-HOME (대표 12-12 · ELANOUS-DESIGN §2 · Figma xq2JyLt9 ED1 24:2) — the Design home the rail 🎨 Design opens:
// «무엇을 만들까요?» · start in words · five start cards · recent projects (the project's design boards) · start from a theme.
// Data = /v1/design/boards through lib/design/design-boards-client (the desktop design store · `.elanous/design`, not git).
// A card whose feature is not built yet says «곧» and is inert — never a dead click that pretends.
// DESIGN-PROJECT-SOURCE-ONE-1213 — the project is the folder the desktop has open (the same one «Send to Canvas» saves into ·
// resolveDesignRepository). No folder yet → plain words and ONE «폴더 열기» button (the shell's folder picker → the folder
// becomes the active project), never a config key name.
// Stable ids: data-el="design.home" and design.home.* on every interactive part.
// ⛔ Nothing here reads `window` during render (static export · hydration).

import { randomId } from '@/lib/random-id';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useIsDesktopApp } from '@/components/chat/use-stage-link';
import { pickFolderFromShell } from '@/lib/desktop-utilities';
import { DESIGN_PROJECT_FOLDER_KEY, openDesignProjectFolder } from '@/lib/design/open-design-folder';
import {
  createDesignBoard,
  copyDesignProject,
  createDesignBoardFromPrompt,
  designBoardHref,
  listDesignBoards,
  getDesignAsset,
  type DesignBoard,
  type DesignBoardRow,
  type DesignBoardsListReason,
  type DesignComponentRow,
} from '@/lib/design/design-boards-client';
import { canvasHref } from '@/lib/design/board-flow-view';
import { DesignThemeStart } from './DesignThemeStart';
import { StyleGuideReview, type StyleGuideRef } from './StyleGuideReview';
import { ComparisonGrid } from './DesignComparison';
import { nextState, type OneLineState } from '@/lib/design/one-line-flow';
import { runOneLine, type OneLineClient } from '@/lib/design/one-line-client';
import { designRunCall, designRunEvent } from '@/lib/design/design-run-client';
import { STYLE_KIT_USES, type StyleKitUse } from '../../../../../src/design/style-kit-by-use';

export type DesignHomeLang = 'ko' | 'en';

/** Screen words — Korean first, English second (same keys). */
export const DESIGN_HOME_WORDS = {
  ko: {
    title: '무엇을 만들까요?',
    placeholder: '예: «예약 앱 가입→결제 흐름이랑 화면 만들어줘»',
    send: '시작',
    recent: '최근 프로젝트',
    themes: 'Design system',
    soon: '곧',
    importGuide: 'WebClone에서 내보낸 JSON 두 개를 선택하세요. 측정한 대표 요소와 토큰을 분석 및 리디자인에 활용할 수 있습니다.',
    importAction: '캔버스로 가져오기',
    badJson: '선택한 파일을 JSON으로 읽을 수 없어요.',
    cancel: '취소',
    open: '열기',
    empty: '아직 디자인 프로젝트가 없어요 — 위에 한 줄로 시작하거나 «새 보드»를 누르세요.',
    loading: '불러오는 중…',
    created: '보드를 만들었어요',
    startsEmpty: 'AI 가 그리지 못해 빈 보드로 시작합니다. 설정에서 AI 연결을 확인한 뒤 다시 해 보세요.',
    createFailed: '보드를 만들지 못했어요',
    frames: '화면',
    steps: '단계',
    components: '프로젝트 컴포넌트',
    images: '프로젝트 그림',
    layers: '레이어',
    openFolder: '폴더 열기',
    openingFolder: '폴더를 여는 중…',
    openFolderInApp: 'Elanous 데스크톱 앱에서 폴더를 열 수 있어요.',
    openFolderFailed: '폴더를 열지 못했어요',
    reason: {
      'no-repository': '아직 열린 프로젝트 폴더가 없어요. 폴더를 하나 열면 보드와 브라우저에서 고른 요소가 그 폴더에 함께 저장돼요.',
      'no-directory': '열려 있던 프로젝트 폴더를 찾을 수 없어요 — 옮겨졌거나 지워졌을 수 있어요. 폴더를 다시 열어 주세요.',
      unreadable: '디자인 보드 파일 하나를 읽지 못했어요 — .elanous/design/boards 를 확인하세요.',
      offline: '이 컴퓨터의 Elanous 에 연결되지 않았어요. 잠시 뒤 다시 열어 보세요.',
    },
  },
  en: {
    title: 'What shall we make?',
    placeholder: 'e.g. «Make the sign-up → payment flow and screens for a booking app»',
    send: 'Start',
    recent: 'Recent projects',
    themes: 'Design system',
    soon: 'Soon',
    importGuide: 'Choose the two JSON files exported by WebClone. Use the measured elements and tokens for analysis and redesign.',
    importAction: 'Import to canvas',
    badJson: 'Could not read the selected files as JSON.',
    cancel: 'Cancel',
    open: 'Open',
    empty: 'No design projects yet — start with one line above or press «New board».',
    loading: 'Loading…',
    created: 'Board created',
    startsEmpty: 'The AI could not draw it, so this board starts empty. Check the AI connection in Settings, then try again.',
    createFailed: 'Could not create the board',
    frames: 'screens',
    steps: 'steps',
    components: 'Project components',
    images: 'Project images',
    layers: 'layers',
    openFolder: 'Open Folder',
    openingFolder: 'Opening the folder…',
    openFolderInApp: 'You can open a folder in the Elanous desktop app.',
    openFolderFailed: 'Could not open the folder',
    reason: {
      'no-repository': 'No project folder is open yet. Open a folder and its boards and the elements you pick in the browser are saved there together.',
      'no-directory': 'The project folder that was open can no longer be found — it may have been moved or deleted. Open a folder again.',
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
  { id: 'clone', emoji: '🌐', ko: '사이트 분석 가져오기', en: 'Import site analysis', ready: true },
  { id: 'copy', emoji: '📋', ko: '기존 프로젝트 복사', en: 'Copy an existing project', ready: true },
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
  | { readonly state: 'question'; readonly message: string }
  | { readonly state: 'done'; readonly id: string; readonly title: string; readonly href: string; /** the AI could not draw it */ readonly empty?: true }
  | { readonly state: 'error'; readonly message: string };

export interface DesignHomeViewProps {
  readonly lang?: DesignHomeLang;
  readonly boards: readonly DesignBoardRow[];
  /** The project's saved components (browser element menu «Save Component» · `.elanous/design/components`). */
  readonly components?: readonly DesignComponentRow[];
  readonly assets?: readonly string[];
  readonly onAsset?: (name: string) => void;
  readonly reason: DesignBoardsListReason;
  readonly loading?: boolean;
  readonly defaultSystemId?: string | null;
  readonly accessError?: string;
  /** No daemon on this page: the prompt and the start cards are disabled (the reason line says why). */
  readonly offline?: boolean;
  readonly create?: DesignHomeCreate;
  /** Start in words → a new board titled by the line. */
  readonly onStart?: (prompt: string, use?: StyleKitUse) => void;
  readonly oneLine?: OneLineState;
  readonly onMakeTwoVersions?: (prompt: string) => void;
  readonly onChooseVersion?: (id: string) => void;
  /** A ready start card. */
  readonly onCard?: (id: DesignStartCardId) => void;
  readonly onCopy?: (boardId: string) => void;
  /** «Start from a theme» block (the themes come from the daemon's 52 systems · see DesignThemeStart). */
  readonly themes?: ReactNode;
  readonly siteImport?: ReactNode;
  /** «폴더 열기» on the no-project line · absent = the line says where a folder can be opened (not the desktop app). */
  readonly onOpenFolder?: () => void;
  readonly openingFolder?: boolean;
  /** Why the last «폴더 열기» did not open a project (the picker or the daemon said no). */
  readonly openFolderError?: string | null;
}

/** The two list reasons that mean «there is no project folder to work in» — the line gets the «폴더 열기» button. */
export function needsProjectFolder(reason: DesignBoardsListReason): boolean {
  return reason === 'no-repository' || reason === 'no-directory';
}

/** Pure view — tests and the sim scene render it with real rows. */
export function DesignHomeView({ lang = 'ko', boards, components = [], assets = [], onAsset, reason, defaultSystemId, accessError, loading = false, offline = false, create = { state: 'idle' }, onStart, oneLine = { at: 'idle' }, onMakeTwoVersions, onChooseVersion, onCard, onCopy, themes, siteImport, onOpenFolder, openingFolder = false, openFolderError = null }: DesignHomeViewProps) {
  const w = DESIGN_HOME_WORDS[lang];
  const [prompt, setPrompt] = useState('');
  const [use, setUse] = useState<StyleKitUse | ''>('');
  const [askFolder, setAskFolder] = useState(false);
  const busy = create.state === 'busy' || offline || openingFolder;
  const start = (action: () => void) => {
    if (needsProjectFolder(reason)) { setAskFolder(true); return; }
    action();
  };
  const submit = () => {
    if (!prompt.trim() || busy) return;
    start(() => onStart?.(prompt, use || undefined));
  };
  return (
    <div data-el="design.home" className="mx-auto max-w-5xl space-y-8 px-6 py-8">
      <section className="space-y-4">
        <h1 data-el="design.home.title" className="text-2xl font-semibold tracking-tight">{w.title}</h1>
        {defaultSystemId && <p data-el="design.home.space-default">Space default design system: {defaultSystemId}</p>}
        {accessError && <p role="alert" data-el="design.home.space-error">{accessError}</p>}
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
          <select aria-label="Use" value={use} disabled={offline} onChange={(event) => setUse(event.target.value as StyleKitUse | '')}>
            <option value="">Choose a use</option>
            {STYLE_KIT_USES.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
          <button
            type="submit"
            data-el="design.home.prompt.send"
            disabled={busy || !prompt.trim()}
            className="rounded-full bg-foreground px-4 py-2 text-sm font-medium text-background disabled:opacity-40"
          >
            {w.send}
          </button>
        </form>
        {create.state === 'question' && (
          <p data-el="design.home.question" role="status" className="rounded-xl border border-border bg-card p-4 text-sm">{create.message}</p>
        )}
        {onMakeTwoVersions && <button type="button" data-el="design.home.make-two" className="rounded border px-4 py-2 text-sm disabled:opacity-50"
          disabled={busy || loading || reason !== null || !prompt.trim() || oneLine.at === 'working' || oneLine.at === 'compare'}
          onClick={() => onMakeTwoVersions(prompt.trim())}>Make two versions</button>}
        {!onMakeTwoVersions ? null : (offline || reason === 'offline') ? <p>Connect to the app to make two versions.</p>
          : needsProjectFolder(reason) ? <p>Open a project folder to make two versions.</p>
          : reason === 'unreadable' ? <p>The project could not be read. Open it again.</p> : null}
        {oneLine.at === 'working' && <p data-el="design.home.one-line.progress" role="status">{oneLine.step}</p>}
        {oneLine.at === 'needs-human' && <div data-el="design.home.one-line.needs-human" role="alert"><p>{oneLine.what}</p><p>{oneLine.next}</p></div>}
        {oneLine.at === 'compare' && <ComparisonGrid dataEl="design.home.one-line.compare">
          {oneLine.options.map(option => <article key={option.id} className="rounded border p-3"><h3>{option.title}</h3><p>{option.preview}</p>
            <button type="button" disabled={!onChooseVersion} onClick={() => onChooseVersion?.(option.id)}>Choose</button></article>)}
        </ComparisonGrid>}
        {oneLine.at === 'link' && <div data-el="design.home.one-line.link" className="rounded border p-3">
          {/^(https?:\/\/|\/(?!\/))/i.test(oneLine.url) ? <a href={oneLine.url}>{oneLine.url}</a> : <span>{oneLine.url}</span>}
          <p>Ends: {oneLine.endsAt}</p>
        </div>}
        <ul data-el="design.home.start" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {DESIGN_START_CARDS.map((card) => (
            <li key={card.id}>
              <button
                type="button"
                data-el={`design.home.start.${card.id}`}
                data-ready={card.ready ? 'true' : 'false'}
                aria-disabled={card.ready ? undefined : 'true'}
                disabled={!card.ready || busy}
                onClick={() => { if (card.ready) start(() => onCard?.(card.id)); }}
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
        {askFolder && needsProjectFolder(reason) && (
          <div data-el="design.home.folder-question" role="status" className="space-y-2 rounded-xl border border-border bg-card p-4 text-sm">
            <p>Choose or create a project folder to start.</p>
            {onOpenFolder ? <button type="button" disabled={openingFolder} onClick={onOpenFolder} className="rounded-full bg-foreground px-4 py-2 text-background disabled:opacity-40">{openingFolder ? w.openingFolder : w.openFolder}</button> : <p>{w.openFolderInApp}</p>}
            {openFolderError && <p role="alert">{w.openFolderFailed}: {openFolderError}</p>}
          </div>
        )}
        {siteImport}
        {create.state === 'done' && (
          <p data-el="design.home.created" className="text-sm">
            {w.created}: <Link href={create.href as never} className="font-medium underline underline-offset-4">{create.title} — {w.open}</Link>
            {create.empty && <span data-el="design.home.created-empty" role="status" className="mt-1 block">{w.startsEmpty}</span>}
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
          <div className="space-y-3">
            <p data-el="design.home.recent.empty" data-reason={reason ?? 'none'} className="text-sm text-muted-foreground">
              {reason ? w.reason[reason] : w.empty}
            </p>
            {needsProjectFolder(reason) && (onOpenFolder ? (
              <button
                type="button"
                data-el="design.home.open-folder"
                disabled={openingFolder || offline}
                onClick={() => onOpenFolder()}
                className="rounded-full bg-foreground px-4 py-2 text-sm font-medium text-background disabled:opacity-40"
              >
                {openingFolder ? w.openingFolder : w.openFolder}
              </button>
            ) : (
              <p data-el="design.home.open-folder.app-only" className="text-xs text-muted-foreground">{w.openFolderInApp}</p>
            ))}
            {openFolderError && (
              <p data-el="design.home.open-folder.error" className="rounded-md bg-error/10 p-2 text-sm text-error">{w.openFolderFailed}: {openFolderError}</p>
            )}
          </div>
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
                <Link href={`${designBoardHref(board.id)}#palette` as never} data-el={`design.home.palette.${board.id}`} className="text-sm underline">Theme and palette</Link>
                <button type="button" data-el={`design.home.copy.${board.id}`} disabled={busy || !onCopy} onClick={() => onCopy?.(board.id)} className="mt-2 rounded-md border border-border px-3 py-1 text-sm">Copy project</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {assets.length > 0 && (
        <section data-el="design.home.assets" className="space-y-3">
          <h2 className="text-sm font-semibold">{w.images}</h2>
          <ul>{assets.map(name => <li key={name}><button type="button" onClick={() => onAsset?.(name)} disabled={!onAsset}>{name}</button></li>)}</ul>
        </section>
      )}
      {components.length > 0 && (
        <section data-el="design.home.components" className="space-y-3">
          <h2 className="text-sm font-semibold">{w.components}</h2>
          <ul className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {components.map((component) => (
              <li
                key={component.id}
                data-el={`design.home.components.${component.id}`}
                className="truncate rounded-lg border border-border px-3 py-2 text-sm"
              >
                <span className="font-medium">{component.name}</span>
                <span className="text-xs text-muted-foreground"> · {component.layerCount} {w.layers}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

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
export async function loadDesignHomeState(client: Parameters<typeof listDesignBoards>[0] | null, homeOperationId?: string): Promise<{ boards: readonly DesignBoardRow[]; components: readonly DesignComponentRow[]; assets?: readonly string[]; reason: DesignBoardsListReason; defaultSystemId?: string | null; accessError?: string }> {
  if (!client) return { boards: [], components: [], reason: 'offline' };
  const got = await listDesignBoards(client, undefined, homeOperationId);
  return { boards: got.boards, components: got.components, assets: got.assets, reason: got.reason, ...(got.defaultSystemId ? { defaultSystemId: got.defaultSystemId } : {}), ...(got.accessError ? { accessError: got.accessError } : {}) };
}

/** «Make two versions» shows only when the product can finish it: nothing in the product provides `design.compare-cards@1` and
 *  `design.apply-to-code@1` yet, so the press stayed on «Drawing two versions» (real app 12-24). Turn on with those providers. */
const TWO_VERSIONS_READY = false;

/** Live container: lists the project's boards and creates new ones through the daemon. */
export function DesignHome({ lang = 'ko', twoVersions = TWO_VERSIONS_READY }: { readonly lang?: DesignHomeLang; readonly twoVersions?: boolean }) {
  const daemon = useOptionalDaemon();
  const client = daemon?.client ?? null;
  const desktop = useIsDesktopApp();
  const [openingFolder, setOpeningFolder] = useState(false);
  const [assetPreview, setAssetPreview] = useState<{ name: string; url: string } | null>(null);
  const [assetError, setAssetError] = useState('');
  useEffect(() => () => { if (assetPreview) URL.revokeObjectURL(assetPreview.url); }, [assetPreview]);
  const [openFolderError, setOpenFolderError] = useState<string | null>(null);
  const [list, setList] = useState<{ boards: readonly DesignBoardRow[]; components: readonly DesignComponentRow[]; assets?: readonly string[]; reason: DesignBoardsListReason; loading: boolean; defaultSystemId?: string | null; accessError?: string }>(
    { boards: [], components: [], reason: client ? null : 'offline', loading: !!client },
  );
  const [create, setCreate] = useState<DesignHomeCreate>({ state: 'idle' });
  const [oneLine, setOneLine] = useState<OneLineState>({ at: 'idle' });
  const oneLineBusy = useRef(false);
  const oneLineAbort = useRef<AbortController | null>(null);
  const storageKey = 'design.one-line.run';
  const homeOperationId = useRef<string | null>(null);

  const asked = useRef(0);
  const reload = useCallback(() => {
    if (!client) return;
    const ticket = ++asked.current;
    homeOperationId.current ??= randomId();
    void loadDesignHomeState(client, homeOperationId.current).then((got) => {
      if (ticket === asked.current) setList({ ...got, loading: false });
    });
  }, [client]);
  useEffect(reload, [reload]);

  const runDesign = useCallback(async (say: string, resume?: string, choice?: string) => {
    if (!client || oneLineBusy.current) return;
    oneLineBusy.current = true;
    const controller = new AbortController();
    oneLineAbort.current = controller;
    let pendingChoice = choice;
    const api: OneLineClient = {
      start: async text => {
        const made = await createDesignBoard(client, { title: boardTitleFromPrompt(text) });
        if (!made.ok) throw new Error(made.reason);
        reload();
        const run = await designRunCall(client, made.board.id, { action: 'one-line-start', ask: text }, controller.signal);
        const runId = `${made.board.id}/${run.runId}`;
        if (!controller.signal.aborted) {
          try { sessionStorage.setItem(storageKey, runId); } catch { /* storage unavailable */ }
        }
        return { runId };
      },
      state: async key => {
        const at = key.indexOf('/'), boardId = key.slice(0, at), runId = key.slice(at + 1);
        const pick = pendingChoice === 'A' || pendingChoice === 'B' ? pendingChoice : undefined;
        pendingChoice = undefined;
        const run = await designRunCall(client, boardId, pick ? { action: 'one-line-pick', runId, choice: pick } : { action: 'one-line-state', runId }, controller.signal);
        return designRunEvent(key, run, designBoardHref(boardId));
      },
    };
    try {
      // Two drafts by a model take minutes, not seconds: ten minutes, then one card that says what to do.
      const result = await runOneLine(say, api, setOneLine, { signal: controller.signal, pollMs: 1000, giveUpMs: 600000, resume });
      if (!controller.signal.aborted && (result.at === 'link' || result.at === 'needs-human')) {
        try { sessionStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
      }
    } finally { controller.abort(); if (oneLineAbort.current === controller) { oneLineAbort.current = null; oneLineBusy.current = false; } }
  }, [client, reload]);

  useEffect(() => {
    if (!client || !twoVersions) return;
    let runId: string | null = null;
    try { runId = sessionStorage.getItem(storageKey); } catch { /* storage unavailable */ }
    if (runId) void runDesign('', runId);
    return () => { oneLineAbort.current?.abort(); oneLineAbort.current = null; oneLineBusy.current = false; };
  }, [client, runDesign, twoVersions]);

  const chooseVersion = (id: string) => {
    if (oneLine.at !== 'compare' || oneLineBusy.current || !oneLine.options.some(option => option.id === id)) return;
    setOneLine(nextState(oneLine, { kind: 'choose', id }));
    void runDesign('', oneLine.runId, id);
  };
  const [showSiteImport, setShowSiteImport] = useState(false);
  const [styleGuide, setStyleGuide] = useState<StyleGuideRef | null>(null);
  const w = DESIGN_HOME_WORDS[lang];

  const copy = async (boardId: string) => {
    if (!client) return;
    setCreate({ state: 'busy' });
    const result = await copyDesignProject(client, boardId);
    if (!result.ok) { setCreate({ state: 'error', message: result.reason }); return; }
    window.location.assign(`/design?project=${encodeURIComponent(result.projectId)}`);
  };

  const make = async (title: string, canvas = false, empty = false) => {
    if (!client) return;
    setCreate({ state: 'busy' });
    const made = await createDesignBoard(client, canvas ? newCanvasInput(title) : { title });
    if (made.ok) {
      // The canvas editor (ED2) opens on the new board's one frame; until its screen ships the line is a plain link.
      const href = canvas ? canvasHref(made.board.id, made.board.frames[0]?.id ?? 'frame-1') : designBoardHref(made.board.id);
      setCreate({ state: 'done', id: made.board.id, title: made.board.title, href, ...(empty ? { empty: true as const } : {}) });
      reload();
    } else {
      const reason = DESIGN_HOME_WORDS[lang].reason[made.reason as keyof typeof DESIGN_HOME_WORDS.ko.reason];
      setCreate({ state: 'error', message: reason ?? made.errors?.join('; ') ?? made.reason });
    }
  };

  const startPrompt = async (prompt: string, selectedUse?: StyleKitUse) => {
    if (!client) return;
    setCreate({ state: 'busy' });
    const result = await createDesignBoardFromPrompt(client, prompt, 'web', selectedUse, styleGuide);
    if (!result.ok && result.reason === 'no-llm') {
      await make(boardTitleFromPrompt(prompt), false, true);
      return;
    }
    if (!result.ok) {
      setCreate({ state: 'error', message: result.errors?.join('; ') ?? result.reason });
    } else if ('question' in result) {
      setCreate({ state: 'question', message: result.question });
    } else {
      setCreate({ state: 'done', id: result.board.id, title: result.board.title, href: designBoardHref(result.board.id) });
      reload();
    }
  };

  const importSite = async (spec: File, tokens: File) => {
    if (!client) return;
    setCreate({ state: 'busy' });
    let pack: { spec: unknown; tokens: unknown };
    try {
      pack = { spec: JSON.parse(await spec.text()), tokens: JSON.parse(await tokens.text()) };
    } catch {
      setCreate({ state: 'error', message: w.badJson });
      return;
    }
    const request = { action: 'import-webclone', title: w.importAction, pack };
    const result = await createDesignBoard(client, request);
    if (!result.ok) {
      setCreate({ state: 'error', message: result.errors?.join('; ') ?? result.reason });
      return;
    }
    const { board } = result;
    setShowSiteImport(false);
    setCreate({
      state: 'done', id: board.id, title: board.title,
      href: board.frames[0] ? canvasHref(board.id, board.frames[0].id) : designBoardHref(board.id),
    });
    reload();
  };

  const openFolder = async () => {
    if (!client || openingFolder) return;
    setOpeningFolder(true);
    setOpenFolderError(null);
    try {
      const opened = await openDesignProjectFolder(client, () => pickFolderFromShell(DESIGN_PROJECT_FOLDER_KEY));
      if (opened && !opened.ok) setOpenFolderError(opened.message);
      if (opened?.ok) reload();
    } finally {
      setOpeningFolder(false);
    }
  };

  return (
    <>
    {assetError && <p role="alert">{assetError}</p>}
    {assetPreview && <figure><img src={assetPreview.url} alt={assetPreview.name} /><figcaption>{assetPreview.name}</figcaption></figure>}
    <DesignHomeView
      defaultSystemId={list.defaultSystemId}
      accessError={list.accessError}
      lang={lang}
      boards={list.boards}
      components={list.components}
      assets={list.assets}
      onAsset={client && list.boards[0] ? (name) => {
        setAssetError('');
        void getDesignAsset(client, list.boards[0]!.id, name).then(blob => setAssetPreview({ name, url: URL.createObjectURL(blob) }), error => setAssetError(error instanceof Error ? error.message : String(error)));
      } : undefined}
      reason={list.reason}
      loading={list.loading}
      offline={!client}
      create={create}
      onStart={(prompt, selectedUse) => void startPrompt(prompt, selectedUse)}
      oneLine={oneLine}
      onMakeTwoVersions={client && twoVersions ? (prompt) => void runDesign(prompt) : undefined}
      onChooseVersion={chooseVersion}
      onCard={(id) => {
        if (id === 'clone') setShowSiteImport(true);
        // The copy is of the open project: all its boards and its design system.
        if (id === 'copy') {
          const board = list.boards[0];
          if (board) void copy(board.id);
          else setCreate({ state: 'error', message: lang === 'ko' ? '복사할 보드가 없습니다. 보드를 먼저 만드세요.' : 'There is no board to copy yet. Make a board first.' });
        }
        if (id === 'board') void make(lang === 'ko' ? '새 보드' : 'New board');
        if (id === 'canvas') void make(lang === 'ko' ? '새 캔버스' : 'New canvas', true);
      }}
      siteImport={<>{client && <StyleGuideReview client={client} onSelect={setStyleGuide} />}{showSiteImport && (
        <form
          data-el="design.home.site-import"
          className="space-y-3 rounded-xl border border-border p-4 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            const files = new FormData(event.currentTarget);
            const spec = files.get('spec');
            const tokens = files.get('tokens');
            if (spec instanceof File && tokens instanceof File) void importSite(spec, tokens);
          }}
        >
          <p>{w.importGuide}</p>
          <fieldset disabled={!client || create.state === 'busy'} className="space-y-3">
            <label className="block">spec.json <input name="spec" type="file" accept=".json" required /></label>
            <label className="block">tokens.json <input name="tokens" type="file" accept=".json" required /></label>
            <div className="flex gap-2">
              <button type="submit" className="rounded-md bg-foreground px-4 py-2 text-background">{w.importAction}</button>
              <button type="button" className="rounded-md border border-border px-4 py-2" onClick={() => setShowSiteImport(false)}>{w.cancel}</button>
            </div>
          </fieldset>
        </form>
      )}</>}
      onCopy={(id) => void copy(id)}
      themes={<DesignThemeStart />}
      {...(desktop && client ? { onOpenFolder: () => void openFolder() } : {})}
      openingFolder={openingFolder}
      openFolderError={openFolderError}
    />
    </>
  );
}
