/**
 * DEMO-1121-WEBCHAT-CITATION (JUD must ⓐ · #38941 r2) — ```elanous-citation``` 생산자 시험.
 *
 * JUD must ⓐ(20261120-1608-JUD-CONFIRM-38941): kind:citation 블록을 «만드는 곳»이 0이었다 —
 * 이 시험은 생산 배선(pushCitationBlocks · chat-runtime)이 도구 출력에서 실제로 블록을
 * 만드는 것을 증명한다. 계약:
 *  - 도구 출력 텍스트 속 ```elanous-citation``` JSON 펜스 → kind:'citation' 블록
 *  - 페일-클로즈: 깨진 JSON · quote/sourceLabel 누락 펜스는 마크다운 그대로 남고 블록 0
 *  - 중복 인용(같은 quote·sourceLabel·url) 재Push 없음
 * 렌더(url 스킴 가드)는 ChatCitation.sim.test.tsx (d)가 담당한다. react 없는 순수 TS 시험 —
 * JUD 워크트리 react 해석 문제(20261120-1608 원장 «tests» 비고)와 무관하게 측정 가능하다.
 */
import { describe, expect, test } from 'bun:test';
import { citationBlocksFromToolOutput, extractCitationBlocks } from './elanous-citation';
import { pushCitationBlocks } from './chat-runtime';
import type { ChatBlock } from './chat-runtime';

const VALID_CITATION = {
  quote: '삼성전자 | PER 12.3배 | 반도체 사이클 상방',
  sourceLabel: '첨부 붙여넣기: 주식 전문가 강의 노트',
  url: 'https://example.com/outlook',
  locator: 'paragraph 3',
};
const VALID_FENCE = '```elanous-citation\n' + JSON.stringify(VALID_CITATION) + '\n```';

describe('extractCitationBlocks', () => {
  test('유효 펜스 → citations 추출·펜스는 텍스트에서 제거', () => {
    const text = '앞부분 설명\n' + VALID_FENCE + '\n뒷부분 설명';
    const { text: kept, citations } = extractCitationBlocks(text);
    expect(citations.length).toBe(1);
    expect(citations[0]!.quote).toBe(VALID_CITATION.quote);
    expect(citations[0]!.sourceLabel).toBe(VALID_CITATION.sourceLabel);
    expect(citations[0]!.url).toBe(VALID_CITATION.url);
    expect(citations[0]!.locator).toBe(VALID_CITATION.locator);
    expect(kept).toContain('앞부분 설명');
    expect(kept).toContain('뒷부분 설명');
    expect(kept).not.toContain('```elanous-citation');
  });

  test('깨진 JSON 펜스 → 블록 0 · 원문 그대로(페일-클로즈)', () => {
    const text = '설명\n```elanous-citation\n{ quote: "잘못된 JSON" }\n```\n';
    const { text: kept, citations } = extractCitationBlocks(text);
    expect(citations.length).toBe(0);
    expect(kept).toContain('```elanous-citation');
  });

  test('quote/sourceLabel 누락·빈값·숫자 url → 거부(형 계약 위반)', () => {
    const bad = [
      '```elanous-citation\n' + JSON.stringify({ quote: '구절', url: 'https://example.com' }) + '\n```',
      '```elanous-citation\n' + JSON.stringify({ sourceLabel: '출처' }) + '\n```',
      '```elanous-citation\n' + JSON.stringify({ quote: '', sourceLabel: '출처' }) + '\n```',
      '```elanous-citation\n' + JSON.stringify({ quote: '구절', sourceLabel: '출처', url: 123 }) + '\n```',
    ];
    for (const fence of bad) {
      expect(extractCitationBlocks(fence).citations.length).toBe(0);
    }
  });
});

describe('citationBlocksFromToolOutput', () => {
  test('MCP content 모양({ content: [{ type: "text", text }] })에서 추출', () => {
    const rawOutput = {
      content: [{ type: 'text', text: '툴 응답 서두\n' + VALID_FENCE + '\n툴 응답 맺음' }],
    };
    const citations = citationBlocksFromToolOutput(rawOutput);
    expect(citations.length).toBe(1);
    expect(citations[0]!.quote).toBe(VALID_CITATION.quote);
  });

  test('{ output } · { result } · 문자열 직접 모양 모두 추출', () => {
    expect(citationBlocksFromToolOutput({ output: VALID_FENCE }).length).toBe(1);
    expect(citationBlocksFromToolOutput({ result: { text: VALID_FENCE } }).length).toBe(1);
    expect(citationBlocksFromToolOutput(VALID_FENCE).length).toBe(1);
  });

  test('카드 펜스(elanous-card)와 공존해도 인용만 추출', () => {
    const rawOutput = {
      output: '```elanous-card\n' + JSON.stringify({
        kind: 'release-checklist', items: [],
      }) + '\n```\n' + VALID_FENCE,
    };
    const citations = citationBlocksFromToolOutput(rawOutput);
    expect(citations.length).toBe(1);
    expect(citations[0]!.sourceLabel).toBe(VALID_CITATION.sourceLabel);
  });
});

describe('pushCitationBlocks (JUD must ⓐ 생산 배선)', () => {
  test('도구 출력 → kind:"citation" 블록 실제 생성', () => {
    const blocks: ChatBlock[] = [];
    const pushed = pushCitationBlocks(blocks, { output: VALID_FENCE });
    expect(pushed).toBe(1);
    expect(blocks.length).toBe(1);
    expect(blocks[0]!.kind).toBe('citation');
    const citation = blocks[0] as Extract<ChatBlock, { kind: 'citation' }>;
    expect(citation.quote).toBe(VALID_CITATION.quote);
    expect(citation.sourceLabel).toBe(VALID_CITATION.sourceLabel);
    expect(citation.url).toBe(VALID_CITATION.url);
    expect(citation.locator).toBe(VALID_CITATION.locator);
  });

  test('같은 인용 재Push 없음(중복 0) · 인용 없는 출력 → 0', () => {
    const blocks: ChatBlock[] = [];
    pushCitationBlocks(blocks, { output: VALID_FENCE });
    expect(pushCitationBlocks(blocks, { output: VALID_FENCE })).toBe(0);
    expect(blocks.length).toBe(1);
    expect(pushCitationBlocks(blocks, { output: '카드도 인용도 없는 평문' })).toBe(0);
  });

  test('javascript: url 도 블록은 만든다 — 링크 가드는 렌더(ChatMessage) 책임', () => {
    const fence = '```elanous-citation\n'
      + JSON.stringify({ quote: '구절', sourceLabel: '출처', url: 'javascript:alert(1)' })
      + '\n```';
    const blocks: ChatBlock[] = [];
    expect(pushCitationBlocks(blocks, fence)).toBe(1);
    const citation = blocks[0] as Extract<ChatBlock, { kind: 'citation' }>;
    expect(citation.url).toBe('javascript:alert(1)');
  });
});
