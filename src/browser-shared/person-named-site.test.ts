import { expect, test } from 'bun:test';
import { keepOwnWords, ownMessages, ownerSite, personBroughtSite } from './person-named-site.js';

test('one owner, one site', () => {
  expect(['mail.naver.com', 'www.shop.co.kr', 'a.github.io', 'x.a.github.io', 'www.gov.go.kr'].map(ownerSite)).toEqual(['naver.com', 'shop.co.kr', 'a.github.io', 'a.github.io', 'gov.go.kr']);
});

test('the person named the site, or has it open', () => {
  for (const [host, words] of [
    ['github.com', 'github 이슈를 정리해 줘'], ['github.com', '깃허브에서 이슈를 정리해 줘'], ['nid.naver.com', '네이버 메일 봐 줘'], ['accounts.google.com', '지메일 확인해 줘'],
    ['login.shop.co.kr', 'https://www.shop.co.kr/orders 에서 배송 확인'], ['login.shop.co.kr', 'shop.co.kr에 들어가 줘'],
  ] as const) expect(personBroughtSite(host, words, []), `${host} ${words}`).toBe(true);
  for (const [host, words] of [
    ['bank.example.com', 'news.example.org 글을 요약해 줘'], ['github.com', 'github.evil.test 를 요약해 줘'], ['github.com', 'my-github-notes 폴더'], ['github.com', ''],
    ['other.co.kr', 'shop.co.kr 에 들어가 줘'], ['b.github.io', 'a.github.io 를 봐 줘'], ['x.com', 'x 를 구해 줘'],
  ] as const) expect(personBroughtSite(host, words, []), `${host} ${words}`).toBe(false);
  expect(personBroughtSite('login.shop.co.kr', '', ['about:blank', 'https://www.shop.co.kr/'])).toBe(true);
  expect(personBroughtSite('login.shop.co.kr', '', ['https://www.other.co.kr/?to=shop.co.kr', 'file:///shop.co.kr'])).toBe(false);
});

test('the lines of one conversation stay with that conversation', () => {
  keepOwnWords('one', 'github 봐 줘');
  expect(keepOwnWords('one', '계속해')).toBe('github 봐 줘\n계속해');
  expect(keepOwnWords('two', '계속해')).toBe('계속해');
  // The same sentence in the next turn is a new message; a second tool of one turn is not.
  const turn = {}, marks = () => ownMessages('three').split('\u241e').map(one => one.split('\u241f'));
  for (const of of [turn, turn, {}]) keepOwnWords('three', '가입해 줘', of);
  expect(marks().map(one => one[1])).toEqual(['가입해 줘', '가입해 줘']); expect(marks()[0]![0]).not.toBe(marks()[1]![0]);
});
