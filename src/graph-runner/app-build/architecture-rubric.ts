import { createHash } from 'node:crypto';
import type { Root, RootContent } from 'mdast';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import {
  ARCHITECTURE_SECTION_KEYS,
  checkArchitectureDocument,
  type ArchitectureCheckIssue,
  type ArchitectureSectionKey,
} from './architecture-check.js';
import { renderArchitectureDocument, type ArchitectureRender } from './architecture-render.js';
import { extractMermaidBlocks, parseMermaidBlocks, type MermaidParseIssue } from './mermaid-parse.js';
import { missingPdfBodySections } from '../architecture-output/pdf-body.js';
import { generateStructuredDesign } from '../architecture-output/structured-design.js';
import { exportEditableDiagram } from '../architecture-output/editable-exports.js';

/** ARCH-DOC-PRO practical-quality rubric thresholds (JUD rubric: human + 2 blind domains). */
export const ARCH_DOC_PRO_MIN_SCORE = 85; // not-policy: ARCH-DOC-PRO JUD rubric pass floor (85/100)
export const ARCH_DOC_PRO_MIN_CRITERION_RATIO = 0.5; // not-policy: ARCH-DOC-PRO JUD per-criterion half-point floor
export const ARCH_DOC_PRO_REQUIRED_BLIND_DOMAINS = 2; // not-policy: ARCH-DOC-PRO JUD required blind domain count

export interface ArchDocProCriterionWeight {
  readonly key: ArchitectureSectionKey;
  readonly maxScore: number;
}

export const ARCH_DOC_PRO_CRITERIA: readonly ArchDocProCriterionWeight[] = [
  { key: 'context', maxScore: 15 },
  { key: 'dataModel', maxScore: 15 },
  { key: 'api', maxScore: 15 },
  { key: 'sequences', maxScore: 15 },
  { key: 'deployment', maxScore: 10 },
  { key: 'security', maxScore: 10 },
  { key: 'tradeOffs', maxScore: 10 },
  { key: 'operations', maxScore: 10 },
] as const;

export interface ArchDocProPdfInspection {
  /** SHA-256 hex digest of the rendered PDF bytes. */
  pdfSha256: string;
  /** Number of rendered pages in the PDF (must be >= 1). */
  pageCount: number;
  /** Plain text extracted from the rendered PDF for body-section verification. */
  extractedText: string;
  /** Optional explicit heading list checked against extractedText. */
  requiredHeadings?: readonly string[];
}

export interface ArchDocProVisualReview {
  reviewed: boolean;
  reviewer: string;
  pdfChecked: boolean;
  diagramsChecked: boolean;
  defects?: readonly string[];
}

export interface ArchDocProEditableDiagramReceipt {
  nodeCount: number;
  flowCount: number;
  excalidrawSha256: string;
  drawioSha256: string;
  svgSha256: string;
  htmlSha256: string;
}

export interface ArchDocProEvaluationInput {
  title?: string;
  markdown: string;
  sections: Record<string, string>;
  files?: string[];
  /** Optional MVP-B ARCH-DIAGRAM-PRO/COMPONENT structured design JSON reused for editable exports. */
  structuredDesign?: unknown;
  /** Rendered PDF body & digest inspection (required for PASS; fail-closed if omitted). */
  pdfInspection?: ArchDocProPdfInspection | null;
  /** Human / visual inspection receipt for rendered PDF and diagrams (required for PASS; fail-closed if omitted). */
  visualReview?: ArchDocProVisualReview | null;
  /** Optional abort signal propagated to Mermaid AST parsing. */
  signal?: AbortSignal;
}

export interface ArchDocProCriterionScore {
  key: ArchitectureSectionKey;
  score: number;
  maxScore: number;
  ratio: number;
  passedHalf: boolean;
  matchedSignals: string[];
  missingRequired: string[];
}

export interface ArchDocProRenderedCheck {
  ok: boolean;
  issues: string[];
  htmlRender?: Pick<ArchitectureRender, 'htmlPath' | 'htmlSha256' | 'mermaidFences' | 'pdf'>;
  mermaidBlockCount: number;
  mermaidParseIssues: MermaidParseIssue[];
  pdfMissingSections: string[];
  editableDiagram?: ArchDocProEditableDiagramReceipt;
  visualReviewPassed: boolean;
}

export interface ArchDocProEvaluationResult {
  ok: boolean;
  totalScore: number;
  maxScore: number;
  criteria: Record<ArchitectureSectionKey, ArchDocProCriterionScore>;
  belowHalfCriteria: ArchitectureSectionKey[];
  missingRequired: string[];
  structuralIssues: ArchitectureCheckIssue[];
  renderedCheck: ArchDocProRenderedCheck;
  failureReasons: string[];
}

export interface ArchDocProSuiteEntry extends ArchDocProEvaluationInput {
  domainId: string;
}

export interface ArchDocProSuiteResult {
  ok: boolean;
  primary: { domainId: string; result: ArchDocProEvaluationResult };
  blind: Array<{ domainId: string; result: ArchDocProEvaluationResult }>;
  failureReasons: string[];
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

const headingLabels: Record<ArchitectureSectionKey, readonly string[]> = {
  context: ['context', 'systemcontext', 'systemcontextandcontainers', 'contextcontainers', '시스템맥락', '시스템맥락과컨테이너'],
  dataModel: ['datamodel', 'datamodelerd', 'erd', '데이터모델', '데이터모델erd'],
  api: ['api', 'apicontract', 'api계약'],
  sequences: ['sequences', 'coresequences', '시퀀스', '핵심흐름', '핵심시퀀스'],
  deployment: ['deployment', 'deploymenttopology', '배포토폴로지', '배포구성'],
  security: ['security', '보안'],
  tradeOffs: ['tradeoffs', 'scalabilitytradeoffs', '규모와대안', '확장성과대안', '용량과대안'],
  operations: ['operations', '운영'],
};

function normalizeHeading(value: string): string {
  return value.normalize('NFKC').replace(/^\s*\d+(?:\.\d+)*[.)]?\s*/u, '')
    .replace(/<[^>]+>/gu, '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
}

function sectionKeyForHeading(value: string): ArchitectureSectionKey | undefined {
  const bilingual = /^\s*(context|dataModel|api|sequences|deployment|security|tradeOffs|operations)\s+—\s+\S/iu.exec(value);
  if (bilingual) return ARCHITECTURE_SECTION_KEYS.find((key) => key.toLowerCase() === bilingual[1]!.toLowerCase());
  const normalized = normalizeHeading(value);
  return ARCHITECTURE_SECTION_KEYS.find((key) => headingLabels[key].includes(normalized));
}

function textOf(node: Root | RootContent): string {
  if ('value' in node && typeof node.value === 'string') return node.value;
  if ('alt' in node && typeof node.alt === 'string') return node.alt;
  if ('children' in node && Array.isArray(node.children)) {
    return (node.children as RootContent[]).map(textOf).join('\n');
  }
  return '';
}

function extractSectionTextMap(markdown: string, sections: Record<string, string>): Record<ArchitectureSectionKey, string> {
  const buckets = new Map<ArchitectureSectionKey, string[]>();
  const root = unified().use(remarkParse).parse(markdown) as Root;
  const active: Array<{ key: ArchitectureSectionKey; depth: number }> = [];
  for (const node of root.children) {
    if (node.type === 'heading') {
      while (active.length && active[active.length - 1]!.depth >= node.depth) active.pop();
      const key = sectionKeyForHeading(textOf(node));
      if (key) {
        active.push({ key, depth: node.depth });
        if (!buckets.has(key)) buckets.set(key, []);
        continue;
      }
    }
    const current = active[active.length - 1];
    if (current) buckets.get(current.key)?.push(textOf(node));
  }
  const combined = {} as Record<ArchitectureSectionKey, string>;
  for (const key of ARCHITECTURE_SECTION_KEYS) {
    const mdText = (buckets.get(key) ?? []).join('\n');
    const secText = typeof sections[key] === 'string' ? sections[key]! : '';
    combined[key] = `${mdText}\n${secText}`.trim();
  }
  return combined;
}

interface SignalRule {
  id: string;
  points: number;
  required: boolean;
  test: (text: string) => boolean;
}

const SECTION_SIGNAL_RULES: Record<ArchitectureSectionKey, readonly SignalRule[]> = {
  context: [
    { id: 'context:fe', points: 3, required: true, test: (t) => /\b(?:fe|frontend|front-end|web\s*ui|browser|client|spa|pwa)\b|프론트엔드|브라우저|웹\s*화면/iu.test(t) },
    { id: 'context:be', points: 3, required: true, test: (t) => /\b(?:be|backend|back-end|api\s*server|application\s*server|http\s*server|service)\b|백엔드|API\s*서버/iu.test(t) },
    { id: 'context:db', points: 3, required: true, test: (t) => /\b(?:db|database|sqlite|postgres(?:ql)?|mysql|rdbms|storage|ledger)\b|데이터베이스|영속\s*저장/iu.test(t) },
    { id: 'context:relay', points: 3, required: true, test: (t) => /\b(?:relay|reverse\s*proxy|ingress|gateway|tailnet|edge\s*proxy)\b|릴레이|게이트웨이|리버스\s*프록시/iu.test(t) },
    { id: 'context:diagram', points: 3, required: true, test: (t) => /\b(?:flowchart|graph|C4Context|C4Container)\b/iu.test(t) },
  ],
  dataModel: [
    { id: 'dataModel:erd', points: 5, required: true, test: (t) => /\berDiagram\b/u.test(t) },
    { id: 'dataModel:keys-relations', points: 5, required: true, test: (t) => /\b(?:PK|FK|primary\s+key|foreign\s+key)\b|\|\|--|\}o--|--o\{/iu.test(t) },
    { id: 'dataModel:constraints', points: 5, required: false, test: (t) => /\b(?:UNIQUE|NOT\s+NULL|index|constraint|transaction|schema|foreign_keys|WAL)\b|유니크|제약|인덱스|트랜잭션/iu.test(t) },
  ],
  api: [
    { id: 'api:endpoints', points: 5, required: true, test: (t) => /\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/[A-Za-z0-9_/:.-]+/u.test(t) },
    { id: 'api:request', points: 5, required: true, test: (t) => /\b(?:request|payload|body|params?|query|header|idempotency[-_ ]?key)\b|요청/iu.test(t) },
    { id: 'api:response-status', points: 5, required: true, test: (t) => /\b(?:response|status|200|201|204|400|401|403|404|409|422|500)\b|응답|상태\s*코드/iu.test(t) },
  ],
  sequences: [
    { id: 'sequences:diagram', points: 5, required: true, test: (t) => /\bsequenceDiagram\b/u.test(t) },
    { id: 'sequences:happy-path', points: 5, required: true, test: (t) => /->>|-->>/.test(t) },
    { id: 'sequences:conflict-path', points: 5, required: true, test: (t) => /\b(?:conflict|409|contention|race|lock|optimistic|pessimistic|rollback|idempotency|duplicate|already\s+(?:booked|reserved|taken|checked\s+out)|alt\b)\b|충돌|동시성|경합|롤백|중복/iu.test(t) },
  ],
  deployment: [
    { id: 'deployment:local', points: 10, required: true, test: (t) => /\b(?:local|localhost|127\.0\.0\.1|single[- ]host|bun\s+run|npm\s+run|port\s*\d+|joined\s+(?:server|computer))\b|로컬\s*배포|로컬\s*실행|연결된\s*(?:서버|컴퓨터)/iu.test(t) },
  ],
  security: [
    { id: 'security:auth', points: 4, required: true, test: (t) => /\b(?:auth(?:entication|orization)?|session|token|jwt|oauth|rbac|owner|permission|csrf)\b|인증|인가|권한|세션/iu.test(t) },
    { id: 'security:validation', points: 3, required: true, test: (t) => /\b(?:validat(?:e|ion)|sanitiz(?:e|ation)|prepared\s+statement|parameterized|schema|injection|xss)\b|검증|파라미터|인젝션/iu.test(t) },
    { id: 'security:boundaries', points: 3, required: false, test: (t) => /\b(?:tls|https|secret|env|rate[- ]limit|audit|encryption|pii|isolation)\b|비밀|암호화|감사|격리|속도\s*제한/iu.test(t) },
  ],
  tradeOffs: [
    { id: 'tradeOffs:scalability', points: 4, required: true, test: (t) => /\b(?:scal(?:e|ing|ability)|capacity|throughput|concurrency|latency|bottleneck|qps|rps|assumption)\b|확장성|용량|동시성|병목|가정/iu.test(t) },
    { id: 'tradeOffs:alternatives', points: 3, required: true, test: (t) => /\b(?:alternative|option|instead\s+of|compared\s+to|vs\.?|postgres|redis|queue)\b|대안|비교|후보/iu.test(t) },
    { id: 'tradeOffs:decision', points: 3, required: true, test: (t) => /\b(?:trade[- ]?off|decision|rationale|why|chosen|mitigation|limit)\b|트레이드오프|결정|근거|한계/iu.test(t) },
  ],
  operations: [
    { id: 'operations:logging', points: 4, required: true, test: (t) => /\b(?:log(?:s|ging)?|structured\s+log|json\s+log|trace|request[-_ ]?id|audit\s+log|stdout)\b|로그|구조화\s*로그/iu.test(t) },
    { id: 'operations:health', points: 4, required: true, test: (t) => /(?:\/healthz?|\/readyz?|\/livez?|\bhealth\s*(?:check|endpoint|probe)\b|\breadiness\b|\bliveness\b)|헬스\s*체크|상태\s*점검/iu.test(t) },
    { id: 'operations:recovery', points: 2, required: false, test: (t) => /\b(?:restart|rollback|backup|restore|undo|alert|metric|slo|recovery)\b|재시작|복구|백업|롤백|알림/iu.test(t) },
  ],
};

function scoreCriterion(key: ArchitectureSectionKey, maxScore: number, text: string): ArchDocProCriterionScore {
  const rules = SECTION_SIGNAL_RULES[key];
  let score = 0;
  const matchedSignals: string[] = [];
  const missingRequired: string[] = [];
  for (const rule of rules) {
    if (rule.test(text)) {
      score += rule.points;
      matchedSignals.push(rule.id);
    } else if (rule.required) {
      missingRequired.push(rule.id);
    }
  }
  const clamped = Math.min(maxScore, score);
  const ratio = maxScore > 0 ? clamped / maxScore : 0;
  return {
    key,
    score: clamped,
    maxScore,
    ratio,
    passedHalf: ratio >= ARCH_DOC_PRO_MIN_CRITERION_RATIO,
    matchedSignals,
    missingRequired,
  };
}

/** The in-build subset: no PDF, visual review, or blind-domain claims. */
export async function evaluateArchitectureBuildRubric(input: ArchDocProEvaluationInput): Promise<string[]> {
  const structural = checkArchitectureDocument(input);
  // Score what the document says, not a separate model-supplied section summary.
  const text = extractSectionTextMap(input.markdown, {});
  const scores = ARCH_DOC_PRO_CRITERIA.map(def => scoreCriterion(def.key, def.maxScore, text[def.key]));
  const total = scores.reduce((sum, score) => sum + score.score, 0);
  const reasons = structural.issues.map(issue => `structural:${issue.code}${issue.section ? ':' + issue.section : ''}`);
  if (total < ARCH_DOC_PRO_MIN_SCORE) reasons.push(`score: expected >= ${ARCH_DOC_PRO_MIN_SCORE}, observed ${total}`);
  for (const score of scores) {
    if (!score.passedHalf) reasons.push(`${score.key}: expected >= ${ARCH_DOC_PRO_MIN_CRITERION_RATIO * 100}%, observed ${score.score}/${score.maxScore}`);
    for (const missing of score.missingRequired) reasons.push(`${missing}: expected evidence, observed missing`);
  }
  const blocks = extractMermaidBlocks(input.markdown);
  if (!blocks.length) reasons.push('diagrams: expected Mermaid blocks, observed none');
  else {
    try {
      const issues = await parseMermaidBlocks(blocks, input.signal);
      for (const issue of issues) reasons.push(`diagram ${issue.index}: expected valid Mermaid, observed ${issue.code}`);
    } catch {
      reasons.push('diagrams: expected Mermaid parsing, observed parser failure');
    }
  }
  return reasons;
}

/**
 * Evaluate a single architecture document against the ARCH-DOC-PRO JUD rubric:
 *  - Structural 8-section + Mermaid + local-reference check (`checkArchitectureDocument`)
 *  - Practical-quality scoring across all 8 sections (total >= 85/100, every criterion >= 50%, 0 missing required)
 *  - Rendered HTML + Mermaid AST parse + PDF body verification + optional MVP-B editable diagram exports + visual review receipt (fail-closed)
 */
export async function evaluateArchitectureQualityRubric(
  input: ArchDocProEvaluationInput,
): Promise<ArchDocProEvaluationResult> {
  const markdown = typeof input.markdown === 'string' ? input.markdown : '';
  const sections = input.sections && typeof input.sections === 'object' ? input.sections : {};
  const structural = checkArchitectureDocument({ markdown, sections, files: input.files });
  const sectionText = extractSectionTextMap(markdown, sections);

  const criteria = {} as Record<ArchitectureSectionKey, ArchDocProCriterionScore>;
  const belowHalfCriteria: ArchitectureSectionKey[] = [];
  const missingRequired: string[] = [];
  let totalScore = 0;
  let maxScore = 0;

  for (const issue of structural.issues) {
    missingRequired.push(`structural:${issue.code}${issue.section ? `:${issue.section}` : ''}`);
  }

  for (const def of ARCH_DOC_PRO_CRITERIA) {
    const scored = scoreCriterion(def.key, def.maxScore, sectionText[def.key]);
    criteria[def.key] = scored;
    totalScore += scored.score;
    maxScore += scored.maxScore;
    if (!scored.passedHalf) belowHalfCriteria.push(def.key);
    missingRequired.push(...scored.missingRequired);
  }

  const renderIssues: string[] = [];
  let htmlRender: Pick<ArchitectureRender, 'htmlPath' | 'htmlSha256' | 'mermaidFences' | 'pdf'> | undefined;
  if (markdown.trim()) {
    try {
      const rendered = renderArchitectureDocument({ markdown, title: input.title });
      htmlRender = {
        htmlPath: rendered.htmlPath,
        htmlSha256: rendered.htmlSha256,
        mermaidFences: rendered.mermaidFences,
        pdf: rendered.pdf,
      };
      if (rendered.mermaidFences < 3) renderIssues.push('MERMAID_FENCES_BELOW_REQUIRED_THREE');
    } catch {
      renderIssues.push('HTML_RENDER_FAILED');
    }
  } else {
    renderIssues.push('ARCHITECTURE_MARKDOWN_EMPTY');
  }

  const mermaidBlocks = markdown.trim() ? extractMermaidBlocks(markdown) : [];
  let mermaidParseIssues: MermaidParseIssue[] = [];
  if (mermaidBlocks.length > 0) {
    try {
      mermaidParseIssues = await parseMermaidBlocks(mermaidBlocks, input.signal);
      if (mermaidParseIssues.length > 0) renderIssues.push('MERMAID_PARSE_FAILED');
    } catch {
      renderIssues.push('MERMAID_PARSE_RUNTIME_ERROR');
    }
  } else {
    renderIssues.push('MERMAID_BLOCKS_MISSING');
  }

  let editableDiagram: ArchDocProEditableDiagramReceipt | undefined;
  if (input.structuredDesign !== undefined) {
    try {
      const design = generateStructuredDesign(input.structuredDesign);
      const exports = exportEditableDiagram(design.diagram);
      editableDiagram = {
        nodeCount: design.nodeCount,
        flowCount: design.flowCount,
        excalidrawSha256: sha256(design.diagram),
        drawioSha256: sha256(exports.drawio),
        svgSha256: sha256(exports.svg),
        htmlSha256: sha256(design.html),
      };
    } catch {
      renderIssues.push('STRUCTURED_DIAGRAM_EXPORT_FAILED');
    }
  }

  let pdfMissingSections: string[] = [];
  const pdf = input.pdfInspection;
  if (!pdf || typeof pdf.extractedText !== 'string' || !pdf.extractedText.trim()) {
    renderIssues.push('PDF_INSPECTION_MISSING');
  } else {
    if (!/^[a-f0-9]{64}$/iu.test(pdf.pdfSha256)) renderIssues.push('PDF_SHA256_INVALID');
    if (!Number.isInteger(pdf.pageCount) || pdf.pageCount < 1) renderIssues.push('PDF_PAGE_COUNT_INVALID');
    const headings = pdf.requiredHeadings && pdf.requiredHeadings.length > 0
      ? pdf.requiredHeadings
      : ARCHITECTURE_SECTION_KEYS;
    pdfMissingSections = missingPdfBodySections(pdf.extractedText, headings);
    if (pdfMissingSections.length > 0) renderIssues.push(`PDF_BODY_SECTIONS_MISSING:${pdfMissingSections.join(',')}`);
  }

  const review = input.visualReview;
  let visualReviewPassed = false;
  if (!review || !review.reviewed) {
    renderIssues.push('VISUAL_REVIEW_MISSING');
  } else {
    if (!review.reviewer.trim()) renderIssues.push('VISUAL_REVIEWER_EMPTY');
    if (!review.pdfChecked) renderIssues.push('VISUAL_REVIEW_PDF_UNCHECKED');
    if (!review.diagramsChecked) renderIssues.push('VISUAL_REVIEW_DIAGRAMS_UNCHECKED');
    if (review.defects && review.defects.length > 0) renderIssues.push(`VISUAL_REVIEW_DEFECTS:${review.defects.length}`);
    visualReviewPassed = Boolean(
      review.reviewed
      && review.reviewer.trim()
      && review.pdfChecked
      && review.diagramsChecked
      && (!review.defects || review.defects.length === 0),
    );
  }

  const renderedCheck: ArchDocProRenderedCheck = {
    ok: renderIssues.length === 0,
    issues: renderIssues,
    htmlRender,
    mermaidBlockCount: mermaidBlocks.length,
    mermaidParseIssues,
    pdfMissingSections,
    editableDiagram,
    visualReviewPassed,
  };

  const failureReasons: string[] = [];
  if (totalScore < ARCH_DOC_PRO_MIN_SCORE) failureReasons.push(`SCORE_BELOW_MIN:${totalScore}<${ARCH_DOC_PRO_MIN_SCORE}`);
  if (belowHalfCriteria.length > 0) failureReasons.push(`CRITERIA_BELOW_HALF:${belowHalfCriteria.join(',')}`);
  if (missingRequired.length > 0) failureReasons.push(`MISSING_REQUIRED:${missingRequired.length}`);
  if (!renderedCheck.ok) failureReasons.push(`RENDERED_CHECK_FAILED:${renderedCheck.issues.join(',')}`);

  return {
    ok: failureReasons.length === 0,
    totalScore,
    maxScore,
    criteria,
    belowHalfCriteria,
    missingRequired,
    structuralIssues: structural.issues,
    renderedCheck,
    failureReasons,
  };
}

/**
 * Evaluate the full ARCH-DOC-PRO JUD rubric suite:
 *  - Primary (human-requested) domain + at least 2 distinct blind domains
 *  - Every domain must independently pass >=85/100, >=50% per criterion, 0 missing required, and rendered PDF/diagram visual review.
 */
export async function evaluateArchDocProSuite(input: {
  primary: ArchDocProSuiteEntry;
  blind: readonly ArchDocProSuiteEntry[];
}): Promise<ArchDocProSuiteResult> {
  const failureReasons: string[] = [];
  const seenDomains = new Set<string>();
  const primaryId = input.primary.domainId.trim();
  if (!primaryId) failureReasons.push('PRIMARY_DOMAIN_ID_EMPTY');
  else seenDomains.add(primaryId);

  if (input.blind.length < ARCH_DOC_PRO_REQUIRED_BLIND_DOMAINS) {
    failureReasons.push(`INSUFFICIENT_BLIND_DOMAINS:${input.blind.length}<${ARCH_DOC_PRO_REQUIRED_BLIND_DOMAINS}`);
  }

  const primaryResult = await evaluateArchitectureQualityRubric(input.primary);
  if (!primaryResult.ok) failureReasons.push(`PRIMARY_FAILED:${primaryId || 'unknown'}:${primaryResult.failureReasons.join('|')}`);

  const blindResults: Array<{ domainId: string; result: ArchDocProEvaluationResult }> = [];
  for (const entry of input.blind) {
    const id = entry.domainId.trim();
    if (!id) {
      failureReasons.push('BLIND_DOMAIN_ID_EMPTY');
    } else if (seenDomains.has(id)) {
      failureReasons.push(`DUPLICATE_DOMAIN_ID:${id}`);
    } else {
      seenDomains.add(id);
    }
    const result = await evaluateArchitectureQualityRubric(entry);
    blindResults.push({ domainId: id, result });
    if (!result.ok) failureReasons.push(`BLIND_FAILED:${id || 'unknown'}:${result.failureReasons.join('|')}`);
  }

  return {
    ok: failureReasons.length === 0,
    primary: { domainId: primaryId, result: primaryResult },
    blind: blindResults,
    failureReasons,
  };
}
