import { describe, expect, test } from 'bun:test';
import { screenWords } from './screen-words';
import { botAbout, botNames, calledBot, calledSo, firstCalled, namesFor } from './bot-called';

const bots = [{ displayName: '글벗 · writer' }, { displayName: '글벗 둘 · assistant' }, { displayName: 'Dana' }];
const who = (text: string) => { const hit = calledBot(text, bots); return hit && [hit.bot.displayName, hit.said]; };

describe('a bot called by name in one go', () => {
  test('the whole first name, and the rest is what it is asked', () => {
    expect(who('@글벗 이거 표로 정리해 줘')).toEqual(['글벗 · writer', '이거 표로 정리해 줘']);
    expect(who('  @dana, look\nat this')).toEqual(['Dana', 'look\nat this']);
    expect(who('@글벗')).toEqual(['글벗 · writer', '']);
    expect(who('@글벗 이거'.normalize('NFD'))).toEqual(['글벗 · writer', '이거']);
  });
  test('two bots that begin alike: the longest name that fits', () => {
    expect(who('@글벗 둘 표로')).toEqual(['글벗 둘 · assistant', '표로']);
    expect(who('@글벗 둘러봐')).toEqual(['글벗 · writer', '둘러봐']);
  });
  test('a part of a name, a longer word and a name further on call nobody', () => {
    for (const text of ['@글 이거', '@글벗님 이거', '글벗 이거', '나는 @글벗 이거', '@', '@@글벗 이거']) expect(who(text)).toBeNull();
    expect(firstCalled('@살림이 이거')).toBe('살림이');
    expect(firstCalled('이거 @살림이')).toBeNull();
  });
  test('the Korean ending follows the last syllable', () => {
    expect(['글벗', '살림이', 'Dana'].map(calledSo)).toEqual(['이라는', '라는', '이라는']);
  });
});

describe('the names beside stored answers', () => {
  const client = (answer: () => unknown) => { let asked = 0; return { asked: () => asked, fetchJson: async () => { asked++; return answer() as never; } }; };
  test('are asked for only when a bot answered, and a failed read is told apart from no bot', async () => {
    const c = client(() => ({ personas: [{ personaId: 'w', displayName: '글벗', avatarUrl: '/a.png', systemPrompt: 'x' }] }));
    expect(await namesFor(c, [{}, { botTurnOwner: '' }])).toBeNull();
    expect(c.asked()).toBe(0);
    expect((await namesFor(c, [{ botTurnOwner: 'w' }]))?.get('w')).toEqual({ personaId: 'w', displayName: '글벗', avatarUrl: '/a.png' });
    expect(await botNames(client(() => { throw new Error('down'); }))).toBeNull();
  });
});

test('what a bot does is told in the language of the screen, once', () => {
  const words = (text: string): string => screenWords(text, true), twice = 'Helps organize schedules and mail. · 일정과 메일을 정리합니다.';
  expect(botAbout(twice, true, words)).toBe('일정과 메일을 정리합니다.');
  expect(botAbout(twice, false, (text) => text)).toBe('Helps organize schedules and mail.');
  expect(botAbout('Start from scratch.', true, words)).toBe('처음부터 만듭니다.');
  expect(botAbout('글 · 표 · 그림', true, words)).toBe('글 · 표 · 그림');
  expect(botAbout(undefined, true, words)).toBe('');
});
