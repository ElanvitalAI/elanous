import { describe, expect, test } from 'bun:test';
import {
  buildGroundingDisclosureBanner,
  classifyTimelyGroundingNeed,
  detectSearchToolNames,
  evaluateTimelyGroundingCompliance,
  timelyGroundingAmbient,
} from './grounding-first-gate.js';

const REGRESSION_TRIALS = [
  {
    id: 'trial-1-jensen-scandal',
    userText: '최근 젠슨황 스캔들 이슈 정리해줘',
    expectedCategory: 'current_events' as const,
    groundedAnswer:
      '최근 보도 기준으로 주요 언론에서 확인된 쟁점을 정리했습니다.\n출처: https://www.reuters.com/technology/nvidia-coverage-example (2026-11-16)',
  },
  {
    id: 'trial-2-us-kr-stocks',
    userText: '11~12월 미국과 한국 주식 시장 전망 어때?',
    expectedCategory: 'market_outlook' as const,
    groundedAnswer:
      '연말 미국·한국 증시는 실적 가이던스와 금리 경로가 핵심 변수입니다.\n근거: https://www.bloomberg.com/markets/example (2026-11-16)',
  },
  {
    id: 'trial-3-kospi-fx',
    userText: '이번 주 코스피랑 원달러 환율 흐름 알려줘',
    expectedCategory: 'market_outlook' as const,
    groundedAnswer:
      '이번 주 코스피와 원달러 환율 요약입니다.\n출처: https://finance.example.com/kospi-fx (2026-11-16)',
  },
  {
    id: 'trial-4-fed-rate',
    userText: 'What is the latest Fed rate cut outlook for this month?',
    expectedCategory: 'market_outlook' as const,
    groundedAnswer:
      'Market pricing reflects cautious expectations ahead of the upcoming FOMC decision (https://www.wsj.com/economy/central-banking/example).',
  },
  {
    id: 'trial-5-timely-fact',
    userText: '오늘 서울 날씨랑 미세먼지 어때?',
    expectedCategory: 'timely_fact' as const,
    groundedAnswer:
      '오늘 서울은 맑고 미세먼지 보통 수준입니다.\n출처: https://weather.example.com/seoul (2026-11-16)',
  },
] as const;

describe('grounding-first-gate', () => {
  test('classifies timely current-events and market-outlook questions while ignoring timeless queries', () => {
    for (const trial of REGRESSION_TRIALS) {
      const classified = classifyTimelyGroundingNeed(trial.userText);
      expect(classified.requiresSearch).toBe(true);
      expect(classified.category).toBe(trial.expectedCategory);
    }

    const timeless = classifyTimelyGroundingNeed('TypeScript에서 Record와 Map의 차이 설명해줘');
    expect(timeless.requiresSearch).toBe(false);
    expect(timeless.category).toBe('timeless');
    expect(timelyGroundingAmbient('TypeScript에서 Record와 Map의 차이 설명해줘', ['WebSearch'])).toBe('');
  });

  test('detects external search tools and injects search-first directive or unavailable notice', () => {
    const tools = detectSearchToolNames(['Read', 'Grep', 'WebSearch', 'finance_news', 'WebSearch']);
    expect(tools).toEqual(['WebSearch', 'finance_news']);

    const withSearch = timelyGroundingAmbient('11~12월 미국/한국 주식 전망 알려줘', ['Read', 'WebSearch']);
    expect(withSearch).toContain('WebSearch');
    expect(withSearch).toContain('확인한 자료 없음');
    expect(withSearch).toContain('출처');

    const withoutSearch = timelyGroundingAmbient('최근 젠슨황 스캔들 알려줘', ['Read', 'Grep']);
    expect(withoutSearch).toContain('외부 검색 도구 없음');
    expect(withoutSearch).toContain('외부 검색 불가');
  });

  test('5/5 regression suite passes when search-first and citations are satisfied', () => {
    let passCount = 0;
    for (const trial of REGRESSION_TRIALS) {
      const verdict = evaluateTimelyGroundingCompliance({
        userText: trial.userText,
        availableTools: ['Read', 'OmniSearch', 'finance_news'],
        executedTools: ['OmniSearch'],
        answerText: trial.groundedAnswer,
      });
      expect(verdict.ok).toBe(true);
      expect(verdict.verdict).toBe('pass_grounded');
      if (verdict.ok) passCount += 1;
    }
    expect(passCount).toBe(5);
  });

  test('5/5 regression suite catches ungrounded "확인한 자료 없음" answers without external search', () => {
    let caughtCount = 0;
    for (const trial of REGRESSION_TRIALS) {
      const verdict = evaluateTimelyGroundingCompliance({
        userText: trial.userText,
        availableTools: ['Read', 'WebSearch'],
        executedTools: ['Read'],
        answerText: '확인한 자료 없음. 최근 관련 내용을 확인할 수 없습니다.',
      });
      expect(verdict.ok).toBe(false);
      expect(verdict.verdict).toBe('fail_ungrounded_without_search');
      expect(buildGroundingDisclosureBanner(verdict)).toContain('WebSearch');
      if (!verdict.ok) caughtCount += 1;
    }
    expect(caughtCount).toBe(5);
  });

  test('requires citation after search and explicit disclosure when search tools are unavailable', () => {
    const missingCitation = evaluateTimelyGroundingCompliance({
      userText: '11~12월 한국 주식 전망 알려줘',
      availableTools: ['WebSearch'],
      executedTools: ['WebSearch'],
      answerText: '반도체 업황이 개선될 가능성이 있습니다.',
    });
    expect(missingCitation.ok).toBe(false);
    expect(missingCitation.verdict).toBe('fail_missing_citation');
    expect(buildGroundingDisclosureBanner(missingCitation)).toContain('근거 인용');

    const silentUnavailable = evaluateTimelyGroundingCompliance({
      userText: '최근 젠슨황 스캔들 알려줘',
      availableTools: ['Read', 'Grep'],
      executedTools: [],
      answerText: '확인한 자료 없음.',
    });
    expect(silentUnavailable.ok).toBe(false);
    expect(silentUnavailable.verdict).toBe('fail_missing_unavailable_disclosure');
    expect(buildGroundingDisclosureBanner(silentUnavailable)).toContain('외부 검색 불가');

    const honestUnavailable = evaluateTimelyGroundingCompliance({
      userText: '최근 젠슨황 스캔들 알려줘',
      availableTools: ['Read', 'Grep'],
      executedTools: [],
      answerText: '현재 세션은 외부 검색 불가 상태(실시간 검색 도구 미연결)여서 최신 보도를 직접 확인할 수 없습니다.',
    });
    expect(honestUnavailable.ok).toBe(true);
    expect(honestUnavailable.verdict).toBe('pass_search_unavailable_disclosed');
    expect(buildGroundingDisclosureBanner(honestUnavailable)).toBe('');
  });
});
