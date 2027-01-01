// Regression cases for the calendar input handled by #64156.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parseCalendar } from '../../../connections/calendar-port.js';
import { clonePreset } from '../../../persona/presets.js';
import { startSecretaryFirstRun, submitSecretaryCalendarStep, submitSecretaryMorningStep } from '../../../secretary/first-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-64156-REST-OPEN',
  title: 'Calendar meeting links preserve unaffected inputs',
  async run(ctx) {
    try {
      const event = (id: string, fields: string[]) => [
        'BEGIN:VEVENT', `UID:${id}`, `SUMMARY:${id}`,
        'DTSTART:20300101T090000Z', 'DTEND:20300101T100000Z', ...fields, 'END:VEVENT',
      ].join('\r\n');
      const body = [
        'BEGIN:VCALENDAR',
        event('conference', ['CONFERENCE:https://teams.microsoft.com/l/meetup-join/test', 'LOCATION:https://maps.google.com/?q=Seoul']),
        event('url', ['URL:https://example.webex.com/meet/room', 'LOCATION:https://www.google.com/maps/place/Seoul']),
        event('description', ['DESCRIPTION:Join https://meet.jit.si/team.', 'LOCATION:https://example.org/place']),
        event('priority', ['URL:https://zoom.us/j/url', 'CONFERENCE:https://teams.live.com/meet/conference', 'X-GOOGLE-CONFERENCE:https://meet.google.com/priority', 'LOCATION:https://maps.apple.com/?q=Home']),
        event('fallback', ['CONFERENCE:https://not-a-meeting.example/room', 'URL:https://whereby.com/room', 'LOCATION:https://google.com/maps/place/Home']),
        event('reject', ['URL:https://zoom.us.attacker.example/j/room', 'DESCRIPTION:http://meet.google.com/room', 'LOCATION:https://']),
        event('empty', ['LOCATION:']),
        event('plain', []),
        event('old', ['X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij', 'LOCATION:12 Main Street\\, Seoul']),
        'END:VCALENDAR',
      ].join('\r\n');
      const result = parseCalendar(body, '2030-01-01T00:00:00Z', '2030-01-02T00:00:00Z', 'UTC');
      assert.equal(result.ok, true, 'C1: valid calendar is read');
      const fields = (title: string) => {
        const found = result.events.find((entry) => entry.title === title);
        assert.ok(found, `missing ${title}`);
        return [found.joinUrl ?? null, found.mapUrl ?? null];
      };
      assert.deepEqual(fields('conference'), ['https://teams.microsoft.com/l/meetup-join/test', 'https://maps.google.com/?q=Seoul'], 'C1: CONFERENCE and Google Maps URL');
      assert.deepEqual(fields('url'), ['https://example.webex.com/meet/room', 'https://www.google.com/maps/place/Seoul'], 'C1: URL and Google Maps place');
      assert.deepEqual(fields('description'), ['https://meet.jit.si/team', null], 'C1: description URL and non-map location');
      assert.deepEqual(fields('priority'), ['https://meet.google.com/priority', 'https://maps.apple.com/?q=Home'], 'C1: conference priority and Apple Maps location');
      assert.deepEqual(fields('fallback'), ['https://whereby.com/room', 'https://google.com/maps/place/Home'], 'C1: invalid conference falls back to URL and Google Maps');
      assert.deepEqual(fields('reject'), [null, null], 'C1: spoofed host, HTTP meeting and malformed location are refused');
      assert.deepEqual(fields('empty'), [null, null], 'C1: empty location has no links');
      assert.deepEqual(fields('plain'), [null, null], 'C1: no optional links');
      assert.deepEqual(fields('old'), ['https://meet.google.com/abc-defg-hij', 'https://maps.apple.com/?q=12%20Main%20Street%2C%20Seoul'], 'E1: existing Google meeting and address');
      const root = join(ctx.universeRoot, `calendar-inputs-${ctx.seed}`);
      const personaDir = join(root, 'personas');
      const bot = clonePreset('secretary', 'Secretary', { dir: personaDir });
      const first = startSecretaryFirstRun({ botId: bot.personaId, locale: 'en-US', timeZone: 'UTC' });
      const readSchedule = async () => parseCalendar(body, '2030-01-01T00:00:00Z', '2030-01-02T00:00:00Z', 'UTC');
      const second = await submitSecretaryCalendarStep(first, { choice: 'address', connectionName: 'calendar', address: 'https://example.org/calendar.ics', personaDir, readSchedule });
      const morning = await submitSecretaryMorningStep(second, { time: null, root, personaDir, hasAiConnection: true, readSchedule });
      const cardFields = (title: string) => {
        const found = morning.card.today.find((entry) => entry.title === title);
        assert.ok(found, `missing card event ${title}`);
        return [found.joinUrl ?? null, found.mapUrl ?? null];
      };
      assert.deepEqual(cardFields('conference'), ['https://teams.microsoft.com/l/meetup-join/test', 'https://maps.google.com/?q=Seoul'], 'U1: conference reaches the secretary card');
      assert.deepEqual(cardFields('url'), ['https://example.webex.com/meet/room', 'https://www.google.com/maps/place/Seoul'], 'U1: URL reaches the secretary card');
      assert.deepEqual(cardFields('description'), ['https://meet.jit.si/team', null], 'U1: description reaches the secretary card');
      assert.deepEqual(cardFields('plain'), [null, null], 'U1: plain event reaches the secretary card');
      const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
      const { createElement } = pwa('react');
      const { renderToStaticMarkup } = pwa('react-dom/server');
      const { SecretaryCard } = pwa(fileURLToPath(new URL('../../../../apps/pwa/src/components/chat/blocks/SecretaryCard.tsx', import.meta.url)));
      const rendered = (title: string) => {
        const selected = morning.card.today.find((entry) => entry.title === title);
        assert.ok(selected, `missing card event ${title}`);
        const html = renderToStaticMarkup(createElement(SecretaryCard, { initial: { ...morning.card, today: [selected] } }));
        const doc = new JSDOM(html).window.document;
        const row = doc.querySelector('[data-el="secretary.nextMeeting"]');
        assert.ok(row, `missing rendered event ${title}`);
        return [row.querySelector('[data-el="secretary.nextMeeting.join"]')?.getAttribute('href') ?? null, row.querySelector('[data-el="secretary.nextMeeting.map"]')?.getAttribute('href') ?? null];
      };
      assert.deepEqual(rendered('conference'), ['https://teams.microsoft.com/l/meetup-join/test', 'https://maps.google.com/?q=Seoul'], 'U1: conference and map reach rendered card');
      assert.deepEqual(rendered('url'), ['https://example.webex.com/meet/room', 'https://www.google.com/maps/place/Seoul'], 'U1: URL and map reach rendered card');
      assert.deepEqual(rendered('priority'), ['https://meet.google.com/priority', 'https://maps.apple.com/?q=Home'], 'U1: priority and Apple map reach rendered card');
      assert.deepEqual(rendered('fallback'), ['https://whereby.com/room', 'https://google.com/maps/place/Home'], 'U1: fallback and Google map reach rendered card');
      assert.deepEqual(rendered('empty'), [null, null], 'U1: empty location renders without links');
      const template = morning.card.today.find((entry) => entry.title === 'plain');
      assert.ok(template, 'plain card event exists');
      const renderLocation = (location: string, joinUrl?: string, mapUrl?: string) => {
        const html = renderToStaticMarkup(createElement(SecretaryCard, { initial: { ...morning.card, today: [{ ...template, location, joinUrl, mapUrl }] } }));
        const row = new JSDOM(html).window.document.querySelector('[data-el="secretary.nextMeeting"]');
        assert.ok(row, 'card row exists');
        return [row.querySelector('[data-el="secretary.nextMeeting.join"]')?.getAttribute('href') ?? null, row.querySelector('[data-el="secretary.nextMeeting.map"]')?.getAttribute('href') ?? null];
      };
      assert.deepEqual(renderLocation('https://maps.google.com/?q=Park'), [null, 'https://maps.google.com/?q=Park'], 'C1: card recognizes a map-only location');
      assert.deepEqual(renderLocation('https://example.org/room'), ['https://example.org/room', null], 'C1: card retains a URL-only location');
      assert.deepEqual(renderLocation('Seoul Station'), [null, 'https://maps.apple.com/?q=Seoul%20Station'], 'C1: card maps a plain location');
      assert.deepEqual(renderLocation('https://example.org/room', 'https://teams.live.com/meet/a'), ['https://teams.live.com/meet/a', null], 'C1: explicit card join takes priority over location');
      assert.deepEqual(renderLocation('Seoul Station', undefined, 'https://maps.google.com/?q=Other'), [null, 'https://maps.google.com/?q=Other'], 'C1: explicit card map takes priority over location');
      assert.deepEqual(renderLocation('https://'), [null, null], 'C1: malformed HTTP location does not become a map');
      ctx.recorder.step('calendar-inputs');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'calendar input regression');
    }
  },
}];
