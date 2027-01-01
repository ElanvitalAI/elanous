'use client';

import { ElanousMark } from './ElanousMark';
import { botCallName } from '@/lib/bot-called';
import { SharedCards } from '@/components/share/SharedCards';
import { readShared } from '../../../../../src/share/shared-thing';
import { OfficeRolloutCard } from './OfficeRolloutCard';
import type { RolloutSummary } from '../../../../../src/domains/office-rollout-card';
import type { ChatCard } from '../../../../../src/domains/chat-card';
import { OrganRunCard } from './OrganRunCard';
import { OutputCardView } from './blocks/OutputCardView';
import { chatCardKind, chatCardLabel, validateChatCard, type PrStatusData } from '../../../../../src/domains/chat-card';
import { CanvasAgentWidget } from '@/components/workflows/CanvasAgentCatalog';
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { KeepAnswer } from '@/components/saved/KeepAnswer';
import { HandOutButton } from '@/components/saved/HandOutButton';
import { MarkdownText } from '@/components/markdown/MarkdownText';
import { CHAT_REMARK_PLUGINS } from '@/lib/markdown-render';
import { extractElanousCards } from '@/lib/elanous-card';
import { ElanousCard } from './ElanousCard';
import { DeployResultCard } from './DeployResultCard';
import { ContextSourcesCard } from './ContextSourcesCard';
import { HarnessAskCard } from './HarnessAskCard';
import { cn } from '@/lib/utils';
import { LINE_LOST } from '@/lib/acp-reopen';
import type { ChatBlock, ChatMessage as ChatMessageT } from '@/lib/chat-runtime';
import type { SourceUsage } from '@/lib/source-usage';
import { CollapsibleCodeBlock } from '@/components/agent/CollapsibleCodeBlock';
import { ThinkingPill } from './blocks/ThinkingPill';
import { splitAnswer } from '@/lib/chat-quiet-steps';
import { TurnWork } from './TurnWork';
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
import { AppQuestionBlock } from './blocks/AppQuestionCard';
import { MyAppChatCard } from './blocks/MyAppChatCard';
import { ScheduleCard } from './blocks/ScheduleCard';
import { FeatureCard } from './blocks/FeatureCard';
import { DrawingChanged } from '../design/DrawingChanged';
import { MadePictureCard } from './blocks/MadePictureCard';
import { SketchCard } from '../draw-together/SketchCard';
import { WeaveCardChoice, WeaveDraftCard } from './blocks/WeaveDraftCard';
import { ImageGallery, type GalleryImage } from './blocks/ImageGallery';
import { SheetWidget } from './blocks/SheetWidget';
import { FoundValuesCard } from './blocks/FoundValues';
import { GoogleSheetWidget, WorkbookWidget } from './blocks/WorkbookWidget';
import Link from 'next/link';
import { googleSheetLink } from '@/lib/workbook';
import { extractLanguage, extractText } from '@/lib/code-block-preview';
import { chatLinkHref, parseDecisionBlock, projectFileSrc, pdfHref, sheetSourceOfLanguage } from '@/lib/rich-widgets';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { InlineDecisionCard } from './blocks/InlineDecisionCard';
import { PdfCard } from './blocks/PdfCard';
import { ChatFileLink } from './blocks/ChatFileLink';
import { chatFilePlace } from '@/lib/chat-file';
import { AnswerPage, pageSoFar, wholePage } from './blocks/ChatPageCard';
import { ChatChoices } from './blocks/ChatChoices';
import { WorkPageCard } from './blocks/WorkPageCard';
import { AnswerArriving, AnswerElapsed, AnswerStopped, ChatDiagram } from './blocks/ChatDiagram';
import { ChatChart } from './blocks/ChatChart';
import { ChatMap } from './blocks/ChatMap';
import { InstantAppCard } from './blocks/InstantAppCard';
import { Paperclip } from 'lucide-react';
import { instantAppOf } from '@/lib/instant-app';
import { ChatLive, ChatNext } from './blocks/ChatLive';
import { HtmlArtifactCard } from './blocks/HtmlArtifactCard';
import { paragraphHtmlHref } from '@/lib/html-artifact';
import { browserWidget } from '@/lib/browser-activity';
import { BrowserWidget } from './BrowserWidget';
import { terminalWidget } from '@/lib/terminal-activity';
import { useKorean, useWords, type Words } from '@/lib/screen-words';
import { answerFailureWords } from '@/lib/answer-failure';
import { TOOL_FAILURE_WORDS } from '../../../../../src/acp/tool-outcome';
import { StepLine } from './blocks/StepList';
import { TerminalRunWidget } from './blocks/TerminalRunWidget';
import { TogetherCard } from './blocks/TogetherCard';
import { togetherSummaryRequest } from '@/lib/together-card';

// 근거 URL 인용은 새 탭으로 연다 — 같은 탭 이동이면 bare 웹채팅(대화 상태 메모리뿐)이 사라진다.
function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const place = projectFileSrc(href ?? '') ? null : chatFilePlace(href);
  if (place) return <ChatFileLink place={place}>{children}</ChatFileLink>;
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
  if (language === 'map') return <ChatMap text={extractText(children)} code={<CollapsibleCodeBlock>{children}</CollapsibleCodeBlock>} />;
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
  if (language === 'live') return <ChatLive text={extractText(children)} code={<CollapsibleCodeBlock>{children}</CollapsibleCodeBlock>} />;
  if (language === 'next') return <ChatNext text={extractText(children)} />;
  if (language === 'html-app') {
    const app = instantAppOf(extractText(children));
    return app ? <InstantAppCard block={app} code={<CollapsibleCodeBlock>{children}</CollapsibleCodeBlock>} /> : <PageBeingWritten>{children}</PageBeingWritten>;
  }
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
  const place = projectFileSrc(src) ? null : chatFilePlace(src);
  if (place) return <ChatFileLink place={place}>{alt || undefined}</ChatFileLink>;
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
const MARKDOWN_COMPONENTS = { pre: RichPre, a: MarkdownLink, img: MarkdownImage, p: RichParagraph, table: MarkdownTable, li: StepLine };
// User-supplied card fences are source, not trusted assistant card output.
function UserPre({ children }: { children?: ReactNode }) {
  const language = extractLanguage(children);
  return language === 'map' || language === 'chat-card' || language === 'html-page' || language === 'html-app' || language === 'elanous-work' || language === 'mermaid' || language === 'chart' || language === 'choices' || language === 'live' || language === 'next' || wholePage(language, extractText(children)) ? <pre>{children}</pre> : <RichPre>{children}</RichPre>;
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
// ROOMS-ONE-PERSON-AND-BOTS — a room draws what a chat draws, by the same parts. Only the cards that stand for something real outside the
// words (a decision, a work card) stay text there: a bot in a room only writes, so its words must never look like one of those.
function RoomPre({ children }: { children?: ReactNode }) {
  const language = extractLanguage(children);
  return language === 'map' || language === 'decision' || language === 'chat-card' || language === 'elanous-work' ? <CollapsibleCodeBlock>{children}</CollapsibleCodeBlock> : <RichPre>{children}</RichPre>;
}
const ROOM_MARKDOWN_COMPONENTS = { ...MARKDOWN_COMPONENTS, pre: RoomPre };
/** The words of one line outside the chat page, drawn like in the chat. `by` person: their own text, shown as text. */
export function AnswerWords({ text, by, arriving = false }: { text: string; by: 'person' | 'bot'; arriving?: boolean }) {
  return <AnswerArriving.Provider value={arriving}><MarkdownBody text={text} userMessage={by === 'person'} components={by === 'bot' ? ROOM_MARKDOWN_COMPONENTS : undefined} /></AnswerArriving.Provider>;
}
const WIDGET_MARKDOWN_COMPONENTS = { ...MARKDOWN_COMPONENTS, pre: CanvasWidgetPre };

interface Props {
  message: ChatMessageT;
  mobileSimple?: boolean;
  minimal?: boolean;
  onWeaveDraft?: (choice: import('../../../../../src/graph-v2/author/chat-weave-types').WeaveCardChoice, draft: import('../../../../../src/graph-v2/author/chat-weave-types').WeaveDraftCard) => void;
  onContinue?: () => void;
  onAskAgain?: () => void;
  onStopSummary?: (text: string) => void;
  /** The whole turn whose work can be opened under this answer · null = its work is opened elsewhere (lib/chat-quiet-steps.ts quietTurns).
   *  Left out: the message is a turn of its own. */
  turn?: readonly ChatMessageT[] | null;
  /** Stands beside the bubble of the person's own message, never under it: it takes no line. */
  beside?: ReactNode;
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
const chatAddress = (url: string): boolean => !!(projectFileSrc(url) || chatFilePlace(url));

export function MarkdownBody({ text, canvasWidgets = false, userMessage = false, components }: { text: string; canvasWidgets?: boolean; userMessage?: boolean; components?: typeof MARKDOWN_COMPONENTS }) {
  return (
    <div
      {...(!userMessage ? { 'data-chat-answer': '' } : {})}
      className="prose prose-sm max-w-none break-words [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:rounded [&_code]:font-mono [&_code]:text-xs [&_p]:my-1 [&_table]:text-xs [&_ul]:list-disc [&_ul]:pl-5 [&_ul.contains-task-list]:list-none [&_ol]:list-decimal [&_ol]:pl-5"
    >
      <MarkdownText
        text={text}
        plugins={CHAT_REMARK_PLUGINS}
        components={components ?? (userMessage ? USER_MARKDOWN_COMPONENTS : canvasWidgets ? WIDGET_MARKDOWN_COMPONENTS : MARKDOWN_COMPONENTS)}
        own={chatAddress}
      />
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
          {!!block.args && Object.keys(block.args).length > 0 && <pre className="mt-1 overflow-x-auto rounded bg-background/60 p-1.5 text-[11px] leading-tight">
            {JSON.stringify(block.args, null, 2)}
          </pre>}
          {children}
        </div>
      ) : <pre className="mt-1 overflow-x-auto rounded bg-background/60 p-1.5 text-[11px] leading-tight">
        {JSON.stringify(block.args, null, 2)}
      </pre>)}
    </div>
  );
}

/** Phase B-2/B-3 (PWA chat streaming · 2026-05-06) — multimodal block
 *  renderer. text → markdown; image → inline `<img>`; tool_use →
 *  status pill with optional args expand. */
export function BlocksBody({ blocks, showCards, mobileSimple = false, previewDiff = false, onWeaveDraft, onStopSummary, userMessage = false }: { blocks: ChatBlock[]; showCards: boolean; mobileSimple?: boolean; previewDiff?: boolean; onWeaveDraft?: Props['onWeaveDraft']; onStopSummary?: Props['onStopSummary']; userMessage?: boolean }) {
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
          return run ? <ImageGallery key={idx} images={run} userMessage={userMessage} /> : null;
        }
        if (block.kind === 'file') return <div key={`file-${idx}`} className="flex items-start gap-1.5"><Paperclip aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" /><div className="min-w-0"><ChatFileLink place={block.place} /></div></div>;
        if (block.kind === 'creative_widget') return <CreativeWidgetCard key={block.id} id={block.id} />;
        if (block.kind === 'found_values') return <FoundValuesCard key={`found-${block.toolId}`} found={block.found} />;
        if (block.kind === 'app_card') return <AppCardWidget key={`app-${block.app.id}`} app={block.app} />;
        if (block.kind === 'app_question') return <AppQuestionBlock key={`app-question-${block.askId}`} {...block} />;
        if (block.kind === 'my_app') return <MyAppChatCard key={`my-app-${block.id}`} id={block.id} />;
        if (block.kind === 'made_picture') return <MadePictureCard key={`made-${block.toolId}`} picture={block.picture} />;
        if (block.kind === 'drawing') return <DrawingChanged key={`drawing-${block.toolId}`} change={block.change} />;
        if (block.kind === 'sketch') return <SketchCard key={`sketch-${block.toolId}`} id={block.toolId} wish={block.wish} />;
        if (block.kind === 'feature') return <FeatureCard key={`feature-${block.toolId}`} card={block.card} />;
        if (block.kind === 'schedule') return <ScheduleCard key={`schedule-${block.proposal.id}`} initial={block.proposal} />;
        if (block.kind === 'output_card') return <OutputCardView key={`output-card-${block.card.ref.run}`} card={block.card} />;
        // While the team works its line over the message box says it (TeamLine); the card is the result.
        if (block.kind === 'together') return block.card.running ? null : <TogetherCard key={`together-${idx}`} card={block.card} onSummary={onStopSummary ? () => onStopSummary(togetherSummaryRequest(block.card)) : undefined} />;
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

/** The minimal view shows these parts of an answer as they are. One kind a line: two additions then never meet. */
const SHOWN_IN_MINIMAL: readonly ChatBlock['kind'][] = [
  'html',
  'pdf',
  'organ_run',
  'harness_ask',
  'image',
  'mcp_app',
  'deploy_result',
  'tool_diff',
  'citation',
  'sheet',
  'workbook',
  'found_values',
  'creative_widget',
  'app_card',
  'app_question',
  'schedule',
  'feature',
  'drawing',
  'made_picture',
  'sketch',
  'schedule_error',
  'weave_draft',
  'weave_card_choice',
  'weave_draft_error',
  'output_card',
  'together',
  'my_app',
];

/** Only speech, the final prose and result surfaces; null = this message says nothing in the talk. What was done stands in TurnWork. */
function minimalAnswer({ message, mobileSimple, onWeaveDraft, onStopSummary, t, korean }: { message: ChatMessageT; mobileSimple: boolean; onWeaveDraft?: Props['onWeaveDraft']; onStopSummary?: Props['onStopSummary']; t: Words; korean: boolean }): ReactNode {
  const blocks = message.blocks ?? [];
  const completed = !message.streaming && !message.incomplete;
  const { finalText, priorText } = splitAnswer(message);
  // DESKTOP-HTML-WIDGET-INLINE-RENDER — an HTML report (and a PDF) a tool made is a result surface: it shows right under the
  // answer, never folded (it used to fall in neither list and vanish from the chat).
  const visible = blocks.filter((block) => SHOWN_IN_MINIMAL.includes(block.kind));
  const browser = browserWidget(blocks, !!message.streaming, Date.now(), t);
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
  const terminal = terminalWidget(blocks);
  // Something of the answer is on the screen and nobody stopped it: say at its end that it was cut off.
  const byPerson = message.meta?.stopReason === 'aborted' || message.meta?.stopReason === 'cancelled';
  const cutOff = !!message.incomplete && message.finalTextStart !== undefined && !message.halfAnswer && !!finalText.trim() && !byPerson;
  // CHAT-FAILED-ANSWER-SAYS-WHY — why it failed and what to do, in the person's words. A half answer says it only when the reason is known.
  const why = message.incomplete && !byPerson && (!(cutOff || message.halfAnswer) || message.meta?.failure) ? answerFailureWords(message.meta?.failure, korean) : null;
  if (!finalText.trim() && (completed || !message.interimText) && visible.length === 0 && cards.length === 0 && !terminal && !browser && !message.incomplete && !message.lineLost) return null;
  return (
    <div className="flex flex-col gap-2">
      {message.incomplete && !cutOff && !message.halfAnswer && <span role="status" className="text-xs text-muted-foreground">
        {byPerson ? t('Answer stopped') : t(message.meta?.failure === LINE_LOST ? 'The answer was cut off' : 'Answer failed')}
      </span>}
      {browser && <BrowserWidget data={browser} streaming={!!message.streaming} />}
      {terminal && <TerminalRunWidget key={terminal.sessionId} data={terminal} />}
      {!completed && message.interimText && <section data-elanous-so-far aria-label={t('Found so far')}>
        <p className="text-xs text-muted-foreground">{t('Found so far')}</p>
        <MarkdownBody text={message.interimText} />
      </section>}
      {finalText.trim() && <CardTextBody text={finalText} showCards />}
      {cutOff && <span role="status" className="text-xs text-muted-foreground">{t('The answer was cut off')}</span>}
      {why && <WhyNoAnswer failure={message.meta?.failure} className="text-sm" />}
      {visible.length > 0 && <BlocksBody blocks={visible} showCards mobileSimple={mobileSimple} previewDiff onWeaveDraft={onWeaveDraft} onStopSummary={onStopSummary} />}
      {cards.map((card, index) => <ElanousCard key={`stream-card-${index}`} card={card} />)}
    </div>
  );
}

/** These are repaired where the AI is connected. */
const REPAIRED_IN_SETTINGS = new Set(['sign-in', 'spent', 'not-allowed', 'code-ended', 'code-spent', 'code-not-allowed']);

/** Why there is no answer, and the way to where that is repaired. */
function WhyNoAnswer({ failure, className }: { failure?: string; className?: string }) {
  const t = useWords();
  const korean = useKorean();
  return <>
    <p data-answer-failure={failure ?? 'unknown'} className={className}>{failure === LINE_LOST ? t('The connection was lost before the answer ended. Look in the chat before you ask again.') : answerFailureWords(failure, korean)}</p>
    {failure && REPAIRED_IN_SETTINGS.has(failure) && <Link href="/settings#ai" data-el="chat.failure.connect" className="inline-flex min-h-11 items-center self-start text-sm text-link underline underline-offset-4">{t('Connect AI')}</Link>}
  </>;
}

/** The ordinary view's line under an answer that did not finish: stopped by the person, or why it failed and what to do. */
function HowItEnded({ message }: { message: ChatMessageT }) {
  const t = useWords();
  const byPerson = message.meta?.stopReason === 'aborted' || message.meta?.stopReason === 'cancelled';
  return <div className="mt-1 flex flex-col gap-1">
    <span role="status" className="text-xs text-muted-foreground">{t(message.halfAnswer ? 'Stopped here' : byPerson ? 'Answer stopped' : message.meta?.failure === LINE_LOST ? 'The answer was cut off' : 'Answer failed')}</span>
    {!byPerson && (!message.halfAnswer || message.meta?.failure) && <WhyNoAnswer failure={message.meta?.failure} />}
  </div>;
}

/** The line is lost while an answer is written: nothing is asked again, and the person need not either. */
function LineLost() {
  const t = useWords();
  return <p role="status" data-el="chat.line-lost" className="mt-1 text-sm text-muted-foreground">{t('The connection was lost. Connecting again. You need not ask again.')}</p>;
}

function PersonaIdentity({ persona }: { persona: NonNullable<ChatMessageT['persona']> }) {
  return <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground" data-el="chat.answer.bot" data-elanous-persona={persona.personaId}>
    {persona.avatarUrl
      ? <img src={persona.avatarUrl} alt="" className="h-6 w-6 rounded-full object-cover" />
      : <span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full bg-muted text-[11px]">{botCallName(persona.displayName).slice(0, 1)}</span>}
    <span className="font-medium" style={persona.brandColor ? { color: persona.brandColor } : undefined}>{botCallName(persona.displayName)}</span>
  </div>;
}

/** PHONE-APP-B — at phone width an answer says whose it is: the mark and the name over it (phone-chat.css shows it). */
function PhoneAnswerName() {
  const t = useWords();
  return <div data-elanous-phone-name className="mb-1 items-center gap-2.5">
    <ElanousMark size={26} />
    <span className="font-semibold">{t('Elanous')}</span>
  </div>;
}

export function ChatMessageView({ message, mobileSimple = false, minimal = false, onWeaveDraft, onContinue, onAskAgain, onStopSummary, turn, beside }: Props) {
  const t = useWords();
  const korean = useKorean();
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
  const shared = isUser ? readShared(message.text) : null;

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
            <span className={cn('shrink-0 text-[11px] font-semibold uppercase tracking-wide',
              isError ? 'text-rose-400' : 'text-muted-foreground/70')}
            >
              {isError ? '⚠ Error' : 'Note'}
            </span>
            <pre className="flex-1 whitespace-pre-wrap break-all">{isError ? 'The request could not be completed.' : message.text}</pre>
          </div>
          {!isError && <div className="mt-1 text-[11px] text-muted-foreground/80">{time}</div>}
        </div>
      </div>
    );
  }

  // Phase B-2 — when the SSE consumer attached a blocks list, render
  // it instead of the flat text. Empty blocks fall back to the text
  // path so a placeholder message (B-1) still streams correctly.
  const useBlocks = Array.isArray(message.blocks) && message.blocks.length > 0;

  if (minimal && !isUser) {
    const hasContent = message.text.trim().length > 0 || useBlocks || message.incomplete || message.lineLost;
    const work = turn === undefined ? (message.streaming ? null : [message]) : turn;
    const answer = hasContent ? minimalAnswer({ message: message.halfAnswer && message.text === 'Try again' ? { ...message, text: t('Try again') } : message, mobileSimple, onWeaveDraft, onStopSummary, t, korean }) : null;
    // A step of the work is not a line of the talk. A turn that only worked keeps one small line, where its last message stands.
    if (!answer) return work && <TurnWork turn={work} mobileSimple={mobileSimple} className="px-4 py-1" />;
    // `data-elanous-message` / `-streaming`: stable hooks for the one-session web chat E2E (WEB-CHAT-ONE-SESSION-STABLE).
    return <AnswerArriving.Provider value={!!message.streaming}><AnswerElapsed.Provider value={elapsed || 0}><AnswerStopped.Provider value={!!message.incomplete && (message.meta?.stopReason === 'aborted' || message.meta?.stopReason === 'cancelled')}><div className="flex justify-start px-4 py-3" data-elanous-message={message.role} data-elanous-streaming={message.streaming ? 'true' : 'false'} data-elanous-incomplete={message.incomplete ? 'true' : 'false'}>
      {/* Assistant text sits on the page, unboxed (DESKTOP-THEME-BRAND-POLISH). */}
      {/* DESKTOP-HTML-WIDGET-INLINE-RENDER W2 — a message carrying an HTML report spans the chat (globals.css · data-elanous-message-body). */}
      <div data-elanous-message-body="" className="w-full max-w-3xl text-sm text-foreground">
        {message.persona ? <PersonaIdentity persona={message.persona} /> : mobileSimple && !isUser && <PhoneAnswerName />}
        {message.halfAnswer && <span role="status">{t('Stopped here')}</span>}
        {answer}
        {message.lineLost && <LineLost />}
        {message.halfAnswer && onContinue && <button type="button" onClick={onContinue} className="rounded border px-2 py-1">{t('Go on')}</button>}
        {onAskAgain && <button type="button" data-elanous-ask-again onClick={onAskAgain} className="mt-2 min-h-11 rounded border px-3 py-1">{t('Ask again')}</button>}
        {message.sourceUsage && !message.streaming && !message.incomplete && <SourcesUsedLine usage={message.sourceUsage} />}
        {work && <TurnWork turn={work} mobileSimple={mobileSimple} className="mt-2" />}
        {!message.streaming && !message.incomplete && <><KeepAnswer text={message.text.slice(message.finalTextStart ?? 0)} /><HandOutButton text={message.text.slice(message.finalTextStart ?? 0)} /></>}
      </div>
    </div></AnswerStopped.Provider></AnswerElapsed.Provider></AnswerArriving.Provider>;
  }

  const browser = !isUser ? browserWidget(message.blocks ?? [], !!message.streaming, Date.now(), t) : null;
  const terminal = !isUser ? terminalWidget(message.blocks ?? []) : null;
  return (
    <div className={cn('flex gap-3 px-4 py-3', isUser ? 'justify-end' : 'justify-start')} data-elanous-message={message.role} data-elanous-streaming={message.streaming ? 'true' : 'false'} data-elanous-incomplete={message.incomplete ? 'true' : 'false'}>
      {isUser && beside}
      <div
        {...(!isUser ? { 'data-elanous-message-body': '' } : {})}
        className={cn(
          'text-sm',
          isUser
            ? 'max-w-[75%] rounded-2xl rounded-br-md bg-bubble-user px-3.5 py-2 text-foreground'
            : 'w-full max-w-3xl text-foreground',
        )}
      >
        {message.persona ? <PersonaIdentity persona={message.persona} /> : mobileSimple && !isUser && <PhoneAnswerName />}
        {terminal && <TerminalRunWidget key={terminal.sessionId} data={terminal} />}
        {browser && <BrowserWidget data={browser} streaming={!!message.streaming} />}
        <AnswerArriving.Provider value={!!message.streaming}><AnswerElapsed.Provider value={elapsed || 0}><AnswerStopped.Provider value={!isUser && !!message.incomplete && (message.meta?.stopReason === 'aborted' || message.meta?.stopReason === 'cancelled')}>{shared
          ? <>{shared.said && <CardTextBody text={shared.said} showCards={false} />}<SharedCards things={shared.things} mine draws /></>
          : useBlocks
          ? <BlocksBody blocks={withoutBrowserCalls(message.blocks!, browser)} showCards={!isUser} mobileSimple={mobileSimple} onWeaveDraft={onWeaveDraft} onStopSummary={onStopSummary} userMessage={isUser} />
          : <CardTextBody text={message.text} showCards={!isUser} />}</AnswerStopped.Provider></AnswerElapsed.Provider></AnswerArriving.Provider>
        {!isUser && message.finalAnswerCheckText && <details data-final-answer-checks><summary>{t('Checks')}</summary><pre className="whitespace-pre-wrap break-words">{message.finalAnswerCheckText}</pre></details>}
        {!isUser && message.lineLost && <LineLost />}
        {!isUser && message.incomplete && <HowItEnded message={message} />}
        {!isUser && message.sourceUsage && !message.streaming && !message.incomplete && <SourcesUsedLine usage={message.sourceUsage} />}
        {!isUser && !message.streaming && !message.incomplete && <><KeepAnswer text={message.text.slice(message.finalTextStart ?? 0)} /><HandOutButton text={message.text.slice(message.finalTextStart ?? 0)} /></>}
        <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground/80">
          <span>{time}</span>
          {/* ⭐ 어느 터미널과의 대화인가 — 웹터미널 Dock 만 채운다. 없으면 안 그린다.
              탭을 바꿔도 이 배지는 «그 메시지가 나눈 상대»를 계속 말한다. */}
          {message.terminalId && (
            <span
              title={t('The terminal this message was about')}
              className="rounded border border-border/60 bg-muted/60 px-1 font-mono text-[11px] leading-4"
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
