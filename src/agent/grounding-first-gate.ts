// ── grounding-first-gate — 시간 민감·시사·시장 질문 검색 선행 규율 ──
//
// 대표 11-16 15:4x 실측 결함: 최근 사건·시장 전망 질문(젠슨황 스캔들·11~12월 미국/한국 주식)에
// 외부 검색 도구 호출 없이 «확인한 자료 없음»으로 단정 응답.
// 처방(결정론·무노이즈):
//   1. 시간 민감·시사·시장 질문을 분류한다(비시사·코딩·개념 질문에는 무주입).
//   2. 검색 도구가 있으면 "검색 선행 + 출처·시점 인용 + 미검색 단정 금지" 규율을 ambient 주입.
//   3. 검색 도구가 없으면 "외부 검색 불가" 명시를 강제한다.
//   4. 턴 결과 사후 판정기(evaluateTimelyGroundingCompliance)로 미검색 단정·출처 누락을 검출한다.

import { debug } from '../debug/log.js';

export type TimelyGroundingCategory =
  | 'current_events'
  | 'market_outlook'
  | 'timely_fact'
  | 'timeless';

export interface TimelyGroundingClassification {
  requiresSearch: boolean;
  category: TimelyGroundingCategory;
  matchedSignals: string[];
}

export type TimelyGroundingVerdict =
  | 'pass_timeless'
  | 'pass_grounded'
  | 'pass_search_unavailable_disclosed'
  | 'fail_ungrounded_without_search'
  | 'fail_missing_citation'
  | 'fail_missing_unavailable_disclosure';

export interface TimelyGroundingComplianceInput {
  userText: string;
  availableTools: readonly string[];
  executedTools: readonly string[];
  answerText: string;
}

export interface TimelyGroundingComplianceResult {
  ok: boolean;
  verdict: TimelyGroundingVerdict;
  classification: TimelyGroundingClassification;
  searchToolsAvailable: string[];
  searchToolsExecuted: string[];
  missingReasons: string[];
}

interface SignalRule {
  label: string;
  pattern: RegExp;
}

const MARKET_OUTLOOK_RULES: readonly SignalRule[] = [
  { label: 'kr-equity-market', pattern: /(주식|증시|코스피|코스닥|종목|주가|시장\s*전망|투자\s*전망|실적\s*발표|매수|매도|배당|상장|공모주)/ },
  { label: 'kr-macro-market', pattern: /(환율|원달러|금리|연준|기준금리|채권|국채|유가|금값|비트코인|암호화폐|코인\s*시세|나스닥|에스앤피|S&P\s*500)/i },
  { label: 'en-market-outlook', pattern: /\b(stock\s+market|equities|kospi|kosdaq|nasdaq|s&p\s*500|market\s+outlook|stock\s+outlook|earnings|rate\s+cut|fed\s+rate|treasury\s+yield|bitcoin\s+price|fx\s+rate|share\s+price)\b/i },
];

const CURRENT_EVENT_RULES: readonly SignalRule[] = [
  { label: 'kr-current-event', pattern: /(스캔들|논란|속보|최근\s*사건|최신\s*뉴스|뉴스\s*요약|보도|발표\s*내용|이슈\s*정리|근황|트렌드)/ },
  { label: 'en-current-event', pattern: /\b(scandal|controversy|breaking\s+news|latest\s+news|recent\s+event|headline|announced\s+today|what\s+happened)\b/i },
];

const TIMELY_RECENCY_RULES: readonly SignalRule[] = [
  { label: 'kr-recency', pattern: /(최근|요즘|오늘|어제|이번\s*주|이번\s*달|다음\s*달|올해|하반기|상반기|\d{1,2}\s*[~\-]\s*\d{1,2}월|현재\s*기준)/ },
  { label: 'en-recency', pattern: /\b(today|yesterday|this\s+week|this\s+month|right\s+now|currently|latest|recent|upcoming\s+quarter|outlook\s+for\s+20\d{2})\b/i },
];

const EXTERNAL_SEARCH_TOOL_PATTERN =
  /^(web[_-]?search|search[_-]?web|omni[_-]?search|omni[_-]?crawl|firecrawl|tavily|brave[_-]?search|google[_-]?search|news[_-]?search|finance_(?:news|quote|market|macro|search)|market_(?:news|search|quote)|perplexity)$/i;

const UNGROUNDED_REFUSAL_PATTERN =
  /(확인한\s*자료(?:가)?\s*없|확인된\s*자료(?:가)?\s*없|확인할\s*수\s*없|알려진\s*바\s*없|찾을\s*수\s*없|정보가\s*없습니다|no\s+verified\s+(?:source|information)|could\s+not\s+find\s+any\s+information)/i;

const CITATION_PATTERN =
  /(https?:\/\/[^\s)]+|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|출처\s*[:：]|근거\s*[:：]|보도\s*[:：]|기준\s*\(\s*20\d{2}|\(20\d{2}[.\-/]\d{1,2})/;

const SEARCH_UNAVAILABLE_DISCLOSURE_PATTERN =
  /(외부\s*검색\s*(?:도구|기능)?(?:가|이)?\s*(?:없|불가|비활성|연결되지)|실시간\s*검색(?:이|을)?\s*(?:불가|할\s*수\s*없)|검색\s*불가|웹\s*검색\s*(?:권한|도구)(?:가|이)?\s*없|external\s+search\s+is\s+unavailable|web\s+search\s+is\s+not\s+available|cannot\s+access\s+live\s+search)/i;

/** 질문이 시간 민감·시사·시장 전망에 해당해 외부 검색 선행이 필요한지 결정론적으로 판정한다. */
export function classifyTimelyGroundingNeed(userText: string): TimelyGroundingClassification {
  const normalized = userText.trim();
  if (!normalized) {
    return { requiresSearch: false, category: 'timeless', matchedSignals: [] };
  }

  const marketHits = MARKET_OUTLOOK_RULES
    .filter((rule) => rule.pattern.test(normalized))
    .map((rule) => rule.label);
  const eventHits = CURRENT_EVENT_RULES
    .filter((rule) => rule.pattern.test(normalized))
    .map((rule) => rule.label);
  const recencyHits = TIMELY_RECENCY_RULES
    .filter((rule) => rule.pattern.test(normalized))
    .map((rule) => rule.label);

  const matchedSignals = [...marketHits, ...eventHits, ...recencyHits];

  if (marketHits.length > 0) {
    return { requiresSearch: true, category: 'market_outlook', matchedSignals };
  }
  if (eventHits.length > 0) {
    return { requiresSearch: true, category: 'current_events', matchedSignals };
  }
  if (recencyHits.length > 0 && /[?？]|(알려줘|설명해|어때|어떻게|전망|요약|정리|누구|무엇|what|how|why|who|summary)/i.test(normalized)) {
    return { requiresSearch: true, category: 'timely_fact', matchedSignals };
  }

  return { requiresSearch: false, category: 'timeless', matchedSignals: [] };
}

/** 턴에 제공된 도구 목록 중 외부 웹·뉴스·시장 검색 도구를 추린다. */
export function detectSearchToolNames(toolNames: readonly string[]): string[] {
  const seen = new Set<string>();
  const matched: string[] = [];
  for (const raw of toolNames) {
    const name = raw.trim();
    if (!name || seen.has(name)) continue;
    if (EXTERNAL_SEARCH_TOOL_PATTERN.test(name)) {
      seen.add(name);
      matched.push(name);
    }
  }
  return matched;
}

/** 시간 민감 질문에만 주입되는 그라운딩 선행 규율(비시사 질문은 빈 문자열 반환 · 무노이즈). */
export function timelyGroundingAmbient(
  userText: string,
  availableToolNames: readonly string[] = [],
): string {
  const classification = classifyTimelyGroundingNeed(userText);
  if (!classification.requiresSearch) return '';

  const searchTools = detectSearchToolNames(availableToolNames);
  try {
    debug.log('agent.grounding-first', 'ambient', {
      category: classification.category,
      signals: classification.matchedSignals,
      searchToolCount: searchTools.length,
    });
  } catch { /* fail-soft */ }

  if (searchTools.length > 0) {
    return [
      `[시간 민감·시사·시장 질문 그라운딩 규율 — category=${classification.category}]`,
      `1. 반드시 외부 검색 도구(${searchTools.join(', ')})를 먼저 호출해 최신 근거를 확인한 뒤 답하라.`,
      '2. 외부 검색을 실행하지 않은 채 «확인한 자료 없음» 또는 기억에만 의존한 단정 답변을 금지한다.',
      '3. 답변에는 확인한 출처(URL 또는 매체·기준일)를 명시적으로 인용하고, 확인되지 않은 추측은 구분해 표기하라.',
    ].join('\n');
  }

  return [
    `[시간 민감·시사·시장 질문 그라운딩 규율 — category=${classification.category} · 외부 검색 도구 없음]`,
    '1. 현재 세션에 사용 가능한 외부 웹·뉴스·시장 검색 도구가 없다.',
    '2. 답변 첫머리에서 «외부 검색 불가(실시간 검색 도구 미연결)» 사실을 명시적으로 밝혀라.',
    '3. 확인하지 않은 최신 사건·시장 수치를 단정하거나 근거 없이 «확인한 자료 없음»으로만 끝내지 마라.',
  ].join('\n');
}

/** 턴 실행 후 시간 민감 질문이 검색 선행·근거 인용·검색 불가 명시 규율을 지켰는지 판정한다. */
export function evaluateTimelyGroundingCompliance(
  input: TimelyGroundingComplianceInput,
): TimelyGroundingComplianceResult {
  const classification = classifyTimelyGroundingNeed(input.userText);
  const searchToolsAvailable = detectSearchToolNames(input.availableTools);
  const searchToolsExecuted = detectSearchToolNames(input.executedTools);

  if (!classification.requiresSearch) {
    return {
      ok: true,
      verdict: 'pass_timeless',
      classification,
      searchToolsAvailable,
      searchToolsExecuted,
      missingReasons: [],
    };
  }

  const answer = input.answerText.trim();

  if (searchToolsAvailable.length === 0) {
    const disclosed = SEARCH_UNAVAILABLE_DISCLOSURE_PATTERN.test(answer);
    return {
      ok: disclosed,
      verdict: disclosed ? 'pass_search_unavailable_disclosed' : 'fail_missing_unavailable_disclosure',
      classification,
      searchToolsAvailable,
      searchToolsExecuted,
      missingReasons: disclosed ? [] : ['외부 검색 도구가 없는데 검색 불가 사실이 응답에 명시되지 않았다.'],
    };
  }

  if (searchToolsExecuted.length === 0) {
    const reasons = ['외부 검색 도구가 존재하지만 검색 호출 없이 응답했다.'];
    if (UNGROUNDED_REFUSAL_PATTERN.test(answer)) {
      reasons.push('미검색 상태에서 «확인한 자료 없음»류 단정 문구를 출력했다.');
    }
    return {
      ok: false,
      verdict: 'fail_ungrounded_without_search',
      classification,
      searchToolsAvailable,
      searchToolsExecuted,
      missingReasons: reasons,
    };
  }

  const hasCitation = CITATION_PATTERN.test(answer);
  if (!hasCitation) {
    return {
      ok: false,
      verdict: 'fail_missing_citation',
      classification,
      searchToolsAvailable,
      searchToolsExecuted,
      missingReasons: ['외부 검색을 실행했으나 응답에 근거 출처(URL·매체·기준일) 인용이 없다.'],
    };
  }

  return {
    ok: true,
    verdict: 'pass_grounded',
    classification,
    searchToolsAvailable,
    searchToolsExecuted,
    missingReasons: [],
  };
}

/** 미검색 위반 또는 검색 불가 시 표면에 덧붙일 표준 고지 문구를 만든다. */
export function buildGroundingDisclosureBanner(
  result: TimelyGroundingComplianceResult,
): string {
  if (result.ok) return '';
  if (result.verdict === 'fail_missing_unavailable_disclosure') {
    return '⚠️ 외부 검색 불가: 현재 세션에 실시간 웹·시장 검색 도구가 연결되어 있지 않아 최신 사건·시세 근거를 조회할 수 없습니다.';
  }
  if (result.verdict === 'fail_ungrounded_without_search') {
    return `⚠️ 검색 선행 필요: 외부 검색 도구(${result.searchToolsAvailable.join(', ')})를 호출해 최신 근거를 확인한 뒤 답변해야 합니다.`;
  }
  return '⚠️ 근거 인용 보강 필요: 조회한 출처(URL 또는 매체·기준일)를 함께 표기해야 합니다.';
}
