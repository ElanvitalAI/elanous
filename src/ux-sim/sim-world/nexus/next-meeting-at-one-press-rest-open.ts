// NEXT-MEETING-AT-ONE-PRESS-REST-OPEN — Next meeting entry renders as one line with Join and Map links at 402x874
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import serverlessChromium from '@sparticuz/chromium';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parseCalendar } from '../../../connections/calendar-port.js';
import { clonePreset } from '../../../persona/presets.js';
import { startSecretaryFirstRun, submitSecretaryCalendarStep, submitSecretaryMorningStep } from '../../../secretary/first-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const page = (file: string) => pwa(fileURLToPath(new URL(`../../../../apps/pwa/src/${file}`, import.meta.url)));
let cssPromise: Promise<string> | undefined;
function appCss(): Promise<string> {
  return cssPromise ??= (async () => {
    const file = fileURLToPath(new URL('../../../../apps/pwa/src/app/globals.css', import.meta.url));
    return (await pwa('postcss')([pwa('@tailwindcss/postcss')()]).process(await readFile(file, 'utf8'), { from: file })).css;
  })();
}

const ICS = [
  'BEGIN:VCALENDAR',
  'X-WR-TIMEZONE:Asia/Seoul',
  'BEGIN:VEVENT',
  'UID:next-1',
  'DTSTART;TZID=Asia/Seoul:20300101T090000',
  'DTEND;TZID=Asia/Seoul:20300101T100000',
  'SUMMARY:Quarterly Architecture & Design Review Sync',
  'LOCATION:12 Main Street, Seoul',
  'X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:plain-2',
  'DTSTART;TZID=Asia/Seoul:20300101T140000',
  'DTEND;TZID=Asia/Seoul:20300101T143000',
  'SUMMARY:Plain Coffee',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'NEXT-MEETING-AT-ONE-PRESS-REST-OPEN',
    title: 'Next meeting entry renders as one line with Join and Map links at 402x874',
    async run(ctx) {
      const root = join(ctx.universeRoot, `next-meeting-${ctx.seed}`);
      const personaDir = join(root, 'personas');
      const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      try {
        // U1 + E1: exercise the real calendar parser + secretary first-run entry
        const bot = clonePreset('secretary', 'Secretary', { dir: personaDir });
        const step1 = startSecretaryFirstRun({ botId: bot.personaId, locale: 'en-US', timeZone: 'Asia/Seoul' });
        const step2 = await submitSecretaryCalendarStep(step1, {
          choice: 'address',
          connectionName: 'cal-main',
          address: 'https://example.org/calendar.ics',
          personaDir,
          readSchedule: async () => parseCalendar(ICS, '2030-01-01T00:00:00+09:00', '2030-01-02T00:00:00+09:00', 'Asia/Seoul'),
        });
        const morning = await submitSecretaryMorningStep(step2, {
          time: '08:00',
          weekends: false,
          root,
          personaDir,
          sessionId: `chat-${ctx.seed}`,
          hasAiConnection: true,
          readSchedule: async () => parseCalendar(ICS, '2030-01-01T00:00:00+09:00', '2030-01-02T00:00:00+09:00', 'Asia/Seoul'),
        });
        assert.deepEqual(morning.card.today.map(({ title, start }) => ({ title, start })), [{ title: 'Quarterly Architecture & Design Review Sync', start: '2030-01-01T00:00:00.000Z' }, { title: 'Plain Coffee', start: '2030-01-01T05:00:00.000Z' }], 'E1: titles and times survive the calendar-to-card path');
        assert.equal(morning.card.today.length, 2, 'E1: today still keeps both parsed events');
        assert.equal(morning.card.today[0]?.title, 'Quarterly Architecture & Design Review Sync');
        assert.equal(morning.card.today[0]?.joinUrl, 'https://meet.google.com/abc-defg-hij');
        assert.equal(morning.card.today[0]?.mapUrl, 'https://maps.apple.com/?q=12%20Main%20Street%2C%20Seoul');
        assert.equal(morning.card.today[1]?.joinUrl, undefined, 'E1: plain event has no joinUrl');

        // C1: render the real SecretaryCard at a 402x874 viewport and check single-line Join & Map
        const { createElement } = pwa('react');
        const { renderToStaticMarkup } = pwa('react-dom/server');
        const { SecretaryCard } = page('components/chat/blocks/SecretaryCard.tsx');
        const html = renderToStaticMarkup(createElement(SecretaryCard, { initial: morning.card }));
        const dom = new JSDOM(`<!doctype html><html><body><div style="width:402px;height:874px">${html}</div></body></html>`, { url: 'http://localhost/' });
        Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 402 });
        Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 874 });

        const row = dom.window.document.querySelector('[data-el="secretary.nextMeeting"]');
        assert.ok(row, 'C1: next-meeting entry is rendered');
        const cls = row.getAttribute('class') ?? '';
        assert.ok(cls.includes('flex-nowrap') && cls.includes('whitespace-nowrap'), 'C1: next-meeting entry is single-line (flex-nowrap whitespace-nowrap)');
        assert.ok(row.querySelector('.truncate'), 'C1: title truncates to stay single-line at 402x874');
        assert.ok(row.querySelector('.shrink-0'), 'C1: links stay unshrunk on the same line at 402x874');
        assert.equal(row.querySelectorAll('br, p, div').length, 0, 'C1: no multi-line block breaks inside the row');

        const joinLink = row.querySelector('a[data-el="secretary.nextMeeting.join"]');
        const mapLink = row.querySelector('a[data-el="secretary.nextMeeting.map"]');
        assert.equal(joinLink?.textContent, 'Join', 'C1: Join link text is exact');
        assert.equal(joinLink?.getAttribute('href'), 'https://meet.google.com/abc-defg-hij', 'C1: Join destination is exact');
        assert.equal(mapLink?.textContent, 'Map', 'C1: Map link text is exact');
        assert.equal(mapLink?.getAttribute('href'), 'https://maps.apple.com/?q=12%20Main%20Street%2C%20Seoul', 'C1: Map destination is exact');
        assert.deepEqual([row.textContent?.includes('Quarterly Architecture & Design Review Sync'), joinLink?.getAttribute('href'), mapLink?.getAttribute('href')], [true, 'https://meet.google.com/abc-defg-hij', 'https://maps.apple.com/?q=12%20Main%20Street%2C%20Seoul'], 'U1: calendar fields reach the rendered entry');

        // JSDOM does not lay out text: measure the rendered card with the actual app CSS in Chromium.
        const browserDir = await mkdtemp(join(root, 'browser-'));
        let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
        try {
          const extract = Bun.spawn([process.execPath, '-e', "import c from '@sparticuz/chromium'; console.log(await c.executablePath())"], { env: { ...process.env, TMPDIR: browserDir }, stdout: 'pipe', stderr: 'pipe' });
          const [output, errors, exit] = await Promise.all([new Response(extract.stdout).text(), new Response(extract.stderr).text(), extract.exited]);
          assert.equal(exit, 0, `browser extraction failed: ${errors}`);
          const executablePath = output.trim();
          browser = await chromium.launch({ executablePath, args: serverlessChromium.args, env: { ...process.env, LD_LIBRARY_PATH: `${join(browserDir, 'al2023', 'lib')}:${process.env.LD_LIBRARY_PATH ?? ''}` } });
          const browserPage = await browser.newPage({ viewport: { width: 402, height: 874 } });
          await browserPage.setContent(`<style>${await appCss()}</style>${html}`);
          const boxes = await browserPage.locator('[data-el="secretary.nextMeeting"]').evaluate((el) => {
            const rect = (node: Element) => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
            return { row: rect(el), title: rect(el.firstElementChild!), join: rect(el.querySelector('[data-el="secretary.nextMeeting.join"]')!), map: rect(el.querySelector('[data-el="secretary.nextMeeting.map"]')!), width: innerWidth, height: innerHeight };
          });
          assert.deepEqual([boxes.width, boxes.height], [402, 874], 'C1: browser viewport is 402×874');
          assert.ok([boxes.title, boxes.join, boxes.map].every((box) => box.top >= boxes.row.top && box.bottom <= boxes.row.bottom && box.left >= boxes.row.left && box.right <= boxes.row.right && box.height > 0 && box.right > box.left) && boxes.row.left >= 0 && boxes.row.right <= 402 && boxes.row.height <= 24, 'C1: title, Join and Map are visible in one physical line at 402×874');
        } finally { await browser?.close(); await rm(browserDir, { recursive: true, force: true }); }

        assert.equal(page('lib/screen-words.ts').screenWords('Join', true), '참여');
        assert.equal(page('lib/screen-words.ts').screenWords('Map', true), '지도');

        ctx.recorder.step('next-meeting-one-line');
        ctx.recorder.event('next-meeting.checked', { join: true, map: true, width: 402, height: 874 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), 'next meeting entry single-line check failed');
      } finally {
        if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator);
      }
    },
  },
];
