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
import { ProjectDocsCards, ProjectDocsLink, useProjectDocs } from './docs/DocsDoor';
import type { ProjectDocsRow } from '@/lib/design/project-docs';
import { withProject } from '@/lib/design/design-project';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useIsDesktopApp } from '@/components/chat/use-stage-link';
import { pickFolderFromShell } from '@/lib/desktop-utilities';
import { DESIGN_PROJECT_FOLDER_KEY, openDesignProjectFolder } from '@/lib/design/open-design-folder';
import {
  applyDesignSystem,
  createDesignBoard,
  copyDesignProject,
  createDesignBoardFromPrompt,
  type DesignExamples,
  designBoardHref,
  designStudioHref,
  changeDesignDocument,
  listDesignBoards,
  type DesignDocumentAction,
  getDesignAsset,
  type DesignBoard,
  chooseDesignCloud, type DesignBoardRow, type DesignCloudState,
  type DesignBoardsListReason,
  type DesignComponentRow,
} from '@/lib/design/design-boards-client';
import { startDrawing } from '@/lib/design/first-wish';
import { CloudQuestion } from './CloudChoice';
import { CloudLines } from './CloudLines';
import { DocumentCards } from './DocumentCards';
import { useKorean, useWords } from '@/lib/screen-words';
import { isPicture, startFromPicture } from '@/lib/design/capture-start';
import { DESIGN_SYSTEM_NAMES_KO } from '@/lib/words/design-system-names';
import type { DesignDirectionView } from '@/nexus/client';
import { startInTheme } from '../../../../../src/design/theme-start';
import { DesignThemeStart } from './DesignThemeStart';
import { StyleGuideReview, type StyleGuideRef } from './StyleGuideReview';
import { ComparisonGrid } from './DesignComparison';
import { nextState, type OneLineState } from '@/lib/design/one-line-flow';
import { runOneLine, type OneLineClient } from '@/lib/design/one-line-client';
import { designRunCall, designRunEvent } from '@/lib/design/design-run-client';
import { STYLE_KIT_USES, type StyleKitUse } from '../../../../../src/design/style-kit-by-use';
import { openAppPage } from '@/lib/app-page';
import { usePackOpen } from './docs/PackDrop';
import { PackLook } from './docs/PackLook';
import type { OpenPack } from '../../../../../src/design/docs/pack/pack-open';

export type DesignHomeLang = 'ko' | 'en';

/** Screen words — Korean first, English second (same keys). */
export const DESIGN_HOME_WORDS = {
  ko: {
    title: '무엇을 만들까요?',
    use: '쓰임',
    placeholder: '예: «예약 앱 가입→결제 흐름이랑 화면 만들어줘»',
    send: '시작',
    recent: '문서',
    themes: '디자인 시스템',
    soon: '곧',
    open: '열기',
    empty: '아직 디자인 프로젝트가 없어요 — 위에 한 줄로 시작하거나 «새 캔버스»를 누르세요.',
    loading: '불러오는 중…',
    created: '보드를 만들었어요',
    startsEmpty: 'AI 가 그리지 못해 빈 보드로 시작합니다. AI 를 연결한 뒤 위에서 «시작»을 다시 눌러 주세요.',
    connectAi: 'AI 연결하기',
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
    use: 'Use',
    title: 'What shall we make?',
    placeholder: 'e.g. «Make the sign-up → payment flow and screens for a booking app»',
    send: 'Start',
    recent: 'Documents',
    themes: 'Design system',
    soon: 'Soon',
    open: 'Open',
    empty: 'No design projects yet — start with one line above or press «New canvas».',
    loading: 'Loading…',
    created: 'Board created',
    startsEmpty: 'The AI could not draw it, so this board starts empty. Connect an AI, then press «Start» above again.',
    connectAi: 'Connect an AI',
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

export type DesignStartCardId = 'canvas' | 'clone' | 'copy' | 'figma';

/** The start cards in Figma order. `ready: false` = drawn with «곧», inert. */
export const DESIGN_START_CARDS: readonly { readonly id: DesignStartCardId; readonly emoji: string; readonly ko: string; readonly en: string; readonly ready: boolean }[] = [
  { id: 'canvas', emoji: '🎨', ko: '새 캔버스', en: 'New canvas', ready: true },
  { id: 'clone', emoji: '🌐', ko: '화면 캡처로 시작', en: 'Start from a screen capture', ready: true },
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
  | { readonly state: 'done'; readonly id: string; readonly title: string; readonly href: string; /** the AI could not draw it */ readonly empty?: true; readonly examples?: DesignExamples }
  | { readonly state: 'error'; readonly message: string };

export interface DesignHomeViewProps {
  readonly lang?: DesignHomeLang;
  readonly boards: readonly DesignBoardRow[];
  /** The projects that have documents, the last changed first. */
  readonly projects?: readonly ProjectDocsRow[];
  /** The project's saved components (browser element menu «Save Component» · `.elanous/design/components`). */
  readonly components?: readonly DesignComponentRow[];
  readonly assets?: readonly string[];
  readonly onAsset?: (name: string) => void;
  readonly reason: DesignBoardsListReason;
  readonly loading?: boolean;
  readonly defaultSystemId?: string | null;
  readonly accessError?: string;
  readonly cloud?: DesignCloudState;
  readonly onCloud?: (account: string, on: boolean) => void;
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
  readonly onDocument?: (boardId: string, action: DesignDocumentAction) => void;
  /** «Start from a theme» block (the themes come from the daemon's 52 systems · see DesignThemeStart). */
  readonly themes?: ReactNode;
  readonly siteImport?: ReactNode;
  /** «Open a project file», beside the ways to start, and why one did not open. */
  readonly packOpen?: ReactNode;
  readonly packError?: ReactNode;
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
export function DesignHomeView({ lang = 'ko', boards, projects = [], components = [], assets = [], onAsset, reason, defaultSystemId, accessError, cloud, onCloud, loading = false, offline = false, create = { state: 'idle' }, onStart, oneLine = { at: 'idle' }, onMakeTwoVersions, onChooseVersion, onCard, onCopy, onDocument, themes, siteImport, packOpen, packError, onOpenFolder, openingFolder = false, openFolderError = null }: DesignHomeViewProps) {
  const w = DESIGN_HOME_WORDS[lang];
  const t = useWords();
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
    <div data-el="design.home" className="mx-auto max-w-5xl space-y-6 px-6 py-6">
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h1 data-el="design.home.title" className="text-xl font-semibold">{w.title}</h1>
          <ProjectDocsLink rows={projects} />
        </div>
        {defaultSystemId && <p data-el="design.home.space-default">{t('Style this space uses:')} {defaultSystemId}</p>}
        {accessError && <p role="alert" data-el="design.home.space-error">{accessError}</p>}
        <form
          data-el="design.home.prompt"
          className="flex items-center gap-2 rounded-lg border border-input bg-card py-1.5 pl-3 pr-1.5"
          onSubmit={(event) => { event.preventDefault(); submit(); }}
        >
          <input
            data-el="design.home.prompt.input"
            aria-label={w.title}
            value={prompt}
            disabled={offline}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={w.placeholder}
            className="min-w-0 flex-1 bg-transparent py-1 text-sm outline-none placeholder:text-muted-foreground"
          />
          <select aria-label={t('Use')} value={use} disabled={offline} onChange={(event) => setUse(event.target.value as StyleKitUse | '')}>
            <option value="">{w.use}</option>
            {STYLE_KIT_USES.map((item) => <option key={item} value={item}>{t(item)}</option>)}
          </select>
          <button
            type="submit"
            data-el="design.home.prompt.send"
            disabled={busy || !prompt.trim()}
            className="h-8 rounded-lg bg-foreground px-3 text-[13px] font-medium text-background disabled:opacity-40"
          >
            {w.send}
          </button>
        </form>
        {create.state === 'question' && (
          <p data-el="design.home.question" role="status" className="rounded-lg border border-border bg-card p-4 text-sm">{create.message}</p>
        )}
        {onMakeTwoVersions && <button type="button" data-el="design.home.make-two" className="h-8 rounded-lg border border-input bg-card px-3 text-[13px] font-medium disabled:opacity-50"
          disabled={busy || loading || reason !== null || !prompt.trim() || oneLine.at === 'working' || oneLine.at === 'compare'}
          onClick={() => onMakeTwoVersions(prompt.trim())}>{t('Make two versions')}</button>}
        {!onMakeTwoVersions ? null : (offline || reason === 'offline') ? <p className="text-sm text-muted-foreground">{t('Connect to the app to make two versions.')}</p>
          : needsProjectFolder(reason) ? <p className="text-sm text-muted-foreground">{t('Open a project folder to make two versions.')}</p>
          : reason === 'unreadable' ? <p className="text-sm text-muted-foreground">{t('The project could not be read. Open it again.')}</p> : null}
        {oneLine.at === 'working' && <p data-el="design.home.one-line.progress" role="status">{oneLine.step}</p>}
        {oneLine.at === 'needs-human' && <div data-el="design.home.one-line.needs-human" role="alert"><p>{oneLine.what}</p><p>{oneLine.next}</p></div>}
        {oneLine.at === 'compare' && <ComparisonGrid dataEl="design.home.one-line.compare">
          {oneLine.options.map(option => <article key={option.id} className="rounded border p-3"><h3>{option.title}</h3><p>{option.preview}</p>
            <button type="button" disabled={!onChooseVersion} onClick={() => onChooseVersion?.(option.id)}>{t('Choose')}</button></article>)}
        </ComparisonGrid>}
        {oneLine.at === 'link' && <div data-el="design.home.one-line.link" className="rounded border p-3">
          {/^(https?:\/\/|\/(?!\/))/i.test(oneLine.url) ? <a href={oneLine.url}>{oneLine.url}</a> : <span>{oneLine.url}</span>}
          <p>{t('Ends:')} {oneLine.endsAt}</p>
        </div>}
        <ul data-el="design.home.start" className="flex flex-wrap gap-2">
          {DESIGN_START_CARDS.filter((card) => card.ready).map((card) => (
            <li key={card.id}>
              <button
                type="button"
                data-el={`design.home.start.${card.id}`}
                data-ready={card.ready ? 'true' : 'false'}
                aria-disabled={card.ready ? undefined : 'true'}
                disabled={!card.ready || busy}
                onClick={() => { if (card.ready) start(() => onCard?.(card.id)); }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-[13px] font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
              >
                {card[lang]}
              </button>
            </li>
          ))}
          {packOpen && <li>{packOpen}</li>}
        </ul>
        {packError}
        {askFolder && needsProjectFolder(reason) && (
          <div data-el="design.home.folder-question" role="status" className="space-y-2 rounded-lg border border-border bg-card p-4 text-sm">
            <p>{t('Choose or create a project folder to start.')}</p>
            {onOpenFolder ? <button type="button" disabled={openingFolder} onClick={onOpenFolder} className="rounded-full bg-foreground px-4 py-2 text-background disabled:opacity-40">{openingFolder ? w.openingFolder : w.openFolder}</button> : <p>{w.openFolderInApp}</p>}
            {openFolderError && <p role="alert">{w.openFolderFailed}: {openFolderError}</p>}
          </div>
        )}
        {siteImport}
        {create.state === 'done' && (
          <p data-el="design.home.created" className="text-sm">
            {w.created}: <Link href={create.href as never} className="font-medium underline underline-offset-4">{create.title} — {w.open}</Link>
            {create.examples && create.examples.titles.length > 0 && <span data-el="design.home.created-examples" className="mt-1 block text-muted-foreground">{t('Examples it followed: {names}', { names: create.examples.titles.join(' · ') })}</span>}
            {create.examples && create.examples.gone > 0 && <span data-el="design.home.created-examples-gone" role="status" className="mt-1 block text-muted-foreground">{t('Left out, because no longer there: {n} of the examples', { n: create.examples.gone })}</span>}
            {create.empty && <span data-el="design.home.created-empty" role="status" className="mt-1 block">{w.startsEmpty} <Link href="/setup" data-el="design.home.connect-ai" className="font-medium underline underline-offset-4">{w.connectAi}</Link></span>}
          </p>
        )}
        {create.state === 'error' && (
          <p data-el="design.home.create-error" className="rounded-md bg-error/10 p-2 text-sm text-error">{w.createFailed}: {create.message}</p>
        )}
      </section>

      <section data-el="design.home.recent" className="space-y-3">
        <h2 className="text-sm font-semibold">{w.recent}</h2>
        {cloud?.account?.choice === 'ask' && onCloud && <CloudQuestion account={cloud.account} onChoose={(on) => onCloud(cloud.account!.id, on)} />}
        {cloud && <CloudLines cloud={cloud} />}
        <ProjectDocsCards rows={projects} day={localDay} />
        {loading ? (
          <p className="text-sm text-muted-foreground">{w.loading}</p>
        ) : boards.length === 0 && projects.length > 0 && !reason ? null : boards.length === 0 ? (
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
                className="h-8 rounded-lg bg-foreground px-3 text-[13px] font-medium text-background disabled:opacity-40"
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
          <DocumentCards boards={boards} day={localDay} busy={busy} onCopyProject={onCopy} onDocument={onDocument} />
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
export async function loadDesignHomeState(client: Parameters<typeof listDesignBoards>[0] | null, homeOperationId?: string): Promise<{ boards: readonly DesignBoardRow[]; components: readonly DesignComponentRow[]; assets?: readonly string[]; reason: DesignBoardsListReason; defaultSystemId?: string | null; accessError?: string; cloud?: DesignCloudState }> {
  if (!client) return { boards: [], components: [], reason: 'offline' };
  const got = await listDesignBoards(client, undefined, homeOperationId);
  return { boards: got.boards, components: got.components, assets: got.assets, reason: got.reason, ...(got.defaultSystemId ? { defaultSystemId: got.defaultSystemId } : {}), ...(got.accessError ? { accessError: got.accessError } : {}), ...(got.cloud ? { cloud: got.cloud } : {}) };
}

/** «Make two versions» shows only when the product can finish it: nothing in the product provides `design.compare-cards@1` and
 *  `design.apply-to-code@1` yet, so the press stayed on «Drawing two versions» (real app 12-24). Turn on with those providers. */
const TWO_VERSIONS_READY = false;

/** Live container: lists the project's boards and creates new ones through the daemon. */
const LOOK_AGAIN_MS = 10_000; // not-policy: soon enough for a person who switches between two windows

export function DesignHome({ lang: chosen, twoVersions = TWO_VERSIONS_READY, onOpen }: { readonly lang?: DesignHomeLang; readonly twoVersions?: boolean; /** Goes to a page of the app: a new canvas opens at once. */ readonly onOpen?: (href: string) => void }) {
  // The person's own language, as on every other screen.
  const korean = useKorean();
  const lang: DesignHomeLang = chosen ?? (korean ? 'ko' : 'en');
  const daemon = useOptionalDaemon();
  const client = daemon?.client ?? null;
  const projects = useProjectDocs(client);
  const desktop = useIsDesktopApp();
  const [openingFolder, setOpeningFolder] = useState(false);
  const [assetPreview, setAssetPreview] = useState<{ name: string; url: string } | null>(null);
  const [assetError, setAssetError] = useState('');
  useEffect(() => () => { if (assetPreview) URL.revokeObjectURL(assetPreview.url); }, [assetPreview]);
  const [openFolderError, setOpenFolderError] = useState<string | null>(null);
  const [list, setList] = useState<{ boards: readonly DesignBoardRow[]; components: readonly DesignComponentRow[]; assets?: readonly string[]; reason: DesignBoardsListReason; loading: boolean; defaultSystemId?: string | null; accessError?: string; cloud?: DesignCloudState }>(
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
      if (ticket === asked.current) setList((was) => { const now = { ...got, loading: false }; return JSON.stringify(was) === JSON.stringify(now) ? was : now; });
    });
  }, [client]);
  useEffect(reload, [reload]);
  // The desktop app says when documents came from, or went to, the cloud.
  useEffect(() => { window.addEventListener('elanous:design-synced', reload); return () => window.removeEventListener('elanous:design-synced', reload); }, [reload]);
  // A document can be made or changed from somewhere else: a terminal, the assistant, another window. The page that is looked at finds it.
  useEffect(() => {
    const look = (): void => { if (document.visibilityState !== 'hidden') reload(); };
    const again = setInterval(look, LOOK_AGAIN_MS); // wait-reason: nobody tells the page about a document made elsewhere on this computer
    document.addEventListener('visibilitychange', look); window.addEventListener('focus', look);
    return () => { clearInterval(again); document.removeEventListener('visibilitychange', look); window.removeEventListener('focus', look); };
  }, [reload]);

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
  const t = useWords(), captureFile = useRef<HTMLInputElement>(null);
  const [styleGuide, setStyleGuide] = useState<StyleGuideRef | null>(null);
  const [lookedPack, setLookedPack] = useState<OpenPack | null>(null);
  const packFile = usePackOpen(setLookedPack);
  const w = DESIGN_HOME_WORDS[lang];

  const copy = async (boardId: string) => {
    if (!client) return;
    setCreate({ state: 'busy' });
    const result = await copyDesignProject(client, boardId);
    if (!result.ok) { setCreate({ state: 'error', message: result.reason }); return; }
    openAppPage(`/design?project=${encodeURIComponent(result.projectId)}`);
  };

  const make = async (title: string, canvas = false, empty = false) => {
    if (!client) return;
    setCreate({ state: 'busy' });
    const made = await createDesignBoard(client, canvas ? newCanvasInput(title) : { title });
    if (made.ok) {
      const href = canvas ? designStudioHref(made.board.id) : designBoardHref(made.board.id);
      if (canvas) onOpen?.(href);
      setCreate({ state: 'done', id: made.board.id, title: made.board.title, href, ...(empty ? { empty: true as const } : {}) });
      reload();
    } else {
      const reason = DESIGN_HOME_WORDS[lang].reason[made.reason as keyof typeof DESIGN_HOME_WORDS.ko.reason];
      setCreate({ state: 'error', message: reason ?? made.errors?.join('; ') ?? made.reason });
    }
  };

  /** A document of two screens that already wear the theme, with its colours kept as the colours of the document. */
  const startLook = async (theme: DesignDirectionView) => {
    if (!client || create.state === 'busy') return;
    setCreate({ state: 'busy' });
    const named = theme.label ?? theme.id, title = (lang === 'ko' ? DESIGN_SYSTEM_NAMES_KO[named] : undefined) ?? named;
    const { bg, fg, accent, text } = theme.swatch, start = startInTheme(title, { bg: bg ?? '#ffffff', fg: fg ?? text, accent }, lang, new Date().toISOString());
    const made = await createDesignBoard(client, start ?? newCanvasInput(title));
    if (!made.ok) { setCreate({ state: 'error', message: w.reason[made.reason as keyof typeof w.reason] ?? made.errors?.join('; ') ?? made.reason }); return; }
    const kept = await applyDesignSystem(client, made.board.id, theme.id), href = designStudioHref(made.board.id);
    if (!kept.ok) setCreate({ state: 'error', message: kept.reason });
    else { onOpen?.(href); setCreate({ state: 'done', id: made.board.id, title, href }); }
    reload();
  };

  const startPrompt = async (prompt: string, selectedUse?: StyleKitUse) => {
    if (!client) return;
    setCreate({ state: 'busy' });
    if (!selectedUse) { // the drawing board draws it, the same way as every later wish
      const made = await startDrawing(client, boardTitleFromPrompt(prompt), prompt);
      if (!made.ok) { setCreate({ state: 'error', message: w.reason[made.reason as keyof typeof w.reason] ?? made.errors?.join('; ') ?? made.reason }); return; }
      setCreate({ state: 'done', id: made.id, title: made.title, href: made.href });
      onOpen?.(made.href);
      return;
    }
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
      setCreate({ state: 'done', id: result.board.id, title: result.board.title, href: designBoardHref(result.board.id), ...(result.examples ? { examples: result.examples } : {}) });
      reload();
    }
  };

  /** A window or a web page the person photographed: it is the first screen of a new document. */
  const fromCapture = async (file: File | undefined) => {
    if (!client || !file || create.state === 'busy') return;
    setCreate({ state: 'busy' });
    try {
      const made = await startFromPicture(client, file, file.name.replace(/\.\w+$/u, '').replace(/^image$/iu, '') || t('Screen capture')), href = designStudioHref(made.id);
      onOpen?.(href);
      setCreate({ state: 'done', id: made.id, title: made.title, href });
      reload();
    } catch (error) { setCreate({ state: 'error', message: t(error instanceof Error ? error.message : String(error)) }); }
  };

  const pasted = useRef(fromCapture); pasted.current = fromCapture;
  useEffect(() => {
    const paste = (event: ClipboardEvent): void => {
      const file = [...(event.clipboardData?.files ?? [])].find(isPicture);
      if (file) { event.preventDefault(); void pasted.current(file); }
    };
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, []);

  const openFolder = async () => {
    if (!client || openingFolder) return;
    setOpeningFolder(true);
    setOpenFolderError(null);
    try {
      const opened = await openDesignProjectFolder(client, () => pickFolderFromShell(DESIGN_PROJECT_FOLDER_KEY));
      if (opened && !opened.ok) setOpenFolderError(t(opened.message));
      if (opened?.ok) reload();
    } finally {
      setOpeningFolder(false);
    }
  };

  return (
    <div {...packFile.drop} className="min-h-[calc(100dvh-5rem)]">
    {lookedPack && <PackLook pack={lookedPack} onClose={() => setLookedPack(null)} />}
    {/* The home stays as it was behind a looked-at file: what was typed there is not lost. */}
    <div hidden={lookedPack !== null}>
    {assetError && <p role="alert">{assetError}</p>}
    {assetPreview && <figure><img src={assetPreview.url} alt={assetPreview.name} /><figcaption>{assetPreview.name}</figcaption></figure>}
    <DesignHomeView
      projects={projects}
      defaultSystemId={list.defaultSystemId}
      accessError={list.accessError}
      cloud={list.cloud}
      {...(client ? { onCloud: (account: string, on: boolean) => void chooseDesignCloud(client, account, on).then(reload) } : {})}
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
        if (id === 'clone') captureFile.current?.click();
        // The copy is of the open project: all its boards and its design system.
        if (id === 'copy') {
          const board = list.boards[0];
          if (board) void copy(board.id);
          else setCreate({ state: 'error', message: lang === 'ko' ? '복사할 보드가 없습니다. 보드를 먼저 만드세요.' : 'There is no board to copy yet. Make a board first.' });
        }
        if (id === 'canvas') void make(lang === 'ko' ? '새 캔버스' : 'New canvas', true);
      }}
      siteImport={<input ref={captureFile} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" data-el="design.home.capture-file"
        onChange={(event) => { void fromCapture(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />}
      packOpen={packFile.button}
      packError={packFile.error}
      onCopy={(id) => void copy(id)}
      onDocument={(id, action) => { if (client) void changeDesignDocument(client, id, action).then((got) => { if (!got.ok) setCreate({ state: 'error', message: got.reason }); reload(); }); }}
      themes={<><DesignThemeStart boards={client} onStart={(theme) => void startLook(theme)} />{client && <StyleGuideReview client={client} onSelect={setStyleGuide} />}</>}
      {...(desktop && client ? { onOpenFolder: () => void openFolder() } : {})}
      openingFolder={openingFolder}
      openFolderError={openFolderError}
    />
    </div>
    </div>
  );
}
