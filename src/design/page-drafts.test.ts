import { expect, test } from 'bun:test';
import { draftsAsked, PAGE_DRAFTS, pageDraftHtml, pageDraftOf, pickedDraft, pickedDraftLine } from './page-drafts.js';
import { pageDraftsGuide, pageGuide, pageLook } from './page-guide.js';
import { PAGE_ARTS } from './page-kit/art.js';
import { PAGE_DESIGN } from './page-kit/finish.js';

const ASK = '미용실 홈페이지 시안 세 개 보여 줘';
interface Block { about: string; choices: { page: Record<string, unknown> }[] }
const blockOf = (guide: string): Block => JSON.parse(guide.split('\n').find((line) => line.startsWith('{'))!) as Block;

test('drafts are asked for in words that mean drafts; a number of other things is one page', () => {
  for (const [line, count] of [[ASK, 3], ['동네 카페 홈페이지 두 개 만들어 줘', 2], ['홈페이지 시안 만들어 줘', 3], ['시안 두 개로 랜딩 페이지 보여 줘', 2], ['show me four drafts of a salon website', 4],
    ['홈페이지에 메뉴 세 개 넣어 만들어 줘', 0], ['홈페이지 만들어 줘', 0], ['make a website with three pricing options', 0], ['홈페이지 3개월 안에 만들어 줘', 0], ['로고 시안 세 개', 0]] as const) expect([line, draftsAsked(line)]).toEqual([line, count]);
});

test('every kind of page gets drafts that differ and that the kit can draw', () => {
  for (const words of [...PAGE_DESIGN.subjects.map((row) => row.words[0]!), '동네']) {
    const { choices } = blockOf(pageDraftsGuide(`${words} 홈페이지 시안 네 개 만들어 줘`, 'chat-1')!);
    const drafts = choices.map((one) => pageDraftOf({ ...one.page, title: '머리글', text: '한 문장', button: '단추' }));
    expect([words, drafts.length, drafts.includes(null)]).toEqual([words, 4, false]);
    expect([words, new Set(drafts.map((one) => `${one!.theme} ${one!.first} ${one!.picture}`)).size]).toEqual([words, 4]);
    for (const draft of drafts) {
      const html = pageDraftHtml(draft!);
      expect(html).toContain('<h1>머리글</h1>');
      expect(html).toContain('<svg');
      expect(html).not.toMatch(/\{\w+\}|한두 문장/);
    }
  }
  expect(pageDraftsGuide('홈페이지 만들어 줘')).toBeNull();
});

test('the picked draft is the page that is made next: theme, first screen, picture and its number', () => {
  const { about, choices } = blockOf(pageDraftsGuide(ASK, 'chat-1')!);
  for (const korean of [true, false]) for (const one of choices) {
    const draft = pageDraftOf({ ...one.page, title: 'x' })!;
    const line = pickedDraftLine('A (1), B', draft, korean ? about : 'salon website', korean);
    expect(pickedDraft(line)).toEqual({ look: draft.theme, first: draft.first, picture: draft.picture });
    expect(draftsAsked(line)).toBe(0);
    const look = pageLook(line, undefined, 'chat-1');
    expect([look.look, look.first, look.pictures[0], look.seed, look.subject, look.own]).toEqual([draft.theme, draft.first, draft.picture, draft.seed, 'beauty', false]);
    expect(pageGuide(line, { chat: 'chat-1' })).toContain(`data-kit="${draft.theme}" data-seed="${draft.seed}"`);
  }
  expect(pickedDraft('고른 시안: «나무결» (모래, 나란히, 없는 그림)')).toBeNull();
});

test('words of the model stay words; a draft the kit does not know is not drawn', () => {
  const page = { theme: 'sand', first: 'nook', picture: 'cafe', title: '<script>x</script>', text: "$& $'", button: '"><b>' };
  const html = pageDraftHtml(pageDraftOf(page)!);
  expect(html).toContain('<h1>&lt;script&gt;x&lt;/script&gt;</h1>');
  expect(html).toContain("$&amp; $'");
  for (const bad of [{ theme: 'toString' }, { first: 'index' }, { picture: 'map' }, { title: '' }]) expect(pageDraftOf({ ...page, ...bad })).toBeNull();
});

test('every name in the policy exists and is said once in each language', () => {
  for (const id of Object.keys(PAGE_DRAFTS.first)) expect(PAGE_DESIGN.first_screens).toHaveProperty(id);
  for (const id of Object.keys(PAGE_DRAFTS.pictures)) expect(PAGE_ARTS as readonly string[]).toContain(id);
  for (const names of [PAGE_DRAFTS.first, PAGE_DRAFTS.pictures]) for (const at of [0, 1] as const) expect(new Set(Object.values(names).map((row) => row[at])).size).toBe(Object.keys(names).length);
});
