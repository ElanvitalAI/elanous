import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import {
  assertGdeltEgressAllowed,
  auditGdeltProviderBundle,
  fetchGdeltEvents,
  GdeltEgressDeniedError,
  loadGdeltFixtureEvents,
} from './mkt-provider-gdelt.js';

const REPO = resolve(import.meta.dir, '../..');
const BUNDLE_DIR = join(REPO, 'plugins/mkt-provider-gdelt');
const FIXTURE_PATH = join(BUNDLE_DIR, 'fixtures/gdelt-2022-fed-krw.yaml');

describe('MKT-PROVIDER-GDELT — free event/tone provider, 0 secrets, gdeltproject.org egress & 2022 fixture', () => {
  test('plugins/mkt-provider-gdelt passes bundle audit with 0 code files, 0 secrets, and gdeltproject.org egress only', () => {
    const audit = auditGdeltProviderBundle(BUNDLE_DIR);
    expect(audit.ok).toBe(true);
    expect(audit.pluginId).toBe('mkt-provider-gdelt');
    expect(audit.codeFiles).toEqual([]);
    expect(audit.requiredSecrets).toEqual([]);
    expect(audit.allowedEgressDomains).toEqual([
      'gdeltproject.org',
      'api.gdeltproject.org',
      'data.gdeltproject.org',
    ]);
    expect(audit.graphErrors).toEqual([]);
    expect(audit.manifestErrors).toEqual([]);
  });

  test('loads 2022 scene fixture into deterministic event@1 rows with sourceId', () => {
    const run1 = loadGdeltFixtureEvents(FIXTURE_PATH);
    const run2 = loadGdeltFixtureEvents(FIXTURE_PATH);
    expect(run1.canonicalHash).toBe(run2.canonicalHash);
    expect(run1.sceneId).toBe('gdelt-2022-fed-krw');
    expect(run1.requiredSecrets).toEqual([]);
    expect(run1.events.length).toBe(3);

    for (const ev of run1.events) {
      expect(ev.schema).toBe('event@1');
      expect(ev.provider).toBe('gdelt');
      expect(ev.sourceId.startsWith('gdelt:2022')).toBe(true);
      expect(ev.eventId).toBe(`ev:${ev.sourceId}`);
      expect(ev.sourceUrl.includes('gdeltproject.org')).toBe(true);
    }
    expect(run1.events[0]!.sourceId).toBe('gdelt:20220615:104820220615001');
    expect(run1.events[0]!.avgTone).toBe(-3.85);
    expect(run1.events[2]!.sourceId).toBe('gdelt:20220921:104820220921003');
  });

  test('refuses out-of-bundle domains, lookalikes, and non-HTTPS URLs before any network call', async () => {
    expect(assertGdeltEgressAllowed('https://api.gdeltproject.org/api/v2/doc/doc').hostname).toBe('api.gdeltproject.org');
    expect(assertGdeltEgressAllowed('https://data.gdeltproject.org/events/20220616.export.CSV.zip').hostname).toBe('data.gdeltproject.org');

    const deniedUrls = [
      'https://evil.example.com/gdelt',
      'https://evil-gdeltproject.org/api/v2/doc',
      'https://gdeltproject.org.attacker.net/feed',
      'http://api.gdeltproject.org/api/v2/doc',
      'https://user:pass@api.gdeltproject.org/api/v2/doc',
    ];

    let fetchCalls = 0;
    const mockFetcher = async (_url: string) => {
      fetchCalls += 1;
      return { ok: true, status: 200, json: async () => ({ rows: [] }) };
    };

    for (const url of deniedUrls) {
      expect(() => assertGdeltEgressAllowed(url)).toThrow(GdeltEgressDeniedError);
      let caught: unknown;
      try {
        await fetchGdeltEvents(url, { fetcher: mockFetcher });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(GdeltEgressDeniedError);
    }
    expect(fetchCalls).toBe(0);
  });
});
