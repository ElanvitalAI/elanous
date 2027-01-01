import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = dirname(fileURLToPath(import.meta.url));
const browserFile = join(root, '../../../../apps/desktop/src/browser-toolbar.html');
const panelFile = join(root, '../../../../apps/desktop/src/right-panel-strip.html');

const browserKorean = [
  '검색 또는 주소 입력', '주소', '직접 하기', '멈추기', '완료', '새로고침',
  '이 로그인을 엘라누스 금고에 저장할까요?', '저장', '나중에', '이 사이트는 묻지 않기', '확인',
  '내 로그인 사용', 'AI 에게 맡기기', '페이지에서 찾기', '허용', '차단',
  '북마크 검색', 'AI', '계산된 스타일', 'CSS로 복사', '토큰으로 복사',
  '새 탭 (Cmd/Ctrl+T)', '브라우저 닫기', '다음', '보여 줘',
];
const browserEnglish = [
  'Search or enter address', 'Address', 'Take over', 'Stop', 'Done', 'Reload',
  'Save this sign-in to the Elanous vault?', 'Save', 'Not now', 'Never for this site', 'OK',
  'Use my sign-in', 'Let the agent take over', 'Find in page', 'Allow', 'Block',
  'Search bookmarks', 'Agent', 'Computed styles', 'Copy as CSS', 'Copy as tokens',
  'New tab (Cmd/Ctrl+T)', 'Close browser', 'Next', 'Show me',
];
const panelKorean = [
  '옆 패널', '브라우저', '내 차례', '파일', '작업', '나누기', '전체로 보기',
  '브라우저 닫기', '파일 닫기', '작업 닫기', '옆 패널 모두 닫기',
];
const panelEnglish = [
  'Side panel', 'Browser', 'My turn', 'Files', 'Work', 'Split', 'Full page',
  'Close the browser', 'Close the files', 'Close Work', 'Close all side panels',
];

const load = (file: string, language: string) => {
  const source = readFileSync(file, 'utf8').replace(
    /<script src="([^"]+)"><\/script>/g,
    (_tag, src) => `<script>${readFileSync(join(dirname(file), src), 'utf8')}</script>`,
  );
  const dom = new JSDOM(source, { runScripts: 'outside-only', url: 'https://desktop.test/' });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: language });
  if (!dom.window.Element.prototype.scrollIntoView) dom.window.Element.prototype.scrollIntoView = () => undefined;
  const scripts = [...dom.window.document.querySelectorAll('script')].map((s) => s.textContent ?? '').join('\n');
  if (scripts) dom.window.eval(scripts);
  const lang = /^ko(?:-|$)/i.test(language) ? 'ko' : 'en';
  dom.window.__eln?.set?.({
    language: lang,
    url: 'https://example.com',
    canBack: true,
    canForward: true,
    space: 'human',
    tabs: [{ id: 1, title: 'Tab 1', active: true }],
    saveOffer: { host: 'example.com' },
  });
  dom.window.__elnPanel?.set?.({
    language: lang,
    browser: true,
    files: true,
    work: true,
    mode: 'tabs',
    active: 'work',
    splitEnabled: true,
    browserTurn: 'My turn',
    workMark: 'live',
  });
  return dom;
};

const collectDomWords = (dom: JSDOM): string[] => {
  const words = new Set<string>();
  const push = (raw: string | null | undefined) => {
    const text = (raw ?? '').replace(/\s+/g, ' ').trim();
    if (text) words.add(text);
  };
  for (const element of dom.window.document.querySelectorAll('body *:not(script):not(style)')) {
    for (const attr of ['title', 'aria-label', 'placeholder']) {
      push(element.getAttribute(attr));
    }
    if (!element.children.length) push(element.textContent);
  }
  return [...words];
};

const assertMode = (file: string, language: string, korean: string[], english: string[]) => {
  const dom = load(file, language);
  try {
    const words = collectDomWords(dom);
    if (/^ko(?:-|$)/i.test(language)) {
      for (const word of korean) assert.ok(words.includes(word), `Missing Korean word "${word}" in ${file}`);
      for (const word of english) assert.ok(!words.includes(word), `Unexpected English word "${word}" in Korean mode for ${file}`);
    } else {
      for (const word of english) assert.ok(words.includes(word), `Missing English word "${word}" in ${file}`);
    }
    assert.equal(dom.window.document.documentElement.lang, /^ko/i.test(language) ? 'ko' : 'en');
    return dom.window.document.title;
  } finally {
    dom.window.close();
  }
};

/** The pane sends the language with every state; the live words of the same state must stay. */
const assertLiveWords = (language: 'ko' | 'en', refused: string, fill: string) => {
  const dom = load(browserFile, language === 'ko' ? 'ko-KR' : 'en-US');
  try {
    const text = (id: string) => dom.window.document.getElementById(id)?.textContent;
    const state = {
      language,
      saveOffer: { host: 'example.com', failed: true },
      signInOffer: { host: 'example.com', accounts: ['mina'] },
    };
    for (let round = 0; round < 2; round++) {
      dom.window.__eln?.set?.(state);
      assert.equal(text('save-offer-question'), refused, 'a sign-in that was not saved must say so');
      assert.equal(text('signin-fill'), fill, 'the button must keep the name of the account');
    }
    // The other language arrives: the fixed words follow it.
    dom.window.__eln?.set?.({ ...state, language: language === 'ko' ? 'en' : 'ko' });
    assert.equal(text('takeover'), language === 'ko' ? 'Take over' : '직접 하기');
  } finally {
    dom.window.close();
  }
};

/** The strip speaks more than two languages: the words it already has stay. */
const assertJapanese = () => {
  const dom = load(browserFile, 'ja-JP');
  try {
    dom.window.__eln?.set?.({ language: 'ja', handStopped: true });
    dom.window.__eln?.set?.({ language: 'ja', handStopped: true });
    assert.equal(dom.window.document.getElementById('takeover')?.textContent, '自分で操作');
  } finally {
    dom.window.close();
  }
};

export const run = () => {
  const browserKoTitle = assertMode(browserFile, 'ko-KR', browserKorean, browserEnglish);
  const browserEnTitle = assertMode(browserFile, 'en-US', browserKorean, browserEnglish);
  const panelKoTitle = assertMode(panelFile, 'ko-KR', panelKorean, panelEnglish);
  const panelEnTitle = assertMode(panelFile, 'en-US', panelKorean, panelEnglish);
  assertLiveWords('ko', '이 로그인을 저장하지 못했습니다', 'mina 채우기');
  assertJapanese();
  assertLiveWords('en', 'Could not save this sign-in', 'Fill mina');
  assert.equal(browserKoTitle, '브라우저 도구 모음');
  assert.equal(browserEnTitle, 'Browser toolbar');
  assert.equal(panelKoTitle, '옆 패널');
  assert.equal(panelEnTitle, 'Panel strip');
  return { ok: true, browserKoTitle, panelKoTitle };
};

export const simWorldScenarios = [{ id: 'DESKTOP-BARS-KOREAN', run }];
