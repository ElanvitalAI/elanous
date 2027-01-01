import { afterEach, beforeEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SecretaryCard } from './SecretaryCard';
import { screenWords } from '@/lib/screen-words';
import type { SecretaryCard as SecretaryCardData } from '../../../../../../src/secretary/first-run-types';

const own = Object.getOwnPropertyDescriptor(navigator, 'language');
beforeEach(() => { Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true }); });
afterEach(() => { if (own) Object.defineProperty(navigator, 'language', own); else Reflect.deleteProperty(navigator, 'language'); });

const baseCard: SecretaryCardData = {
  botId: 'secretary',
  scheduleId: 'sched-1',
  morningTime: '08:00',
  today: [
    {
      id: 'm1',
      title: 'Quarterly Product & Architecture Planning Sync',
      start: '2030-01-01T09:00:00+09:00',
      end: '2030-01-01T10:00:00+09:00',
      location: '12 Main Street, Seoul',
      joinUrl: 'https://meet.google.com/abc-defg-hij',
      mapUrl: 'https://maps.apple.com/?q=12%20Main%20Street%2C%20Seoul',
      day: 'today',
    },
    {
      id: 'm2',
      title: 'Plain Coffee',
      start: '2030-01-01T14:00:00+09:00',
      end: '2030-01-01T14:30:00+09:00',
      day: 'today',
    },
  ],
  tomorrow: [],
  clashes: [],
  free: [],
  guessed: { name: 'Secretary', language: 'en', timeZone: 'Asia/Seoul', workingHours: '09:00-18:00' },
  aiOffer: null,
};

test('next-meeting entry renders as a single line with Join and Map links at 402x874 viewport', () => {
  const html = renderToStaticMarkup(createElement(SecretaryCard, { initial: baseCard }));
  const dom = new JSDOM(`<!doctype html><html><body><div style="width:402px;height:874px">${html}</div></body></html>`, {
    url: 'http://localhost/',
  });
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 402 });
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 874 });

  const row = dom.window.document.querySelector('[data-el="secretary.nextMeeting"]');
  expect(row).not.toBeNull();
  expect(row!.tagName).toBe('LI');
  const cls = row!.getAttribute('class') ?? '';
  expect(cls).toContain('flex-nowrap');
  expect(cls).toContain('whitespace-nowrap');
  expect(row!.querySelector('.truncate')).not.toBeNull();
  expect(row!.querySelector('.shrink-0')).not.toBeNull();

  const joinLink = row!.querySelector('a[data-el="secretary.nextMeeting.join"]');
  const mapLink = row!.querySelector('a[data-el="secretary.nextMeeting.map"]');
  expect(joinLink?.textContent).toBe('Join');
  expect(joinLink?.getAttribute('href')).toBe('https://meet.google.com/abc-defg-hij');
  expect(mapLink?.textContent).toBe('Map');
  expect(mapLink?.getAttribute('href')).toBe('https://maps.apple.com/?q=12%20Main%20Street%2C%20Seoul');
  expect(row!.querySelectorAll('br, p, div').length).toBe(0);

  expect(screenWords('Join', true)).toBe('참여');
  expect(screenWords('Map', true)).toBe('지도');
});

test('ordinary long event title wraps without truncation', () => {
  const title = 'A deliberately long ordinary event title that must remain fully readable on a narrow screen';
  const card = { ...baseCard, today: [baseCard.today[0]!, { ...baseCard.today[1]!, title }] };
  const dom = new JSDOM(renderToStaticMarkup(createElement(SecretaryCard, { initial: card })));
  const row = [...dom.window.document.querySelectorAll('li')].find((el) => el.textContent?.includes(title));
  expect(row?.querySelector('.truncate')).toBeNull();
  expect(row?.className).not.toContain('whitespace-nowrap');
  expect(row?.textContent).toContain(title);
});

test('unsafe joinUrl/mapUrl are rejected and plain events render without Join/Map links', () => {
  const card: SecretaryCardData = {
    ...baseCard,
    today: [
      { id: 'bad', title: 'Bad', start: '09:00', end: '10:00', joinUrl: 'javascript:alert(1)', mapUrl: 'javascript:alert(2)', day: 'today' },
      baseCard.today[1]!,
    ],
  };
  const html = renderToStaticMarkup(createElement(SecretaryCard, { initial: card }));
  expect(html).not.toContain('javascript:');
  expect(html).not.toContain('secretary.nextMeeting.join');
  expect(html).not.toContain('secretary.nextMeeting.map');
});
