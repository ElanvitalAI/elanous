'use client';

// B4 — craft rulebook panel. `/design-check` route.
//
// Renders the verdict `elanous repo design-check` prints, for the repository the
// daemon is watching: which craft rulebooks the DESIGN.md declares, which of
// those cannot be found, and — the part only this surface can show — which
// rulebooks elanous ships that the document has NOT declared.
//
// Backed by GET /v1/design-check (30s refetch). Pure read.
//
// ⛔ The panel deliberately renders a BLOCKED verdict as content, not as an
//    error state. "elanous's craft directory is unreadable" and "your DESIGN.md
//    declares a rulebook that does not exist" are different problems with
//    different fixes; showing a generic "failed to load" for either one is the
//    exact collapse this whole axis exists to undo.

import { AlertTriangle, BookOpen, CheckCircle2, CircleDashed, RefreshCw } from 'lucide-react';
import { createContext, useContext, useEffect, useState } from 'react';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import {
  describeBlocked,
  describeCreateFailure,
  describePickFailure,
  previewSystemSet,
  projectRulebookRows,
  useCreateDesignSystem,
  useDesignCheck,
  useDesignPreview,
  useDesignPreviews,
  useSetDesignDirection,
  type RulebookRowStatus,
} from '@/nexus/hooks/use-design-check';
import { checkFrame, type AxisResult } from '../../../../../src/design/frame-check';
import type { DesignBoard } from '../../../../../src/design/design-model';
import { DirectionCards } from './DirectionCards';
import { MakeMySystem } from './MakeMySystem';

export type DesignCheckLang = 'ko' | 'en';

/** Screen words — Korean first (the Design home's «Check» tab · DESIGN-RAIL-HOME), English second (same keys). */
export const DESIGN_CHECK_WORDS = {
  ko: {
    title: '디자인 점검',
    connect: 'NEXUS 데몬에 연결하면 이 저장소의 디자인 규칙집을 볼 수 있어요.',
    subtitle: '이 저장소의 DESIGN.md 가 선언한 디자인 규칙집.',
    refresh: '새로 고침', refreshLabel: '디자인 점검 새로 고침',
    loading: '불러오는 중…',
    unreachable: '데몬에 닿지 못했어요:',
    blocked: '디자인 점검이 막혔어요',
    missing: (n: number) => `선언한 규칙집 ${n}개를 찾지 못했어요.`,
    allResolve: (n: number) => `선언한 규칙집 ${n}개가 모두 있어요.`,
    repository: '저장소: ', document: '문서: ', rulebooks: '규칙집: ',
    repoProject: '열린 프로젝트 폴더', repoConfig: '기본 저장소 설정', repoCwd: '데몬 폴더',
    noRulebooks: 'elanous 에 들어 있는 규칙집이 없고 이 문서도 선언하지 않았어요.',
    status: { missing: '없음', declared: '선언됨', available: '선언 안 함' } as Record<RulebookRowStatus, string>,
    direction: '디자인 방향',
    unregistered: (id: string) => [`선언한 방향 `, id, ` 은(는) 등록되지 않았어요.`] as const,
    noneDeclared: '선언한 방향이 없어요 — 아래에서 하나 고르세요.',
    preview: '미리보기', selected: '선택됨', select: '선택', selecting: '선택하는 중…', close: '닫기',
    previewLoading: '미리보기를 불러오는 중…', previewFailed: '미리보기를 불러오지 못했어요:',
  },
  en: {
    title: 'Design check',
    connect: 'Connect to a NEXUS daemon to see this repository\'s craft rulebooks.',
    subtitle: 'Craft rulebooks declared by this repository\'s DESIGN.md.',
    refresh: 'Refresh', refreshLabel: 'Refresh design check',
    loading: 'Loading…',
    unreachable: 'Could not reach the daemon:',
    blocked: 'Design check blocked',
    missing: (n: number) => `${n} declared rulebook${n === 1 ? '' : 's'} could not be found.`,
    allResolve: (n: number) => `All ${n} declared rulebook${n === 1 ? '' : 's'} resolve.`,
    repository: 'Repository: ', document: 'Document: ', rulebooks: 'Rulebooks: ',
    repoProject: 'open project folder', repoConfig: 'default repository setting', repoCwd: 'daemon folder',
    noRulebooks: 'elanous ships no craft rulebooks and this document declares none.',
    status: { missing: 'Missing', declared: 'Declared', available: 'Not declared' } as Record<RulebookRowStatus, string>,
    direction: 'Design direction',
    unregistered: (id: string) => ['Declared direction ', id, ' is not registered.'] as const,
    noneDeclared: 'None declared — pick one below.',
    preview: 'Preview', selected: 'Selected', select: 'Select', selecting: 'Selecting…', close: 'Close',
    previewLoading: 'Loading preview…', previewFailed: 'Could not load the preview:',
  },
} as const;

const CheckLangContext = createContext<DesignCheckLang>('ko');
const useWords = () => DESIGN_CHECK_WORDS[useContext(CheckLangContext)];

const STATUS_CLASS: Record<RulebookRowStatus, string> = {
  missing: 'bg-error/10 text-error',
  declared: 'bg-green-600/10 text-green-700',
  available: 'bg-muted text-muted-foreground',
};

const STATUS_ICON = {
  missing: AlertTriangle,
  declared: CheckCircle2,
  available: CircleDashed,
} as const;

export function DesignCheckPanel({ lang = 'ko', board, frameId, badge }: { readonly lang?: DesignCheckLang; readonly board?: DesignBoard; readonly frameId?: string; readonly badge?: string } = {}) {
  const client = useOptionalNexusClient();
  if (board && frameId) {
    const result = checkFrame(board, frameId);
    const words = lang === 'ko'
      ? { title: '프레임 점검', contrast: '대비', overflow: '영역 벗어남', touch: '터치 크기', warnings: (n: number | null) => `경고 ${n}개`, missing: '측정할 대상이 없거나 필요한 정보가 없습니다.' }
      : { title: 'Frame check', contrast: 'Contrast', overflow: 'Overflow', touch: 'Touch', warnings: (n: number | null) => `${n} warnings`, missing: 'Unmeasured: no applicable layers or required information is missing.' };
    const row = (key: 'contrast' | 'overflow' | 'touch', axis: AxisResult<number>) => <li data-el={`design.check.${key}`}>{words[key]}: {axis.measured ? words.warnings(axis.value) : words.missing}</li>;
    return <section data-el="design.check.frame" aria-label={words.title}><h2>{words.title} · {board.frames.find(frame => frame.id === frameId)?.title ?? frameId}</h2><ul>{row('contrast', result.contrast)}{row('overflow', result.overflow)}{row('touch', result.touch)}</ul>{badge && <p data-el="design.check.ab">A/B: {badge}</p>}</section>;
  }
  const w = DESIGN_CHECK_WORDS[lang];
  if (!client) {
    return (
      <div className="mx-auto max-w-2xl space-y-2 p-6">
        <h1 className="text-xl font-semibold tracking-tight">{w.title}</h1>
        <p className="text-sm text-muted-foreground">{w.connect}</p>
      </div>
    );
  }
  return <CheckLangContext.Provider value={lang}><DesignCheckPanelInner /></CheckLangContext.Provider>;
}

function DesignCheckPanelInner() {
  const { data, isLoading, error, refetch, isFetching } = useDesignCheck();
  const w = useWords();

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-6">
      <header className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <BookOpen className="h-5 w-5" aria-hidden />
            {w.title}
          </h1>
          <p className="text-sm text-muted-foreground">{w.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => void refetch()}
          className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm hover:bg-muted"
          aria-label={w.refreshLabel}
        >
          <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} aria-hidden />
          {w.refresh}
        </button>
      </header>

      {isLoading && <p className="text-sm text-muted-foreground">{w.loading}</p>}

      {/* A transport failure is genuinely different from a blocked verdict:
          the daemon never answered. Say so plainly rather than reusing the
          blocked copy, which would misdirect the reader to their DESIGN.md. */}
      {error && (
        <p className="rounded-md bg-error/10 p-3 text-sm text-error">
          {w.unreachable} {error instanceof Error ? error.message : String(error)}
        </p>
      )}

      {data && data.ok === false && (
        <div className="space-y-2 rounded-md border border-warning/40 bg-warning/5 p-4">
          <p className="flex items-center gap-2 text-sm font-medium">
            <AlertTriangle className="h-4 w-4 text-warning" aria-hidden />
            {w.blocked}
          </p>
          <p className="text-sm text-muted-foreground">
            {describeBlocked(data.blockedOn, data.path)}
          </p>
        </div>
      )}

      {data && data.ok === true && <Verdict data={data} />}
    </div>
  );
}

function Verdict({ data }: { data: Extract<NonNullable<ReturnType<typeof useDesignCheck>['data']>, { ok: true }> }) {
  const rows = projectRulebookRows(data);
  const missingCount = data.unavailableRulebooks.length;
  const w = useWords();

  return (
    <>
      <div
        className={`rounded-md p-3 text-sm ${missingCount ? 'bg-error/10 text-error' : 'bg-green-600/10 text-green-700'}`}
      >
        {missingCount ? w.missing(missingCount) : w.allResolve(data.declaredRulebooks.length)}
      </div>

      <dl className="grid grid-cols-1 gap-1 text-xs text-muted-foreground sm:grid-cols-2">
        <div className="truncate sm:col-span-2">
          <dt className="inline font-medium">{w.repository}</dt>
          <dd className="inline">
            <code>{data.repoRoot}</code>
            {data.repoSource && (
              <span className="ml-1">({data.repoSource === 'project' ? w.repoProject : data.repoSource === 'config' ? w.repoConfig : w.repoCwd})</span>
            )}
          </dd>
        </div>
        <div className="truncate">
          <dt className="inline font-medium">{w.document}</dt>
          <dd className="inline"><code>{data.documentPath}</code></dd>
        </div>
        <div className="truncate">
          <dt className="inline font-medium">{w.rulebooks}</dt>
          <dd className="inline"><code>{data.craftDirectory}</code></dd>
        </div>
      </dl>

      <Directions data={data} />

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{w.noRulebooks}</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {rows.map((row) => {
            const Icon = STATUS_ICON[row.status];
            return (
              <li key={row.name} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="flex items-center gap-2 text-sm">
                  <Icon className="h-4 w-4 shrink-0" aria-hidden />
                  <code>{row.name}</code>
                </span>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[row.status]}`}>
                  {w.status[row.status]}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** B5 — visual direction. Rendered BELOW the rulebooks and visually quieter:
 *  rulebooks are a contract (a missing one fails the check), a direction is a
 *  choice. Giving them equal weight would make "nobody picked yet" read as a
 *  problem on every freshly scaffolded project.
 *
 *  RFC design loop §B — the cards pick: one POST writes the same files the
 *  CLI `repo design-direction --set` writes, into the repository shown above. */
function Directions({ data }: { data: Extract<NonNullable<ReturnType<typeof useDesignCheck>['data']>, { ok: true }> }) {
  const pick = useSetDesignDirection();
  const create = useCreateDesignSystem();
  const previews = useDesignPreviews();
  const [openId, setOpenId] = useState<string | null>(null);
  const w = useWords();
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const dirs = data.directions;
  useEffect(() => {
    if (!highlightId || !dirs) return;
    const card = document.querySelector(`[data-direction-id="${highlightId.replace(/"/g, '')}"]`);
    card?.scrollIntoView({ block: 'nearest' });
  }, [highlightId, dirs]);
  if (!dirs) return null;
  const pendingId = pick.isPending ? (pick.variables ?? null) : null;
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium">{w.direction}</h2>
      <MakeMySystem
        pending={create.isPending}
        result={create.data ?? null}
        error={create.isError ? describeCreateFailure(create.error) : null}
        onCreate={(body) => {
          create.mutate(body, {
            onSuccess: (made) => setHighlightId(made.id),
          });
        }}
        onSelect={(id) => {
          setHighlightId(id);
          pick.mutate(id);
        }}
      />
      {dirs.unavailable && (
        <p className="rounded-md bg-error/10 p-2 text-sm text-error">
          {w.unregistered(dirs.unavailable)[0]}<code>{dirs.unavailable}</code>{w.unregistered(dirs.unavailable)[2]}
        </p>
      )}
      {dirs.declared === null && !dirs.unavailable && (
        <p className="text-sm text-muted-foreground">{w.noneDeclared}</p>
      )}
      {pick.isError && (
        <p className="rounded-md bg-error/10 p-2 text-sm text-error">{describePickFailure(pick.error)}</p>
      )}
      {openId && (
        <PreviewFrame
          system={openId}
          onClose={() => setOpenId(null)}
          onSelect={() => pick.mutate(openId)}
          selecting={pendingId === openId}
          busy={pendingId !== null}
          alreadySelected={dirs.declared === openId}
        />
      )}
      <DirectionCards
        available={dirs.available}
        declared={dirs.declared}
        pendingId={pendingId}
        previews={previewSystemSet(previews.data?.previews)}
        onPreview={(id) => setOpenId(id)}
        onPick={(id) => pick.mutate(id)}
      />
    </section>
  );
}

/** Untrusted preview HTML. Empty sandbox — no scripts, no same-origin. */
function PreviewFrame({
  system,
  onClose,
  onSelect,
  selecting,
  busy,
  alreadySelected,
}: {
  system: string;
  onClose: () => void;
  onSelect: () => void;
  selecting: boolean;
  busy: boolean;
  alreadySelected: boolean;
}) {
  const preview = useDesignPreview(system);
  const w = useWords();
  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{w.preview} · <code>{system}</code></p>
        <div className="flex items-center gap-2">
          {alreadySelected ? (
            <span className="text-xs text-primary">{w.selected}</span>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={onSelect}
              className="rounded-md border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
              aria-label={`${w.select} ${system}`}
            >
              {selecting ? w.selecting : w.select}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border px-2.5 py-1 text-xs hover:bg-muted"
            aria-label={`${w.close} · ${w.preview}`}
          >
            {w.close}
          </button>
        </div>
      </div>
      {preview.isLoading && <p className="text-sm text-muted-foreground">{w.previewLoading}</p>}
      {preview.isError && (
        <p className="text-sm text-error">
          {w.previewFailed} {preview.error instanceof Error ? preview.error.message : String(preview.error)}
        </p>
      )}
      {preview.data && (
        <iframe
          sandbox=""
          srcDoc={preview.data.html}
          title={`${w.preview} · ${system}`}
          className="h-80 w-full rounded-md border bg-white"
        />
      )}
    </div>
  );
}
