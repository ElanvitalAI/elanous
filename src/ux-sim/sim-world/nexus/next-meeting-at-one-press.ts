// NEXT-MEETING-AT-ONE-PRESS — Next meeting row in Quick Things with join and map buttons.
// Drives the real /v1/actions + /v1/actions/run endpoint through the HQ gate with a phone key,
// real calendar-port ICS parsing, real vault secrets, and Korean/English screen words.
import { spyOn } from 'bun:test';
import { makePhoneInvite } from '../../../auth/phone-keys.js';
import { withPhonePage } from '../../../../apps/pwa/src/components/quick/quick-page-sim';
import { endActions } from '../../../nexus/api/actions.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { setSecretAsync, getSecretAsync } from '../../../nexus/config/secrets/index.js';
import { debug } from '../../../debug/log.js';
import { readSchedule } from '../../../connections/calendar-port.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { gateOf } from './phone-key.js';
import { shareWorld } from './share-needs-the-key.js';

class Wrong extends Error {}
const want = (what: string, seen: unknown, expected: unknown): void => {
  if (JSON.stringify(seen) !== JSON.stringify(expected)) {
    throw new Wrong(`${what}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(seen)}`);
  }
};
const holds = (what: string, yes: boolean, seen: unknown): void => {
  if (!yes) throw new Wrong(`${what}: expected condition to hold, saw ${JSON.stringify(seen)}`);
};

function icsUtc(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function icsDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

function hhmmLocal(ms: number): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'NEXT-MEETING-AT-ONE-PRESS',
    title: 'Next meeting row in Quick Things with join and map buttons',
    brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
    async run(ctx) {
      const { login, gate, end } = gateOf(ctx.universeRoot);
      const w = await shareWorld(ctx.universeRoot, (key) => buildNexusWsBridgeAuth(key, { configDir: ctx.universeRoot }).wsAuthVerifier!);
      try {
        const from = { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' };
        const invite = makePhoneInvite({ headquarters: true });
        const claimed = await fetch(gate + PHONE_CLAIM_PATH, {
          method: 'POST',
          headers: from,
          body: JSON.stringify({ code: invite.code, device: `phone-${ctx.seed}` }),
        });
        want('phone claim status', claimed.status, 200);
        const { token } = (await claimed.json()) as { token: string };
        const phone = { ...from, authorization: `Bearer ${token}` };
        const get = async (path: string) => {
          const r = await fetch(`${gate}${path}`, { headers: phone });
          return { status: r.status, body: (await r.json()) as Record<string, any> };
        };
        const press = async (action: string, headers: Record<string, string> = {}) => {
          const r = await fetch(`${gate}/v1/actions/run`, {
            method: 'POST',
            headers: { ...phone, 'content-type': 'application/json', ...headers },
            body: JSON.stringify({ action }),
          });
          return { status: r.status, body: (await r.json()) as Record<string, any> };
        };

        // 0. Action is listed as kind=look
        ctx.recorder.step('action-listed');
        const listRes = await get('/v1/actions');
        want('actions list status', listRes.status, 200);
        const nextMeetingAction = (listRes.body.actions as Array<{ id: string; kind: string }>).find((a) => a.id === 'next-meeting');
        want('next-meeting listed as look', nextMeetingAction?.kind, 'look');

        // 1. Without a connected calendar: present=false
        ctx.recorder.step('no-calendar');
        const noCal = await press('next-meeting');
        want('no calendar status', noCal.status, 200);
        want('no calendar present', noCal.body.present, false);
        await withPhonePage({ baseUrl: gate, headers: { ...phone, 'accept-language': 'ko-KR' } }, async (page) => {
          await page.until('the page', () => page.words().includes('물어보기'));
          want('without a calendar no row and no button', [page.has('quick.next'), page.words().includes('다음 일정')], [false, false]);
        });

        // 2. U1 + C1: Calendar with an all-day entry, one meeting with an allowlisted link and a place.
        ctx.recorder.step('calendar-with-link-and-place');
        const now = Date.now();
        const meetingStart = now + 35 * 60_000;
        const meetingEnd = now + 65 * 60_000;
        const laterStart = now + 120 * 60_000;
        const laterEnd = now + 150 * 60_000;
        const expectedTime = hhmmLocal(meetingStart);
        const meetingTitle = `Design Sync ${ctx.seed}`;
        const joinLink = 'https://meet.google.com/abc-defg-hij';
        const place = 'Blue Cafe, 12 Main St';
        const expectedMap = `https://maps.apple.com/?q=${encodeURIComponent(place)}`;

        const ics = [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//Elanous//Sim//EN',
          'BEGIN:VEVENT',
          `UID:allday-${ctx.seed}`,
          `DTSTART;VALUE=DATE:${icsDate(now)}`,
          `DTEND;VALUE=DATE:${icsDate(now + 86_400_000)}`,
          'SUMMARY:Company Holiday',
          'END:VEVENT',
          'BEGIN:VEVENT',
          `UID:sync-${ctx.seed}`,
          `DTSTART:${icsUtc(meetingStart)}`,
          `DTEND:${icsUtc(meetingEnd)}`,
          `SUMMARY:${meetingTitle}`,
          `LOCATION:${place}`,
          `URL:${joinLink}`,
          'END:VEVENT',
          'BEGIN:VEVENT',
          `UID:later-${ctx.seed}`,
          `DTSTART:${icsUtc(laterStart)}`,
          `DTEND:${icsUtc(laterEnd)}`,
          'SUMMARY:Place Only',
          'LOCATION:City Library',
          'END:VEVENT',
          'BEGIN:VEVENT',
          `UID:link-only-${ctx.seed}`,
          `DTSTART:${icsUtc(laterEnd)}`,
          `DTEND:${icsUtc(laterEnd + 30 * 60_000)}`, // not-policy: fixture event duration
          'SUMMARY:Link Only',
          'URL:https://zoom.us/j/123',
          'END:VEVENT',
          'END:VCALENDAR',
        ].join('\r\n');

        const secretId = 'secretary-calendar:main';
        await setSecretAsync(secretId, ics);
        const calendar = await readSchedule({ botId: 'scene', connection: secretId, from: new Date(now - 86_400_000).toISOString(), to: new Date(laterEnd + 86_400_000).toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' });
        want('calendar has all-day, distinct link-only and place-only entries', calendar.ok && [
          calendar.events.some((e) => e.title === 'Company Holiday' && e.wholeDay === true),
          calendar.events.some((e) => e.title === 'Link Only' && e.url === 'https://zoom.us/j/123' && !e.location),
          calendar.events.some((e) => e.title === 'Place Only' && e.location === 'City Library' && !e.url),
        ], [true, true, true]);

        const logs: Array<{ category: string; event: string; data: unknown }> = [];
        const logSpy = spyOn(debug, 'log').mockImplementation((category, event, data) => {
          if (category === 'actions') logs.push({ category, event, data });
        });

        const koRes = await press('next-meeting', { 'accept-language': 'ko-KR' });
        const enRes = await press('next-meeting', { 'accept-language': 'en-US' });
        logSpy.mockRestore();

        want('next-meeting status', koRes.status, 200);
        want('next-meeting present', koRes.body.present, true);
        want('all-day skipped, next meeting picked', koRes.body.meeting?.title, meetingTitle);
        want('startTime', koRes.body.meeting?.startTime, expectedTime);
        want('withinHour', koRes.body.meeting?.withinHour, true);
        want('buttons count <= 2', koRes.body.meeting?.buttons?.length, 2);
        want('join button', koRes.body.meeting?.buttons?.[0], { kind: 'join', label: '참여', url: joinLink });
        want('map button', koRes.body.meeting?.buttons?.[1], { kind: 'map', label: '지도', url: expectedMap });
        want('en join/map buttons', enRes.body.meeting?.buttons?.map((b: { label: string }) => b.label), ['Join', 'Map']);
        await withPhonePage({ baseUrl: gate, headers: { ...phone, 'accept-language': 'ko-KR' } }, async (page) => {
          await page.until('the row of the next meeting', () => page.has('quick.next'));
          const all = page.words();
          holds('the page says it in one line with both buttons, before the list', all.includes(`${expectedTime} ${meetingTitle}`) && all.indexOf(meetingTitle) < all.indexOf('물어보기') && ['참여', '지도', '분 뒤'].every((one) => all.includes(one)), all);
          await page.type('물어'); want('a search is about what was typed', page.has('quick.next'), false);
        });

        // The clock moves while the page stands open, and he comes back to it: before, during and after the meeting.
        ctx.recorder.step('before-during-after');
        const clock = Date.now.bind(Date); let later = 0;
        const moved = spyOn(Date, 'now').mockImplementation(() => clock() + later);
        try {
          await withPhonePage({ baseUrl: gate, headers: { ...phone, 'accept-language': 'ko-KR' } }, async (page) => {
            const at = async (minutes: number, what: string, words: readonly string[], none: readonly string[] = []) => { later = minutes * 60_000; await page.front(); await page.until(what, () => words.every((one) => page.words().includes(one)) && !none.some((one) => page.words().includes(one))); };
            await page.until('the row of the next meeting', () => page.has('quick.next'));
            await at(6, 'the minutes have moved', [meetingTitle, '분 뒤', '참여']); holds('fewer minutes than before', /\b(28|29)분 뒤/u.test(page.words()), page.words());
            await at(40, 'it runs', [meetingTitle, '시작했어요', '참여'], ['분 뒤']);
            await at(60, 'late by twenty-five minutes he still finds the button', [meetingTitle, '시작했어요', '참여']);
            await at(66, 'it is over: the next one', ['Place Only', '분 뒤', '지도'], [meetingTitle, '시작했어요', '참여']);
          });
        } finally { moved.mockRestore(); }

        // Verify calendar contents unchanged & logs contain no private meeting content
        want('calendar secret unchanged', await getSecretAsync(secretId), ics);
        const logJson = JSON.stringify(logs);
        holds('logs contain no meeting title, URL, or place', !logJson.includes(meetingTitle) && !logJson.includes(joinLink) && !logJson.includes(place), logs);

        // 3. E1: A link that is no known meeting service is not offered as «참여».
        ctx.recorder.step('unknown-meeting-host-filtered');
        const evilIcs = [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//Elanous//Sim//EN',
          'BEGIN:VEVENT',
          `UID:evil-${ctx.seed}`,
          `DTSTART:${icsUtc(meetingStart)}`,
          `DTEND:${icsUtc(meetingEnd)}`,
          'SUMMARY:External Call',
          'URL:https://evil.example/room/123',
          `LOCATION:${place}`,
          'END:VEVENT',
          'END:VCALENDAR',
        ].join('\r\n');
        await setSecretAsync(secretId, evilIcs);
        const evilRes = await press('next-meeting', { 'accept-language': 'ko-KR' });
        want('unknown host status', evilRes.status, 200);
        want('unknown host has no joinUrl', evilRes.body.meeting?.joinUrl, undefined);
        want('unknown host buttons only map', evilRes.body.meeting?.buttons, [{ kind: 'map', label: '지도', url: expectedMap }]);

        // 4. Unread: a broken/unreadable calendar returns 502 error, never silent present=false.
        ctx.recorder.step('unread-calendar-returns-error');
        await setSecretAsync(secretId, 'not-a-valid-calendar');
        const unreadRes = await press('next-meeting', { 'accept-language': 'ko-KR' });
        want('unread calendar status', unreadRes.status, 502);
        want('unread calendar error', unreadRes.body.error, 'not-a-calendar');

        return { ok: true } as const;
      } catch (error) {
        return simWorldFailure(
          error instanceof Wrong ? error.message : error instanceof Error ? error.stack ?? error.message : String(error),
          'NEXT-MEETING-AT-ONE-PRESS',
        );
      } finally {
        endActions();
        w.stop();
        end();
      }
    },
  },
];
