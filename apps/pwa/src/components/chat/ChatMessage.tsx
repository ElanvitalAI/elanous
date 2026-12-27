'use client';

import { OfficeRolloutCard } from './OfficeRolloutCard';
import type { RolloutSummary } from '../../../../../src/domains/office-rollout-card';
import type { ChatCard } from '../../../../../src/domains/chat-card';
import { OrganRunCard } from './OrganRunCard';
import { OutputCardView } from './blocks/OutputCardView';
import { chatCardKind, chatCardLabel, validateChatCard, type PrStatusData } from '../../../../../src/domains/chat-card';
import { CanvasAgentWidget } from '@/components/workflows/CanvasAgentCatalog';
import { useContext, useEffect, useState, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import { MARKDOWN_REMARK_PLUGINS } from '@/lib/markdown-render';
import { extractElanousCards } from '@/lib/elanous-card';
import { ElanousCard } from './ElanousCard';
import { DeployResultCard } from './DeployResultCard';
import { ContextSourcesCard } from './ContextSourcesCard';
import { HarnessAskCard } from './HarnessAskCard';
import { cn } from '@/lib/utils';
import type { ChatBlock, ChatMessage as ChatMessageT } from '@/lib/chat-runtime';
import type { SourceUsage } from '@/lib/source-usage';
import { CollapsibleCodeBlock } from '@/components/agent/CollapsibleCodeBlock';
import { ThinkingPill } from './blocks/ThinkingPill';
import { foldPersistedToolMarkers, phaseWords } from '@/lib/chat-quiet-steps';
import { StatusChip } from './blocks/StatusChip';
import { PlanBlock } from './blocks/PlanBlock';
import { DiffBlock } from './blocks/DiffBlock';
import { SearchHitList } from './blocks/SearchHitList';
import { ToolProgressCard } from './blocks/ToolProgressCard';
import { WorkTimeline } from './blocks/WorkTimeline';
import { PerfTickSparkline } from './blocks/PerfTickSparkline';
import { McpAppBlock } from './blocks/McpAppBlock';
import { CreativeWidgetCard } from './blocks/CreativeWidgetCard';
import { AppCardWidget } from './blocks/AppCardWidget';
import { ScheduleCard } from './blocks/ScheduleCard';
import { FeatureCard } from './blocks/FeatureCard';
import { WeaveCardChoice, WeaveDraftCard } from './blocks/WeaveDraftCard';
import { ImageGallery, type GalleryImage } from './blocks/ImageGallery';
import { SheetWidget } from './blocks/SheetWidget';
import { FoundValuesCard } from './blocks/FoundValues';
import { GoogleSheetWidget, WorkbookWidget } from './blocks/WorkbookWidget';
import { googleSheetLink } from '@/lib/workbook';
import { extractLanguage, extractText } from '@/lib/code-block-preview';
import { chatLinkHref, parseDecisionBlock, projectFileSrc, pdfHref, sheetSourceOfLanguage } from '@/lib/rich-widgets';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { InlineDecisionCard } from './blocks/InlineDecisionCard';
import { PdfCard } from './blocks/PdfCard';
import { AnswerPage, pageSoFar, wholePage } from './blocks/ChatPageCard';
import { ChatChoices } from './blocks/ChatChoices';
import { WorkPageCard } from './blocks/WorkPageCard';
import { AnswerArriving, AnswerElapsed, AnswerStopped, ChatDiagram } from './blocks/ChatDiagram';
import { ChatChart } from './blocks/ChatChart';
import { HtmlArtifactCard } from './blocks/HtmlArtifactCard';
import { paragraphHtmlHref } from '@/lib/html-artifact';
import { browserWidget, durationWords, workedForMs } from '@/lib/browser-activity';
import { BrowserWidget } from './BrowserWidget';
import { terminalWidget } from '@/lib/terminal-activity';
import { useKorean, useWords } from '@/lib/screen-words';
import { answerFailureWords } from '@/lib/answer-failure';
import { TOOL_FAILURE_WORDS } from '../../../../../src/acp/tool-outcome';
import { TerminalRunWidget } from './blocks/TerminalRunWidget';

// 근거 URL 인용은 새 탭으로 연다 — 같은 탭 이동이면 bare 웹채팅(대화 상태 메모리뿐)이 사라진다.
function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const external = typeof href === 'string' && (/^https?:\/\//i.test(href) || projectFileSrc(href) !== null);
  // DESKTOP-DIRECTOR-CHAT — on the desktop a web link (or a page the turn wrote) opens in the built-in browser beside the chat.
  const desktop = typeof navigator !== 'undefined' && isDesktopUserAgent(navigator.userAgent);
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
  return external
    ? <a href={chatLinkHref(href, desktop, origin)} target="_blank" rel="noopener noreferrer">{children}</a>
    : <a href={href}>{children}</a>;
}
function ChatCardFence({ children }: { children?: ReactNode }) {
  const raw = extractText(children);
  let value: unknown;
  try { value = JSON.parse(raw); } catch {
    return <><p data-elanous-chat-card-reason="invalid JSON">Invalid chat-card: invalid JSON</p><CollapsibleCodeBlock>{children}</CollapsibleCodeBlock></>;
  }
  if (value && typeof value === 'object' && 'kind' in value && typeof value.kind === 'string' && !chatCardKind(value.kind)) return <CollapsibleCodeBlock>{children}</CollapsibleCodeBlock>;
  const result = validateChatCard(value);
  if (!result.ok) {
    return <><p data-elanous-chat-card-reason={result.errors.join(', ')}>Invalid chat-card: {result.errors.join(', ')}</p><CollapsibleCodeBlock>{children}</CollapsibleCodeBlock></>;
  }
  if (result.card.kind === 'office-rollout') return <OfficeRolloutCard card={result.card as unknown as ChatCard<RolloutSummary>} />;
  if (result.card.kind !== 'pr-status') return <CollapsibleCodeBlock>{children}</CollapsibleCodeBlock>;
  // validateChatCard verifies the pr-status data shape before returning ok.
  const data = result.card.data as unknown as PrStatusData;
  return <article data-elanous-chat-card="pr-status" className="my-2 rounded-lg border p-3">
    <div><a href={data.url} target="_blank" rel="noopener noreferrer" className="font-semibold">#{data.number} {data.title}</a> <span className="rounded-full border px-2 text-xs">{data.state}</span></div>
    <div className="mt-2 flex flex-wrap gap-2">{data.stages.map(stage => <span key={stage.id} data-elanous-pr-stage={stage.id} className="rounded-full border px-2 text-xs">{stage.id}: {stage.state}{stage.detail ? ` — ${stage.detail}` : ''}</span>)}</div>
    {data.links.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{data.links.map((link, i) => <a key={i} href={link.href} target="_blank" rel="noopener noreferrer">{chatCardLabel(link.label)}</a>)}</div>}
    {data.note && <p>{data.note}</p>}
  </article>;
}

/** DESKTOP-CHAT-RICH-WIDGETS — a ```csv / ```tsv block in an answer is a sheet, not code. */
function RichPre({ children }: { children?: ReactNode }) {
  const stopped = useContext(AnswerStopped);
  const language = extractLanguage(children);
  if (language === 'chat-card') return <ChatCardFence>{children}</ChatCardFence>;
  if (language === 'decision') {
    const cards = parseDecisionBlock(extractText(children));
    if (cards.length === 1) return <InlineDecisionCard card={cards[0]!} />;
    if (cards.length > 1) return <>{cards.map((card, i) => <InlineDecisionCard key={card.id ?? i} card={card} />)}</>;
  }
  const source = sheetSourceOfLanguage(language);
  if (source) return <SheetWidget text={extractText(children)} source={source} />;
  if (language === 'choices') return <ChatChoices text={extractText(children)} code={<CollapsibleCodeBlock>{children}</CollapsibleCodeBlock>} />;
  if (language === 'elanous-work') {
    const workId = extractText(children).trim();
    if (/^w-[a-z0-9]{12}$/.test(workId)) return <WorkPageCard id={workId} />;
  }
  if (language === 'mermaid') return <ChatDiagram source={extractText(children)} code={<CollapsibleCodeBlock>{children}</CollapsibleCodeBlock>} />;
  if (language === 'chart') return <ChatChart text={extractText(children)} code={<CollapsibleCodeBlock>{children}</CollapsibleCodeBlock>} />;
  const page = wholePage(language, extractText(children));
  if (page) return <AnswerPage html={page} drawn={language === 'html-page'} code={<CollapsibleCodeBlock>{children}</CollapsibleCodeBlock>} />;
  if (language === 'html-page') {
    const soFar = pageSoFar(extractText(children));
    if (soFar) return <AnswerPage html={soFar} drawn growing={!stopped} stopped={stopped} code={<CollapsibleCodeBlock>{children}</CollapsibleCodeBlock>} />;
    return <PageBeingWritten>{children}</PageBeingWritten>;
  }
  return <CollapsibleCodeBlock>{children}</CollapsibleCodeBlock>;
}
/** A page still arriving (or cut off): never half a page, only its code. */
function PageBeingWritten({ children }: { children?: ReactNode }) {
  const t = useWords();
  return <details data-elanous-chat-page-writing className="not-prose my-2 rounded-lg border border-border px-3 py-2 text-xs">
    <summary className="cursor-pointer text-muted-foreground">{t('The page is being written. It shows here when all of it is there.')}</summary>
    <CollapsibleCodeBlock>{children}</CollapsibleCodeBlock></details>;
}
/** DESKTOP-CHAT-RICH-WIDGETS — a markdown picture opens in the same viewer as a tool's picture. */
function MarkdownImage({ src, alt }: { src?: string | Blob; alt?: string }) {
  if (typeof src !== 'string' || !src) return null;
  // DESKTOP-DIRECTOR-CHAT — a picture the turn saved on the daemon's machine comes from the daemon.
  const shown = projectFileSrc(src) ?? src;
  return <ImageGallery images={[{ src: shown, mediaType: 'image/*', ...(alt ? { alt } : {}) }]} />;
}
/** DESKTOP-CHAT-RICH-WIDGETS round 2 — a paragraph that is only a Google Sheets link shows the sheet under the link (from
 *  the answer's structure: the paragraph's one child is that link). A link inside a sentence stays a link. */
interface HastNode { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] }
function RichParagraph({ node, children }: { node?: HastNode; children?: ReactNode }) {
  const kids = (node?.children ?? []).filter((c) => !(c.type === 'text' && !(c.value ?? '').trim()));
  const only = kids.length === 1 && kids[0]!.tagName === 'a' ? kids[0]! : null;
  const href = typeof only?.properties?.href === 'string' ? only.properties.href : undefined;
  const pdf = pdfHref(href ?? (kids.length === 1 && kids[0]?.type === 'text' ? kids[0].value ?? '' : ''));
  if (pdf) return <PdfCard href={pdf} />;
  // DESKTOP-HTML-ARTIFACT-WIDGET — a paragraph that is only an http(s) .html address/link is the report itself.
  // A titled link («[Search result](…/page.html)») stays a link: only the bare address (autolink or plain text) is a report.
  const html = only
    ? paragraphHtmlHref({ link: { ...(href ? { href } : {}), text: (only.children ?? []).map((c) => c.value ?? '').join('') } })
    : paragraphHtmlHref(kids.length === 1 && kids[0]?.type === 'text' ? { text: kids[0].value ?? '' } : {});
  if (html) return <HtmlArtifactCard href={html} />;
  if (only && googleSheetLink(href)) {
    const label = (only.children ?? []).map((c) => c.value ?? '').join('').trim();
    return <GoogleSheetWidget href={href!} {...(label && label !== href ? { label } : {})} />;
  }
  return <p>{children}</p>;
}
/** CUSTOMER-A-REHEARSAL-1208 — a table scrolls sideways inside its own bordered box instead of gluing its cells together. */
function MarkdownTable({ children }: { children?: ReactNode }) {
  return <div data-elanous-table className="elanous-md-table"><table>{children}</table></div>;
}
const MARKDOWN_COMPONENTS = { pre: RichPre, a: MarkdownLink, img: MarkdownImage, p: RichParagraph, table: MarkdownTable };
// User-supplied card fences are source, not trusted assistant card output.
function UserPre({ children }: { children?: ReactNode }) {
  const language = extractLanguage(children);
  return language === 'chat-card' || language === 'html-page' || language === 'elanous-work' || language === 'mermaid' || language === 'chart' || language === 'choices' || wholePage(language, extractText(children)) ? <pre>{children}</pre> : <RichPre>{children}</RichPre>;
}
const USER_MARKDOWN_COMPONENTS = { ...MARKDOWN_COMPONENTS, pre: UserPre };
function CanvasWidgetPre({ children }: { children?: ReactNode }) {
  if (extractLanguage(children) === 'canvas-widget') {
    try {
      const value: unknown = JSON.parse(extractText(children));
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const widget = value as Record<string, unknown>;
        if (widget.contract === 'widget@1' && typeof widget.agent === 'string' && widget.agent.trim()) {
          return <CanvasAgentWidget agentId={widget.agent} />;
        }
      }
    } catch { /* Invalid widgets remain ordinary code. */ }
  }
  return <RichPre>{children}</RichPre>;
}
const WIDGET_MARKDOWN_COMPONENTS = { ...MARKDOWN_COMPONENTS, pre: CanvasWidgetPre };

interface Props {
  message: ChatMessageT;
  mobileSimple?: boolean;
  minimal?: boolean;
  onWeaveDraft?: (choice: import('../../../../../src/graph-v2/author/chat-weave-types').WeaveCardChoice, draft: import('../../../../../src/graph-v2/author/chat-weave-types').WeaveDraftCard) => void;
  onContinue?: () => void;
}

function SourcesUsedLine({ usage }: { usage: SourceUsage }) {
  const t = useWords();
  return <p data-elanous-sources-used className="mt-2 border-t border-border/60 pt-1.5 text-xs text-muted-foreground">
    {t('Sources used: firecrawl {web} · grok (X, Reddit) {social} · prices {market}', { web: usage.firecrawl, social: usage.grok, market: usage.market })}
  </p>;
}

/** REL9p — cards only in daemon-side messages; a user's own text is shown exactly as typed. */
function CardTextBody({ text, showCards }: { text: string; showCards: boolean }) {
  if (!showCards) return <MarkdownBody text={text} userMessage />;
  const extracted = extractElanousCards(text);
  return (
    <>
      {extracted.text.trim() && <MarkdownBody text={extracted.text} canvasWidgets />}
      {extracted.cards.map((card, index) => <ElanousCard key={index} card={card} />)}
    </>
  );
}

/** DESKTOP-DIRECTOR-CHAT — a file:// address of a viewable project file survives the markdown URL filter (the picture and
 *  link components then fetch it from the daemon); every other address keeps the default safe filter. */
function chatUrlTransform(url: string): string {
  return projectFileSrc(url) ? url : defaultUrlTransform(url);
}

function MarkdownBody({ text, canvasWidgets = false, userMessage = false }: { text: string; canvasWidgets?: boolean; userMessage?: boolean }) {
  return (
    <div
      {...(!userMessage ? { 'data-chat-answer': '' } : {})}
      className="prose prose-sm max-w-none break-words [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:rounded [&_code]:font-mono [&_code]:text-xs [&_p]:my-1 [&_table]:text-xs"
    >
      <ReactMarkdown
        remarkPlugins={MARKDOWN_REMARK_PLUGINS}
        components={userMessage ? USER_MARKDOWN_COMPONENTS : canvasWidgets ? WIDGET_MARKDOWN_COMPONENTS : MARKDOWN_COMPONENTS}
        urlTransform={chatUrlTransform}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** DEMO-1121-WEBCHAT-CITATION (0.3.30 · 대표 11-19 용평 데모 핵심) — 근거 인용 블록 렌더러.
 *  계약 정본 = ChatCitation.sim.test.tsx (red-first · 시험이 재료보다 우선):
 *   - 인용 컨테이너: data-elanous-citation · 영문 UI 라벨 'Source:' + 출처명 그대로
 *   - locator 있으면 위치(예: 'paragraph 3') 표시 · url 있으면 <a href> 출처 링크
 *   - 긴 구절(폴드 대상)은 기본 접힘 → data-elanous-citation-toggle 버튼(aria-expanded)
 *     클릭으로 원문 구절(quote) 노출. 짧은 구절은 접지 않고 바로 보여 준다. */
type CitationBlock = Extract<ChatBlock, { kind: 'citation' }>;

/** 폴드 판정 — 이 길이를 넘거나 줄이 둘 이상이면 좁은 폭에서 기본 접힌다. */
const CITATION_FOLD_MAX_CHARS = 120;

/** JUD must ⓒ (#38941 r2) — only http(s) urls become anchors; anything else (e.g. `javascript:`)
 *  renders as plain text, so a citation url can never become a click-time XSS vector.
 *  React 19 does not sanitize javascript: hrefs on its own. */
const SAFE_CITATION_URL = /^https?:\/\//i;

function CitationBlockView({ block }: { block: CitationBlock }) {
  const [open, setOpen] = useState(false);
  const foldable = block.quote.length > CITATION_FOLD_MAX_CHARS || block.quote.includes('\n');
  return (
    <div
      data-elanous-citation=""
      className="rounded border border-border bg-muted/40 px-2 py-1.5 text-xs"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-semibold text-muted-foreground">Source:</span>
        <span>{block.sourceLabel}</span>
        {block.locator && <span className="text-muted-foreground">· {block.locator}</span>}
        {block.url && (SAFE_CITATION_URL.test(block.url) ? (
          <a
            href={block.url}
            target="_blank"
            rel="noreferrer"
            className="break-all text-muted-foreground underline underline-offset-2"
          >
            {block.url}
          </a>
        ) : (
          <span className="break-all text-muted-foreground">{block.url}</span>
        ))}
      </div>
      {foldable ? (
        <>
          <button
            type="button"
            data-elanous-citation-toggle={true}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="mt-1 cursor-pointer text-muted-foreground underline underline-offset-2"
          >
            {open ? 'Hide quote' : 'Show quote'}
          </button>
          {open && (
            <blockquote className="mt-1 whitespace-pre-wrap break-words border-l-2 border-border pl-2">
              {block.quote}
            </blockquote>
          )}
        </>
      ) : (
        <blockquote className="mt-1 whitespace-pre-wrap break-words border-l-2 border-border pl-2">
          {block.quote}
        </blockquote>
      )}
    </div>
  );
}

/** Phase B-3 (PWA chat streaming · 2026-05-06) — tool lifecycle pill.
 *  Collapsed: status icon + tool name + 1-line summary. Expanded
 *  (click to toggle): args JSON for inspection. Status icon glyphs
 *  are picked so a screen reader / inspector can distinguish them
 *  even when CSS is stripped: `⋯` running, `✓` done, `✗` error. */
function ToolPill({
  block,
  children,
  mobileSimple = false,
}: {
  block: Extract<ChatBlock, { kind: 'tool_use' }>;
  children?: ReactNode;
  mobileSimple?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const t = useWords();
  const icon =
    block.status === 'running' ? '⋯' : block.status === 'done' ? '✓' : '✗';
  const tone =
    block.status === 'running'
      ? 'text-muted-foreground border-border'
      : block.status === 'error'
        ? 'text-destructive border-destructive/40'
        : 'text-foreground border-border';
  const hasDetails = mobileSimple || (!!block.args && Object.keys(block.args).length > 0) || !!children;
  const timing = [block.startedAt, block.endedAt]
    .filter((value): value is number => typeof value === 'number')
    .map((value) => new Date(value).toLocaleTimeString())
    .join(' → ');
  return (
    <div
      data-elanous-block-kind="tool_use"
      data-elanous-tool-name={block.name}
      data-elanous-tool-status={block.status}
      className={cn(
        'rounded border bg-muted/40 px-2 py-1 text-xs font-mono',
        mobileSimple && 'min-w-0',
        tone,
      )}
    >
      <button
        type="button"
        onClick={hasDetails ? () => setOpen(!open) : undefined}
        className={cn(
          'flex w-full items-center gap-2 text-left',
          mobileSimple && 'min-w-0 overflow-hidden whitespace-nowrap',
          hasDetails ? 'cursor-pointer' : 'cursor-default',
        )}
        aria-expanded={hasDetails ? open : undefined}
      >
        <span aria-hidden="true">{icon}</span>
        <span className="font-semibold">{block.name}</span>
        {block.status === 'error' && <span data-elanous-tool-failure>{t(TOOL_FAILURE_WORDS[block.failure ?? 'failed'])}</span>}
        {block.summary && (
          <span className="ml-1 truncate text-muted-foreground">
            {block.summary}
          </span>
        )}
        {timing && <span className="ml-auto text-muted-foreground">{timing}</span>}
        {hasDetails && (
          <span className="ml-auto text-muted-foreground" aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>
        )}
      </button>
      {open && hasDetails && (mobileSimple ? (
        <div>
          {!!block.args && Object.keys(block.args).length > 0 && <pre className="mt-1 overflow-x-auto rounded bg-background/60 p-1.5 text-[10px] leading-tight">
            {JSON.stringify(block.args, null, 2)}
          </pre>}
          {children}
        </div>
      ) : <pre className="mt-1 overflow-x-auto rounded bg-background/60 p-1.5 text-[10px] leading-tight">
        {JSON.stringify(block.args, null, 2)}
      </pre>)}
    </div>
  );
}

/** Phase B-2/B-3 (PWA chat streaming · 2026-05-06) — multimodal block
 *  renderer. text → markdown; image → inline `<img>`; tool_use →
 *  status pill with optional args expand. */
function BlocksBody({ blocks, showCards, mobileSimple = false, previewDiff = false, onWeaveDraft }: { blocks: ChatBlock[]; showCards: boolean; mobileSimple?: boolean; previewDiff?: boolean; onWeaveDraft?: Props['onWeaveDraft'] }) {
  // DESKTOP-CHAT-RICH-WIDGETS — pictures next to each other become one gallery (thumbnail grid · click = full view).
  const galleryAt = new Map<number, GalleryImage[]>();
  const inGallery = new Set<number>();
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i]!.kind !== 'image' || inGallery.has(i)) continue;
    const run: GalleryImage[] = [];
    for (let j = i; j < blocks.length && blocks[j]!.kind === 'image'; j++) {
      const b = blocks[j] as Extract<ChatBlock, { kind: 'image' }>;
      run.push({ src: b.src, mediaType: b.mediaType, ...(b.alt ? { alt: b.alt } : {}), ...(b.attachment ? { attachment: true } : {}) });
      inGallery.add(j);
    }
    galleryAt.set(i, run);
  }
  return (
    <div className="flex flex-col gap-2">
      {blocks.map((block, idx) => {
        if (block.kind === 'deploy_result') {
          return <DeployResultCard key={`${block.toolId}-${idx}`} result={block.result} />;
        }
        if (block.kind === 'harness_ask') {
          return <HarnessAskCard key={`${block.acceptanceId}-${idx}`} acceptanceId={block.acceptanceId} />;
        }
        if (block.kind === 'text') {
          return <CardTextBody key={idx} text={block.text} showCards={showCards} />;
        }
        if (block.kind === 'image') {
          const run = galleryAt.get(idx);
          return run ? <ImageGallery key={idx} images={run} /> : null;
        }
        if (block.kind === 'creative_widget') return <CreativeWidgetCard key={block.id} id={block.id} />;
        if (block.kind === 'found_values') return <FoundValuesCard key={`found-${block.toolId}`} found={block.found} />;
        if (block.kind === 'app_card') return <AppCardWidget key={`app-${block.app.id}`} app={block.app} />;
        if (block.kind === 'feature') return <FeatureCard key={`feature-${block.toolId}`} card={block.card} />;
        if (block.kind === 'schedule') return <ScheduleCard key={`schedule-${block.proposal.id}`} initial={block.proposal} />;
        if (block.kind === 'output_card') return <OutputCardView key={`output-card-${block.card.ref.run}`} card={block.card} />;
        if (block.kind === 'weave_draft') return <WeaveDraftCard key={`weave-${block.draft.draftId}`} initial={block.draft} />;
        if (block.kind === 'weave_card_choice') return <WeaveCardChoice key={`weave-choice-${idx}`} choice={block.choice} onDraft={onWeaveDraft ? draft => onWeaveDraft(block.choice, draft) : undefined} />;
        if (block.kind === 'weave_draft_error') return <p key={`weave-error-${idx}`} data-elanous-weave-draft-card role="alert" className="my-2 rounded-lg border border-destructive p-3 text-sm text-destructive">{block.reason}</p>;
        if (block.kind === 'schedule_error') return <p key={`schedule-error-${idx}`} data-elanous-schedule-card role="alert" className="my-2 rounded-lg border border-destructive p-3 text-sm text-destructive">Schedule not proposed: {block.reason}</p>;
        if (block.kind === 'sheet') {
          return <SheetWidget key={`sheet-${idx}`} text={block.text} source={block.source} name={block.name} />;
        }
        if (block.kind === 'workbook') return <WorkbookWidget key={`workbook-${idx}`} name={block.name} data={block.data} />;
        if (block.kind === 'organ_run') return <OrganRunCard key={block.receipt.runId} block={block} />;
        if (block.kind === 'decision') return <InlineDecisionCard key={`decision-${idx}`} card={block.card} />;
        if (block.kind === 'pdf') return <PdfCard key={`pdf-${idx}`} href={block.href} pages={block.pages} />;
        if (block.kind === 'html') return <HtmlArtifactCard key={`html-${idx}`} href={block.href} {...(block.title ? { title: block.title } : {})} />;
        if (block.kind === 'tool_use') {
          if (idx > 0 && blocks[idx - 1]?.kind === 'tool_use') return null;
          const run: Extract<ChatBlock, { kind: 'tool_use' }>[] = [block];
          for (let next = idx + 1; next < blocks.length; next++) {
            const candidate = blocks[next]!;
            if (candidate.kind !== 'tool_use') break;
            run.push(candidate);
          }
          if (run.length > 1) return <WorkTimeline key={`${block.id}-${idx}`} blocks={run} />;
          return (
            <div key={`${block.id}-${idx}`}>
              <ToolPill block={block} mobileSimple={mobileSimple} {...(mobileSimple && block.sources?.length ? { children: <ContextSourcesCard sources={block.sources} /> } : {})} />
              {!mobileSimple && <ContextSourcesCard sources={block.sources} />}
            </div>
          );
        }
        if (block.kind === 'mcp_app') {
          return <McpAppBlock key={`${block.toolId}-${idx}`} block={block} />;
        }
        // DEMO-1121-WEBCHAT-CITATION — 근거 인용 블록(quote · 출처명 · 위치 · 링크).
        if (block.kind === 'citation') {
          return <CitationBlockView key={`citation-${idx}`} block={block} />;
        }
        // M3 (PLAN-rich-dev-feedback-multi-surface · 2026-05-13) —
        // Feedback Envelope-derived blocks. Merge key is the
        // envelope blockId so React's reconciler keeps the same
        // node across phase=start → delta → end (no remount, no
        // animation reset).
        if (block.kind === 'agent_thinking') {
          return <ThinkingPill key={`thinking-${block.blockId}`} block={block} />;
        }
        if (block.kind === 'agent_status') {
          return <StatusChip key={`status-${block.blockId}`} block={block} />;
        }
        if (block.kind === 'agent_plan') {
          return <PlanBlock key={`plan-${block.blockId}`} block={block} />;
        }
        // M4 (PLAN-rich-dev-feedback-multi-surface · 2026-05-13) —
        // tool.diff / tool.search-hit renderers. Same blockId merge
        // discipline as the M3 agent.* blocks.
        if (block.kind === 'tool_diff') {
          return <DiffBlock key={`diff-${block.blockId}`} block={block} preview={previewDiff} />;
        }
        if (block.kind === 'tool_search_hits') {
          return <SearchHitList key={`search-${block.blockId}`} block={block} />;
        }
        if (block.kind === 'tool_progress') {
          return <ToolProgressCard key={`progress-${block.blockId}`} block={block} />;
        }
        // Opportunistic followup §6.2 #6 (2026-05-13) — perf.tick
        // sparkline. One block per session (`<sid>:perf:session`),
        // SVG rendering of last 60 samples per metric.
        if (block.kind === 'perf_session') {
          return <PerfTickSparkline key={`perf-${block.blockId}`} block={block} />;
        }
        return null;
      })}
    </div>
  );
}

/**
 * WEB-CHAT-ENCAPSULATED-STEPS (대표 11-17): the folded details read as a capsule that says how many steps the agent took
 * («3 steps»), with the tool running now while the answer streams. A message without tool steps keeps «자세히».
 * Display only — the blocks, the transcript and the TUI renderer are untouched.
 */
function StepsSummary({ steps, running, streaming, workedMs = null }: { steps: number; running?: string; streaming: boolean; workedMs?: number | null }) {
  const t = useWords();
  const korean = useKorean();
  const stepWords = t(steps === 1 ? '{count} step' : '{count} steps', { count: steps });
  // DESKTOP-DIRECTOR-CHAT quiet chat — while the turn runs: one calm phase line (a soft pulse that stops under «reduce
  // motion»), no tool names; the steps stay folded until the person opens them.
  if (streaming) return <span data-elanous-quiet-progress role="status" aria-live="polite"
    className="animate-pulse motion-reduce:animate-none">{`${t(phaseWords(running))}…`}{steps > 0 && <span className="ml-1 text-muted-foreground/70">{`· ${stepWords}`}</span>}</span>;
  if (steps === 0) return <>{t('Details')}</>;
  // DESKTOP-SIMPLE-MODE — a finished turn reads «Worked for 57s · 3 steps ▸» (the steps unfold below).
  return <>
    <span aria-hidden="true" className={cn('mr-1 inline-block', !streaming && 'transition-transform group-open:rotate-90')}>{streaming ? '⋯' : '▸'}</span>
    {!streaming && workedMs !== null && <span data-elanous-worked-for>{`${t('Worked for {time}', { time: durationWords(workedMs, korean) })} · `}</span>}
    {stepWords}
    {running && <span className="ml-1 text-muted-foreground/80">· {running}</span>}
  </>;
}

// BrowserWidget owns these steps, including when the user expands the general work log.
function withoutBrowserCalls(blocks: ChatBlock[], browser: ReturnType<typeof browserWidget>) {
  if (!browser) return blocks;
  const ids = new Set(browser.steps.map(step => step.id));
  return blocks.filter(block => {
    if (block.kind === 'tool_use') return !ids.has(block.id);
    if (block.kind === 'tool_progress' && block.parentToolCallId) return !ids.has(block.parentToolCallId);
    if (block.kind === 'agent_status' && block.lastEvent?.startsWith('Using browser · ')) return false;
    return true;
  });
}

/** Keep the transcript intact while showing only speech, final prose, and result surfaces. */
function MinimalAssistantBody({ message, mobileSimple, onWeaveDraft }: { message: ChatMessageT; mobileSimple: boolean; onWeaveDraft?: Props['onWeaveDraft'] }) {
  const t = useWords();
  const korean = useKorean();
  const blocks = message.blocks ?? [];
  const completed = !message.streaming && !message.incomplete;
  // WEB-CHAT-ONE-SESSION-STABLE: while the answer streams, the text after the last tool call is shown as it is written
  // (it used to sit folded in the details until the turn ended, so the answer appeared all at once). Earlier narration
  // between tool calls stays in the capsule, the same split the finished message gets.
  // Only when the runtime says where the current segment starts (the ACP path, from the first delta): the SSE fallback
  // does not know whether text is narration before a tool call, so it keeps its streaming text folded as before.
  const liveKnown = !!message.streaming && message.finalTextStart !== undefined;
  // A page (or drafts) being written is the answer itself: it stays on the screen as each part closes, not folded until the turn ends.
  const livePage = liveKnown && /```(?:html-page|choices)\b/u.test(message.text.slice(message.finalTextStart ?? 0));
  // The answer ended while it was being read (the person stopped it, or the connection was cut): what was written stays on the screen.
  const stoppedKnown = !!message.incomplete && message.finalTextStart !== undefined;
  const split = completed || (liveKnown && !livePage) || stoppedKnown;
  // DESKTOP-DIRECTOR-CHAT quiet chat — a reloaded answer carries its tool calls as `🔧 <name>` lines: fold them like a live turn.
  const persisted = completed && message.finalTextStart === undefined && !blocks.some((block) => block.kind === 'tool_use')
    ? foldPersistedToolMarkers(message.text) : null;
  const finalText = message.halfAnswer ? message.text : persisted ? persisted.final : split ? message.text.slice(message.finalTextStart ?? 0) : '';
  const priorText = persisted ? persisted.prior : split ? message.text.slice(0, message.finalTextStart ?? 0) : message.text;
  // DESKTOP-HTML-WIDGET-INLINE-RENDER — an HTML report (and a PDF) a tool made is a result surface: it shows right under the
  // answer, never folded (it used to fall in neither list and vanish from the chat).
  const visible = blocks.filter((block) =>
    block.kind === 'html' || block.kind === 'pdf' || block.kind === 'organ_run' || block.kind === 'harness_ask' || block.kind === 'image' || block.kind === 'mcp_app' || block.kind === 'deploy_result'
    || block.kind === 'tool_diff' || block.kind === 'citation' || block.kind === 'sheet' || block.kind === 'workbook' || block.kind === 'found_values' || block.kind === 'creative_widget' || block.kind === 'app_card' || block.kind === 'schedule' || block.kind === 'feature' || block.kind === 'schedule_error' || block.kind === 'weave_draft' || block.kind === 'weave_card_choice' || block.kind === 'weave_draft_error' || block.kind === 'output_card',
  );
  const browser = browserWidget(blocks, !!message.streaming, Date.now(), t);
  const details = withoutBrowserCalls(blocks, browser);
  const hidden = details.filter((block) =>
    block.kind === 'tool_use' || block.kind === 'agent_thinking' || block.kind === 'agent_status'
    || block.kind === 'agent_plan'
    || block.kind === 'tool_search_hits' || block.kind === 'tool_progress'
    || block.kind === 'perf_session' || block.kind === 'debug_session',
  );
  // Tool result card text is separate from the cumulative assistant prose.
  const cardCandidates = blocks
    .filter((block): block is Extract<ChatBlock, { kind: 'text' }> => block.kind === 'text' && (message.streaming || block.text !== message.text))
    .flatMap((block) => extractElanousCards(block.text).cards)
    .concat(!message.streaming || !blocks.some((block) => block.kind === 'text' && block.text === message.text)
      ? extractElanousCards(priorText).cards : []);
  const renderedCardKeys = new Set(extractElanousCards(finalText).cards.map((card) => JSON.stringify(card)));
  const cards = cardCandidates.filter((card) => {
    const key = JSON.stringify(card);
    if (renderedCardKeys.has(key)) return false;
    renderedCardKeys.add(key);
    return true;
  });
  const hiddenResultText = blocks
    .filter((block): block is Extract<ChatBlock, { kind: 'text' }> => block.kind === 'text' && block.text !== message.text)
    .map((block) => extractElanousCards(block.text).text)
    .filter((text) => text.trim().length > 0);
  const hasDetails = (completed && !!browser) || hidden.length > 0 || priorText.trim().length > 0 || hiddenResultText.length > 0
    || (persisted?.steps ?? 0) > 0;
  const toolSteps = blocks.filter((block): block is Extract<ChatBlock, { kind: 'tool_use' }> => block.kind === 'tool_use');
  const stepCount = toolSteps.length || persisted?.steps || 0;
  const running = message.streaming ? toolSteps.filter((block) => block.status === 'running').at(-1)?.name : undefined;
  const terminal = terminalWidget(blocks);
  // Something of the answer is on the screen and nobody stopped it: say at its end that it was cut off.
  const byPerson = message.meta?.stopReason === 'aborted' || message.meta?.stopReason === 'cancelled';
  const cutOff = stoppedKnown && !message.halfAnswer && !!finalText.trim() && !byPerson;
  // CUSTOMER-A-WORKED-FOR (예행 3 D13) — a live turn carries its start; `timestamp` is then its end.
  const workedMs = completed ? (message.turnStartedAt !== undefined
    ? workedForMs(blocks, message.turnStartedAt, message.timestamp) : workedForMs(blocks, message.timestamp)) : null;
  // CHAT-FAILED-ANSWER-SAYS-WHY — why it failed and what to do, in the person's words. A half answer says it only when the reason is known.
  const why = message.incomplete && !byPerson && (!(cutOff || message.halfAnswer) || message.meta?.failure) ? answerFailureWords(message.meta?.failure, korean) : null;
  if (!finalText.trim() && visible.length === 0 && cards.length === 0 && !hasDetails && !terminal && !browser && !message.incomplete) return null;
  return (
    <div className="flex flex-col gap-2">
      {message.incomplete && !cutOff && !message.halfAnswer && <span role="status" className="text-xs text-muted-foreground">
        {byPerson ? t('Answer stopped') : t('Answer failed')}
      </span>}
      {browser && <BrowserWidget data={browser} streaming={!!message.streaming} />}
      {terminal && <TerminalRunWidget key={terminal.sessionId} data={terminal} />}
      {finalText.trim() && <CardTextBody text={finalText} showCards />}
      {message.finalAnswerCheckText && <details data-final-answer-checks><summary>{t('Checks')}</summary><pre className="whitespace-pre-wrap break-words">{message.finalAnswerCheckText}</pre></details>}
      {cutOff && <span role="status" className="text-xs text-muted-foreground">{t('The answer was cut off')}</span>}
      {why && <p data-answer-failure={message.meta?.failure ?? 'unknown'} className="text-sm">{why}</p>}
      {visible.length > 0 && <BlocksBody blocks={visible} showCards mobileSimple={mobileSimple} previewDiff onWeaveDraft={onWeaveDraft} />}
      {cards.map((card, index) => <ElanousCard key={`stream-card-${index}`} card={card} />)}
      {hasDetails && <details className="group text-xs text-muted-foreground" data-elanous-minimal-details
        {...(stepCount > 0 ? { 'data-elanous-steps-capsule': '', 'data-elanous-step-count': String(stepCount) } : {})}>
        <summary className={cn('cursor-pointer select-none', stepCount > 0
          && 'inline-flex w-fit list-none items-center rounded-full border border-border bg-muted/40 px-2 py-0.5 [&::-webkit-details-marker]:hidden')}>
          {browser?.live ? t('Details') : <StepsSummary steps={stepCount} {...(running ? { running } : {})} streaming={!!message.streaming} workedMs={workedMs} />}
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          {/* In the steps capsule the steps come first, in order; interim text, plan and status follow. */}
          {browser?.steps.map(step => <span key={step.id}>{step.text}</span>)}
          {details.map((block, index) => {
            if (block.kind !== 'tool_use' || (index > 0 && details[index - 1]?.kind === 'tool_use')) return null;
            const run: ChatBlock[] = [block];
            for (let next = index + 1; next < details.length && details[next]?.kind === 'tool_use'; next++) run.push(details[next]!);
            return <BlocksBody key={index} blocks={run} showCards={false} mobileSimple={mobileSimple} />;
          })}
          {priorText.trim() && <MarkdownBody text={priorText} />}
          {hiddenResultText.map((text, index) => <MarkdownBody key={`result-text-${index}`} text={text} />)}
          <BlocksBody blocks={hidden.filter((block) => block.kind !== 'debug_session' && block.kind !== 'tool_use')}
            showCards={false} mobileSimple={mobileSimple} />
          {/* The raw debug log stays one more fold away, so opening the steps shows the steps first. */}
          {hidden.filter((block): block is Extract<ChatBlock, { kind: 'debug_session' }> => block.kind === 'debug_session')
            .map((block) => <details key={block.blockId} data-elanous-debug-log>
              <summary className="cursor-pointer select-none">Debug log ({block.lines.length})</summary>
              <pre className="whitespace-pre-wrap break-all">{JSON.stringify(block.lines, null, 2)}</pre>
            </details>)}
        </div>
      </details>}
    </div>
  );
}

/** The ordinary view's line under an answer that did not finish: stopped by the person, or why it failed and what to do. */
function HowItEnded({ message }: { message: ChatMessageT }) {
  const t = useWords();
  const korean = useKorean();
  const byPerson = message.meta?.stopReason === 'aborted' || message.meta?.stopReason === 'cancelled';
  return <div className="mt-1 flex flex-col gap-1">
    <span role="status" className="text-xs text-muted-foreground">{t(message.halfAnswer ? 'Stopped here' : byPerson ? 'Answer stopped' : 'Answer failed')}</span>
    {!byPerson && (!message.halfAnswer || message.meta?.failure) && <p data-answer-failure={message.meta?.failure ?? 'unknown'}>{answerFailureWords(message.meta?.failure, korean)}</p>}
  </div>;
}

function PersonaIdentity({ persona }: { persona: NonNullable<ChatMessageT['persona']> }) {
  return <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground" data-elanous-persona={persona.personaId}>
    {persona.avatarUrl
      ? <img src={persona.avatarUrl} alt="" className="h-6 w-6 rounded-full object-cover" />
      : <span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full bg-muted text-[11px]">{persona.displayName.slice(0, 1)}</span>}
    <span className="font-medium" style={persona.brandColor ? { color: persona.brandColor } : undefined}>{persona.displayName}</span>
  </div>;
}

export function ChatMessageView({ message, mobileSimple = false, minimal = false, onWeaveDraft, onContinue }: Props) {
  const t = useWords();
  // While an answer arrives, the card is drawn again each second, so a quiet brain still changes what the person reads.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!message.streaming) return;
    const id = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(id);
  }, [message.streaming]);
  const elapsed = message.streaming ? Math.max(0, clock - message.timestamp) : 0;
  const isUser = message.role === 'user';
  const isMeta = message.role === 'meta';
  const isSystem = message.role === 'system';
  const time = new Date(message.timestamp).toLocaleTimeString();

  if (isMeta) {
    if (minimal) return <div className="px-4 py-1">
      {message.blocks?.some((block) => block.kind === 'harness_ask') &&
        <BlocksBody blocks={message.blocks.filter((block) => block.kind === 'harness_ask')} showCards={false} mobileSimple={mobileSimple} />}
      <details className="text-xs text-muted-foreground" data-elanous-minimal-details>
        <summary className="cursor-pointer select-none">{t('Details')}</summary>
        <pre className="mt-1 whitespace-pre-wrap font-mono">{message.text}</pre>
      </details>
    </div>;
    return (
      <div className="px-2 py-1 text-[11px] text-muted-foreground italic">
        <pre className="whitespace-pre-wrap font-mono text-[11px]">{message.text}</pre>
        {message.blocks?.some((block) => block.kind === 'harness_ask') &&
          <BlocksBody blocks={message.blocks} showCards={false} mobileSimple={mobileSimple} />}
      </div>
    );
  }

  // PP-9 — daemon-classified system message (REPL meta-command output
  // that used to echo into xterm via ANSI \x1b[31m / \x1b[2m). Renders
  // a red badge for `error`, dim italic for `note`. The styling has to
  // be loud enough to distinguish from a normal agent reply but not so
  // loud that an `:agent error — abort` looks like a fatal runtime crash.
  if (isSystem) {
    if (minimal && message.meta?.systemLevel !== 'error') return <div className="px-4 py-1">
      <details className="text-xs text-muted-foreground" data-elanous-minimal-details>
        <summary className="cursor-pointer select-none">{t('Details')}</summary>
        <pre className="mt-1 whitespace-pre-wrap font-mono">{message.text}</pre>
      </details>
    </div>;
    const level = message.meta?.systemLevel ?? 'note';
    const isError = level === 'error';
    return (
      <div className="px-3 py-2">
        <div
          className={cn(
            'rounded-md border px-3 py-2 text-xs font-mono',
            isError
              ? 'border-rose-500/60 bg-rose-500/10 text-rose-300'
              : 'border-border/60 bg-muted/40 text-muted-foreground italic',
          )}
        >
          <div className="flex items-baseline gap-2">
            <span className={cn('shrink-0 text-[10px] font-semibold uppercase tracking-wide',
              isError ? 'text-rose-400' : 'text-muted-foreground/70')}
            >
              {isError ? '⚠ Error' : 'Note'}
            </span>
            <pre className="flex-1 whitespace-pre-wrap break-all">{isError ? 'The request could not be completed.' : message.text}</pre>
          </div>
          {!isError && <div className="mt-1 text-[10px] text-muted-foreground/80">{time}</div>}
        </div>
      </div>
    );
  }

  // Phase B-2 — when the SSE consumer attached a blocks list, render
  // it instead of the flat text. Empty blocks fall back to the text
  // path so a placeholder message (B-1) still streams correctly.
  const useBlocks = Array.isArray(message.blocks) && message.blocks.length > 0;

  if (minimal && !isUser) {
    const hasContent = message.text.trim().length > 0 || useBlocks || message.incomplete;
    if (!hasContent) return null;
    // `data-elanous-message` / `-streaming`: stable hooks for the one-session web chat E2E (WEB-CHAT-ONE-SESSION-STABLE).
    return <AnswerArriving.Provider value={!!message.streaming}><AnswerElapsed.Provider value={elapsed || 0}><AnswerStopped.Provider value={!!message.incomplete && (message.meta?.stopReason === 'aborted' || message.meta?.stopReason === 'cancelled')}><div className="flex justify-start px-4 py-3" data-elanous-message={message.role} data-elanous-streaming={message.streaming ? 'true' : 'false'} data-elanous-incomplete={message.incomplete ? 'true' : 'false'}>
      {/* Assistant text sits on the page, unboxed (DESKTOP-THEME-BRAND-POLISH). */}
      {/* DESKTOP-HTML-WIDGET-INLINE-RENDER W2 — a message carrying an HTML report spans the chat (globals.css · data-elanous-message-body). */}
      <div data-elanous-message-body="" className="w-full max-w-3xl text-sm text-foreground">
        {message.persona && <PersonaIdentity persona={message.persona} />}
        {message.halfAnswer && <span role="status">{t('Stopped here')}</span>}
        <MinimalAssistantBody message={message.halfAnswer && message.text === 'Try again' ? { ...message, text: t('Try again') } : message} mobileSimple={mobileSimple} onWeaveDraft={onWeaveDraft} />
        {message.halfAnswer && onContinue && <button type="button" onClick={onContinue} className="rounded border px-2 py-1">{t('Go on')}</button>}
        {message.sourceUsage && !message.streaming && !message.incomplete && <SourcesUsedLine usage={message.sourceUsage} />}
      </div>
    </div></AnswerStopped.Provider></AnswerElapsed.Provider></AnswerArriving.Provider>;
  }

  const browser = !isUser ? browserWidget(message.blocks ?? [], !!message.streaming, Date.now(), t) : null;
  const terminal = !isUser ? terminalWidget(message.blocks ?? []) : null;
  return (
    <div className={cn('flex gap-3 px-4 py-3', isUser ? 'justify-end' : 'justify-start')} data-elanous-message={message.role} data-elanous-streaming={message.streaming ? 'true' : 'false'} data-elanous-incomplete={message.incomplete ? 'true' : 'false'}>
      <div
        {...(!isUser ? { 'data-elanous-message-body': '' } : {})}
        className={cn(
          'text-sm',
          isUser
            ? 'max-w-[75%] rounded-2xl rounded-br-md bg-bubble-user px-3.5 py-2 text-foreground'
            : 'w-full max-w-3xl text-foreground',
        )}
      >
        {message.persona && <PersonaIdentity persona={message.persona} />}
        {terminal && <TerminalRunWidget key={terminal.sessionId} data={terminal} />}
        {browser && <BrowserWidget data={browser} streaming={!!message.streaming} />}
        <AnswerArriving.Provider value={!!message.streaming}><AnswerElapsed.Provider value={elapsed || 0}><AnswerStopped.Provider value={!isUser && !!message.incomplete && (message.meta?.stopReason === 'aborted' || message.meta?.stopReason === 'cancelled')}>{useBlocks
          ? <BlocksBody blocks={withoutBrowserCalls(message.blocks!, browser)} showCards={!isUser} mobileSimple={mobileSimple} onWeaveDraft={onWeaveDraft} />
          : <CardTextBody text={message.text} showCards={!isUser} />}</AnswerStopped.Provider></AnswerElapsed.Provider></AnswerArriving.Provider>
        {!isUser && message.finalAnswerCheckText && <details data-final-answer-checks><summary>{t('Checks')}</summary><pre className="whitespace-pre-wrap break-words">{message.finalAnswerCheckText}</pre></details>}
        {!isUser && message.incomplete && <HowItEnded message={message} />}
        {!isUser && message.sourceUsage && !message.streaming && !message.incomplete && <SourcesUsedLine usage={message.sourceUsage} />}
        <div className="mt-1 flex items-center gap-2 text-[10px] text-muted-foreground/80">
          <span>{time}</span>
          {/* ⭐ 어느 터미널과의 대화인가 — 웹터미널 Dock 만 채운다. 없으면 안 그린다.
              탭을 바꿔도 이 배지는 «그 메시지가 나눈 상대»를 계속 말한다. */}
          {message.terminalId && (
            <span
              title={t('The terminal this message was about')}
              className="rounded border border-border/60 bg-muted/60 px-1 font-mono text-[9px] leading-4"
            >
              {message.terminalId}
            </span>
          )}
          {message.meta?.provider && (
            <span title={t('The model that answered')}>
              · {message.meta.provider}
              {message.meta.model ? ` · ${message.meta.model}` : ''}
            </span>
          )}
          {message.meta?.stopReason && !message.incomplete && <span>· {message.meta.stopReason}</span>}
        </div>
      </div>
    </div>
  );
}
