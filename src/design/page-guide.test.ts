import { expect, test } from 'bun:test';
import { CHAT_SHOWS_PROMPT } from '../acp/chat-shows.js';
import { parseDaemonPromptBody } from '../boot/daemon-prompt-request.js';
import { composeDaemonSystemPrompt } from '../boot/daemon-runtime.js';
import { asksForPage, pageGuide, pageLook } from './page-guide.js';
import { PAGE_DESIGN, finishPage, pageLookChoices } from './page-kit/finish.js';
import { PAGE_ARTS, pageArt } from './page-kit/art.js';
import { PAGE_KIT_CSS } from './page-kit/css.js';
import { contrastRatio } from './web-contrast.js';

const ASKS = ['동네 미용실 홈페이지 만들어 줘', '동네 카페 홈페이지 만들어 줘', '동네 치과 홈페이지 만들어 줘', '개인 포트폴리오 홈페이지 만들어 줘', '독서 모임 신청 홈페이지 만들어 줘', 'Build a landing page for my note app', '우리 집 소개 사이트 만들어 줘'];

test('only a line that asks for a page gets the guide', () => {
  for (const ask of ASKS) expect(asksForPage(ask)).toBe(true);
  for (const ask of ['이 표를 정리해 줘', '네이버 사이트에 들어가서 예약 만들어 줘', 'open the website and make a booking on the website', '오늘 날씨 어때?', '어제 만든 홈페이지 주소 알려 줘']) {
    expect(pageGuide(ask)).toBeNull();
  }
});

test('a goal may just name the page', () => {
  expect(asksForPage('동네 카페 홈페이지', true)).toBe(true);
  expect(asksForPage('동네 카페 홈페이지')).toBe(false);
  expect(asksForPage('홈페이지 방문자 보고서', true)).toBe(false);
});

test('one theme, one first screen and a few sections are chosen, and only those are sent', () => {
  const guide = pageGuide(ASKS[1]!)!;
  const chosen = pageLook(ASKS[1]!);
  expect(guide).toBe(pageGuide(ASKS[1]!)!);
  expect(guide).toContain(`data-kit="${chosen.look}" data-seed="${chosen.seed}"`);
  expect(chosen.pictures.slice(0, PAGE_DESIGN.lead_pictures)).toContain('cups');
  for (const first of Object.keys(PAGE_DESIGN.first_screens)) expect([first, guide.includes(`class="hero hero-${first}"`)]).toEqual([first, first === chosen.first]);
  expect(guide).not.toContain('class="sec qa"');
  expect(guide).not.toMatch(/\{(?:pic|pics|top|letters|facts)\}/);
  expect(pageLook(ASKS[4]!).pictures.slice(0, PAGE_DESIGN.lead_pictures)).toContain('books');
  expect(pageLook(ASKS[1]!, 'cobalt').look).toBe('cobalt');
  expect(pageLook(ASKS[1]!, 'no-such').look).toBe(chosen.look);
  expect(pageGuide(ASKS[5]!)).toContain('<html lang="en"');
});

test('the guide stays short: under 4,300 letters for every kind of page', () => {
  for (const ask of ASKS) expect(pageGuide(ask)!.length).toBeLessThan(4300); // 출처: #56549 — the longest guide measured 12-25 is 3456 characters
});

test('every name in the policy exists: themes, first screens, sections, pictures and their classes', () => {
  for (const row of [...PAGE_DESIGN.subjects, PAGE_DESIGN.otherwise]) {
    for (const id of row.looks) expect(PAGE_DESIGN.looks).toHaveProperty(id);
    for (const id of row.first) expect(PAGE_DESIGN.first_screens).toHaveProperty(id);
    for (const id of row.sections) expect(PAGE_DESIGN.sections).toHaveProperty(id);
    for (const id of row.pictures) expect(PAGE_ARTS as readonly string[]).toContain(id);
  }
  for (const id of Object.keys(PAGE_DESIGN.picture_words)) expect(PAGE_ARTS as readonly string[]).toContain(id);
  const blocks = [PAGE_DESIGN.top, PAGE_DESIGN.foot, ...Object.values(PAGE_DESIGN.first_screens), ...Object.values(PAGE_DESIGN.sections)].join('');
  for (const [, names] of blocks.matchAll(/class="([^"]+)"/g)) for (const name of names!.split(' ')) if (name !== 'hero') expect([name, PAGE_KIT_CSS.includes(`.${name}`)]).toEqual([name, true]);
});

test('words can be read in every theme: 4.5 on the page, on a surface and on the accent', () => {
  const rgb = (hex: string) => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });
  for (const [id, look] of Object.entries(PAGE_DESIGN.looks)) {
    for (const [text, ground] of [['fg', 'bg'], ['fg', 'surface'], ['muted', 'bg'], ['muted', 'surface'], ['accent-on', 'accent'], ['accent', 'accent-on']] as const) {
      expect([id, text, ground, contrastRatio(rgb(look[text]!), rgb(look[ground]!)) >= 4.5]).toEqual([id, text, ground, true]);
    }
  }
});

test('two chats that ask the same get two pages; one chat keeps its own', () => {
  for (const ask of ASKS) {
    const pages = Array.from({ length: 12 }, (_, i) => pageLook(ask, undefined, `chat-${i}`));
    expect(pageLook(ask, undefined, 'chat-3')).toEqual(pages[3]!);
    expect(new Set(pages.map((p) => `${p.look} ${p.first} ${p.pictures[0]}`)).size).toBeGreaterThanOrEqual(6);
    expect(new Set(pages.map((p) => p.seed)).size).toBeGreaterThan(9);
  }
  expect(pageGuide(ASKS[0]!, { chat: 'a' })).toContain(PAGE_DESIGN.again);
});

test('the model draws only what we have no drawing of', () => {
  expect(pageGuide('마을 축제 홈페이지 만들어 줘')).toContain('data-art="own"');
  for (const [ask, shows] of [['동네 꽃집', ['flower']], ['도자기 공방', ['workshop']], ['수학 학원', ['classroom']], ['바닷가 펜션', ['bedroom', 'cabin']], ['동네 미용실', ['salon', 'front']]] as const) {
    const led = new Set(Array.from({ length: 24 }, (_, i) => pageLook(`${ask} 홈페이지 만들어 줘`, undefined, `chat-${i}`).pictures[0]));
    expect([...led].sort()).toEqual([...shows].sort());
    for (const kind of shows) expect(pageArt(kind, 1)).not.toBe(pageArt(kind, 2));
  }
  for (const ask of ASKS.slice(0, 5)) expect(pageGuide(ask)).not.toContain('data-art="own"');
  const own = PAGE.replace('data-art="cups">', 'data-art="own"><svg viewBox="0 0 9 9"><circle r="4" fill="var(--accent)"/></svg>');
  const done = finishPage(own, 'sage');
  expect(done).toContain('<svg viewBox="0 0 9 9"><circle r="4" fill="var(--accent)"/></svg></figure>');
  expect(finishPage(done, 'plum')).toBe(finishPage(own, 'plum'));
  // Nothing drawn there: one of ours stands in its place.
  expect(finishPage(PAGE.replace('data-art="cups"', 'data-art="own"'))).toContain(`data-art="own">${pageArt('tiles', 1)}`);
});

const PAGE = '<!doctype html><html lang="ko" data-kit="plum"><head><title>x</title></head><body><figure class="art" data-art="cups"></figure><div class="art" data-art="no-such" data-seed="4"></div><form data-form="booking"></form></body></html>';

test('a kit page becomes whole: sheet, colors and pictures are inside, and nothing is asked from the internet', () => {
  const done = finishPage(PAGE);
  expect(done).toContain('--accent:#8a1f4f');
  expect(done).toContain('.hero-cover');
  expect(done).toContain(`<figure class="art" data-art="cups">${pageArt('cups', 1)}</figure>`);
  expect(done).toContain(pageArt('tiles', 4)); // an unknown picture is still a picture
  expect(done).toContain('아직 저장되지 않습니다'); // a form nobody connected says so
  expect(done).not.toMatch(/https?:\/\//);
});

test('another theme changes the colors only; laying it twice changes nothing; another page is not touched', () => {
  const plum = finishPage(PAGE);
  const sage = finishPage(plum, 'sage');
  expect(sage).toBe(finishPage(PAGE, 'sage'));
  expect(sage).toContain('data-kit="sage"');
  expect(sage).not.toContain('#8a1f4f');
  expect(finishPage(plum)).toBe(plum);
  expect(finishPage(PAGE, 'no-such')).toBe(plum);
  expect(finishPage('<!doctype html><html><body>mine</body></html>', 'sage')).toBe('<!doctype html><html><body>mine</body></html>');
});

test('six themes are offered, the page\'s own first', () => {
  const choices = pageLookChoices(PAGE);
  expect(choices).toHaveLength(6);
  expect(choices[0]!.id).toBe('plum');
  expect(pageLookChoices('<html><body></body></html>')).toEqual([]);
});

test('a picture is the same for the same seed and another for another', () => {
  for (const id of PAGE_ARTS) {
    expect(pageArt(id, 3)).toBe(pageArt(id, 3));
    expect(pageArt(id, 3)).not.toBe(pageArt(id, 4));
    expect(pageArt(id, 3)).not.toMatch(/NaN|undefined/);
  }
});

const chat = { elanous: { chatWidgets: true } };
test('the chat hands the guide over on both roads, only for a page and only where the chat draws', () => {
  const ask = ASKS[1]!;
  expect(composeDaemonSystemPrompt(undefined, chat, undefined, ask)).toContain(pageGuide(ask)!);
  expect(composeDaemonSystemPrompt(undefined, chat, undefined, ask, 'chat-7')).toContain(pageGuide(ask, { chat: 'chat-7' })!);
  expect(composeDaemonSystemPrompt(undefined, chat, undefined, '안녕')).toBe(composeDaemonSystemPrompt(undefined, chat));
  expect(composeDaemonSystemPrompt(undefined, undefined, undefined, ask)).not.toContain('[How this page is made');
  const parsed = parseDaemonPromptBody({ userText: ask, chatWidgets: true, sessionId: 'chat-7' } as never, undefined);
  expect(parsed.ok && parsed.value.effectiveSystemPrompt).toContain(CHAT_SHOWS_PROMPT);
  expect(parsed.ok && parsed.value.effectiveSystemPrompt).toContain(pageGuide(ask, { chat: 'chat-7' })!);
});
