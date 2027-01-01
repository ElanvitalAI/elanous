import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { isLookedAt, pageLooksAt, wasSeenAfter } from './looking.js';
import { noticePolicy, noticePush, parseNoticePolicy } from './notice-policy.js';

test('a page counts as looking only until it stops saying so, page by page', () => {
  const { stays_ms } = noticePolicy().looking;
  pageLooksAt('a', ['policy:1'], 1000); pageLooksAt('b', ['policy:1', 'room:9'], 1000);
  expect(isLookedAt('policy:1', 1000 + stays_ms - 1)).toBe(true);
  expect(isLookedAt('policy:2', 1001)).toBe(false);
  pageLooksAt('a', [], 1001);
  expect(isLookedAt('policy:1', 1002)).toBe(true);
  pageLooksAt('b', ['policy:2'], 1003);
  expect(isLookedAt('policy:1', 1004)).toBe(false);
  expect(isLookedAt('policy:2', 1003 + stays_ms)).toBe(false);
});

test('a page nobody has touched for long did not see what ended there', () => {
  pageLooksAt('c', ['chat:7'], 2000);
  pageLooksAt('c', [], 3000, false);
  expect(wasSeenAfter('chat:7', 2500)).toBe(false);
});

test('urgent policy refuses non-questions and unsafe windows or categories', () => {
  const yaml = readFileSync('graphs/policies/notices.yaml', 'utf8');
  expect(noticePolicy().urgent_question).toEqual({ categories: ['money', 'security'], window_ms: 7200000 });
  expect(() => parseNoticePolicy(yaml.replace('window_ms: 7200000', 'window_ms: 7200001'))).toThrow('urgent_question');
  expect(() => parseNoticePolicy(yaml.replace('categories: [money, security]', 'categories: [money, scope]'))).toThrow('urgent_question');
  expect(() => parseNoticePolicy(yaml.replace('task_done:       { level: soon, waits: false,', 'task_done:       { level: soon, waits: false, urgent: true,'))).toThrow('kind task_done');
});

test('an unknown kind and a broken file are refused', () => {
  expect(() => noticePush('nothing', {})).toThrow('no kind nothing');
  expect(() => parseNoticePolicy('version: 2')).toThrow('version');
  expect(() => parseNoticePolicy('version: 1\nkinds: { a: { ko: [하나], en: [one, two] } }')).toThrow('kind a');
  expect(() => parseNoticePolicy('version: 1\nkinds: { a: { ko: [가, 나], en: [one, two] } }')).toThrow('level');
  expect(() => parseNoticePolicy('version: 1\nkinds: {}\nlooking: { beat_ms: 9 }')).toThrow('looking.stays_ms');
});
