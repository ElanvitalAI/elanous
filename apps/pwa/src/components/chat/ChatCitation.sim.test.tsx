/**
 * DEMO-1121-WEBCHAT-CITATION (0.3.30 · 대표 11-19 용평 데모 핵심 · ChatMessage.tsx) — 수용 시험 (red-first)
 *
 * 칸 수용기준:
 *  ① 챗 답변 렌더에 근거 URL 의 구절(quote)·위치(예: 문단/줄) 인용 UI 표시
 *  ② 인용 UI 문구는 영문(UI 규칙) — 출처 라벨 'Source:' · 위치(locator) 표시
 *  ③ ChatMessage.tsx 미구현 상태에서 확정적 RED (요소·문구 미발견으로 실패)
 *
 * 본 시험이 정의하는 인용 블록 계약 (구현 전 — red-first):
 *   { kind: 'citation'; quote: string; sourceLabel: string; url?: string; locator?: string }
 *   - quote: 근거 원문 구절 · sourceLabel: 출처명(콘텐츠 데이터) · url: 웹 근거 URL
 *   - locator: 구절의 원문 위치(예: 'paragraph 3' — 문단/줄)
 * 렌더 계약:
 *   - 인용 컨테이너에 data-elanous-citation 속성
 *   - 영문 UI 문구: 출처 라벨 'Source:' (인용되는 구절·출처명은 콘텐츠 그대로 렌더)
 *   - locator 가 있으면 인용 UI 에 위치로 함께 표시
 *   - 웹 근거 url 이 있으면 <a href="..."> 로 출처 링크 표시
 *   - 폴드(좁은 폭·긴 구절) 기본 접힘: data-elanous-citation-toggle 버튼이 aria-expanded="false",
 *     클릭하면 aria-expanded="true" 로 바뀌고 원문 구절이 노출된다.
 * 녹음·STT 는 범위 밖. (관련 정의: TC #95932 · #95964)
 */
import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatMessage } from '@/lib/chat-runtime';
import { ChatMessageView } from './ChatMessage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 붙여넣기한 «주식 전문가 강의 노트» 원문 — 표·종목명·수치가 섞인 긴 글 */
const LECTURE_NOTES_PASTE = [
  '주식 전문가 강의 노트 — 2026-11-19',
  '종목 | 지표 | 판단',
  '삼성전자 | PER 12.3배 | 반도체 사이클 상방, HBM 수급 견조 → 밸류에이션 재평가 여력',
  'SK하이닉스 | PER 9.8배 | DDR5 가격 상승 폭 확대, 원가 레버리지',
  '요약: 삼성전자 PER 12.3배, 반도체 사이클 상방. 현금흐름 개선이 재평가 트리거.',
].join('\n');

/** 강의 노트에서 인용되는 원문 구절(표 행) */
const LECTURE_QUOTE_ROW = '삼성전자 | PER 12.3배 | 반도체 사이클 상방, HBM 수급 견조 → 밸류에이션 재평가 여력';

type CitationBlock = {
  kind: 'citation';
  quote: string;
  sourceLabel: string;
  url?: string;
  locator?: string;
};

function assistantMessage(blocks: Array<CitationBlock | { kind: 'text'; text: string }>): ChatMessage {
  return {
    id: 'citation-sim-1',
    role: 'assistant',
    text: '',
    blocks,
    timestamp: Date.parse('2026-11-19T00:00:00Z'),
  } as unknown as ChatMessage;
}

test('(a) 강의 노트 붙여넣기 입력 → 응답 메시지가 원문 구절을 인용으로 렌더한다', () => {
  const message = assistantMessage([
    { kind: 'text', text: '붙여넣어 주신 강의 노트에서 핵심 구절을 인용해 설명합니다.' },
    {
      kind: 'citation',
      quote: LECTURE_QUOTE_ROW,
      sourceLabel: '첨부 붙여넣기: 주식 전문가 강의 노트',
      locator: 'paragraph 3',
    },
  ]);
  const html = renderToStaticMarkup(<ChatMessageView minimal message={message} />);
  expect(html).toContain('data-elanous-citation');
  expect(html).toContain('Source:');
  expect(html).toContain('삼성전자 | PER 12.3배 | 반도체 사이클 상방');
  expect(html).toContain('paragraph 3');
  expect(html).toContain('첨부 붙여넣기: 주식 전문가 강의 노트');
});

test('(b) 웹 근거 URL 인용: 인용에 출처 링크가 함께 표시된다', () => {
  const message = assistantMessage([
    { kind: 'text', text: '근거 자료를 인용합니다.' },
    {
      kind: 'citation',
      quote: 'HBM4 수요 전망 상향 조정',
      sourceLabel: '거래소 시장정보',
      url: 'https://example.com/krx-hbm4-outlook',
      locator: 'paragraph 2',
    },
  ]);
  const html = renderToStaticMarkup(<ChatMessageView minimal message={message} />);
  expect(html).toContain('data-elanous-citation');
  expect(html).toContain('Source:');
  expect(html).toContain('HBM4 수요 전망 상향 조정');
  expect(html).toContain('paragraph 2');
  expect(html).toContain('href="https://example.com/krx-hbm4-outlook"');
});

test('(c) 폴드(좁은 폭)에서 인용은 접힘 → 토글로 펼쳐 원문 구절을 노출한다', async () => {
  const message = assistantMessage([
    { kind: 'text', text: '강의 노트 요약입니다.' },
    {
      kind: 'citation',
      quote: `${LECTURE_NOTES_PASTE}\n${LECTURE_QUOTE_ROW}`,
      sourceLabel: '첨부 붙여넣기: 주식 전문가 강의 노트',
      locator: 'paragraph 3',
    },
  ]);
  let view: ReactTestRenderer | undefined;
  try {
    await act(async () => { view = create(<ChatMessageView minimal message={message} />); });
    const foldedTree = JSON.stringify(view!.toJSON());
    expect(foldedTree).toContain('Source:');
    expect(foldedTree).not.toContain('HBM 수급 견조');
    const folded = view!.root.findAll((n) => n.props && n.props['data-elanous-citation-toggle'] === true);
    expect(folded.length).toBeGreaterThan(0);
    expect(folded[0]!.props['aria-expanded']).toBe(false);
    await act(async () => { folded[0]!.props.onClick(); });
    const expanded = view!.root.findAll((n) => n.props && n.props['data-elanous-citation-toggle'] === true);
    expect(expanded[0]!.props['aria-expanded']).toBe(true);
    expect(JSON.stringify(view!.toJSON())).toContain('HBM 수급 견조');
  } finally {
    if (view) await act(async () => { view!.unmount(); });
  }
});

test('(d) 안전하지 않은 url(javascript:)는 링크로 렌더하지 않는다 — 텍스트로만 (JUD must ⓒ)', () => {
  const message = assistantMessage([
    { kind: 'text', text: '근거를 인용합니다.' },
    {
      kind: 'citation',
      quote: 'HBM4 수요 전망 상향 조정',
      sourceLabel: '거래소 시장정보',
      url: 'javascript:alert(1)',
      locator: 'paragraph 2',
    },
  ]);
  const html = renderToStaticMarkup(<ChatMessageView minimal message={message} />);
  expect(html).toContain('data-elanous-citation');
  expect(html).toContain('Source:');
  expect(html).toContain('javascript:alert(1)');   // 텍스트로는 보인다
  expect(html).not.toContain('href=');             // 앵커는 만들지 않는다
});
