import { describe, expect, test } from 'bun:test';
import {
  formatPluginSearchResults,
  loadPluginSearchPolicy,
  mergeInstalledAndMarketPlugins,
  searchPlugins,
  type PluginSearchDocument,
} from './plugin-search.js';

const INSTALLED_FIXTURE: PluginSearchDocument[] = [
  {
    id: 'calendar-sync',
    name: 'Calendar Sync',
    source: 'installed',
    version: '1.2.0',
    description: 'Synchronize team schedules and daily calendar reminders',
    keywords: ['calendar', '일정', 'schedule'],
    capabilities: [
      {
        name: 'calendar.list_events',
        description: 'List upcoming calendar events',
        whenToUse: 'When the user asks about today meetings or 일정 확인',
        examples: ['Check my afternoon schedule'],
      },
    ],
  },
];

const MARKET_FIXTURE: PluginSearchDocument[] = [
  {
    id: 'calendar-sync',
    name: 'Calendar Sync',
    source: 'market',
    market: 'official',
    version: '1.2.0',
    description: 'Synchronize team schedules',
    keywords: ['agenda'],
  },
  {
    id: 'pdf-translator',
    name: 'PDF Translator',
    source: 'market',
    market: 'official',
    version: '0.9.1',
    description: 'Translate technical PDF documents between Korean and English',
    keywords: ['pdf', 'translate', '번역'],
    capabilities: [
      {
        name: 'document.translate_pdf',
        description: 'Translate a PDF file preserving layout',
        whenToUse: 'Use when translating PDF manuals or research papers',
        examples: ['번역해줘 contract.pdf'],
      },
    ],
  },
  {
    id: 'sql-linter',
    name: 'SQL Linter',
    source: 'market',
    market: 'community',
    version: '0.4.0',
    description: 'Static SQL query safety checks',
    keywords: ['sql', 'lint', 'database'],
    capabilities: [{ name: 'sql.lint_query' }],
  },
];

describe('PLUGIN-SEARCH-KEYWORD-DESC', () => {
  test('loads declarative YAML policy cleanly', () => {
    const policy = loadPluginSearchPolicy();
    expect(policy.schema).toBe(1);
    expect(policy.minTokenLength).toBe(2);
    expect(policy.weights.exactCapabilityMatch).toBe(35);
    expect(policy.weights.exactKeywordMatch).toBe(25);
  });

  test('merges installed and market indices and ranks exact capability matches highest with evidence', () => {
    const index = mergeInstalledAndMarketPlugins(INSTALLED_FIXTURE, MARKET_FIXTURE);
    expect(index.length).toBe(3);

    const capSearch = searchPlugins(index, 'document.translate_pdf');
    expect(capSearch.results[0]?.id).toBe('pdf-translator');
    expect(capSearch.results[0]?.matchedFields).toContain('capability');
    expect(capSearch.results[0]?.evidence.some((e) => e.field === 'capability')).toBe(true);
  });

  test('matches Korean and English natural-language queries across keywords, description, and whenToUse', () => {
    const index = mergeInstalledAndMarketPlugins(INSTALLED_FIXTURE, MARKET_FIXTURE);

    const koQuery = searchPlugins(index, '일정 확인');
    expect(koQuery.results[0]?.id).toBe('calendar-sync');
    expect(koQuery.results[0]?.source).toBe('installed');
    expect(koQuery.results[0]?.matchedFields).toContain('keyword');
    expect(koQuery.results[0]?.matchedFields).toContain('whenToUse');

    const enQuery = searchPlugins(index, 'translate research papers');
    expect(enQuery.results[0]?.id).toBe('pdf-translator');
    expect(enQuery.results[0]?.matchedFields).toContain('keyword');
    expect(enQuery.results[0]?.matchedFields).toContain('whenToUse');

    const formatted = formatPluginSearchResults(enQuery);
    expect(formatted).toContain('pdf-translator');
    expect(formatted).toContain('market:official');
  });

  test('supports source filtering and returns deterministic digest and clean empty message', () => {
    const index = mergeInstalledAndMarketPlugins(INSTALLED_FIXTURE, MARKET_FIXTURE);

    const installedOnly = searchPlugins(index, 'pdf 번역', { source: 'installed' });
    expect(installedOnly.results.length).toBe(0);
    expect(formatPluginSearchResults(installedOnly)).toContain('No plugins matched');

    const a = searchPlugins(index, 'calendar agenda');
    const b = searchPlugins(index, 'calendar agenda');
    expect(a.canonicalDigest).toBe(b.canonicalDigest);
    expect(a.results[0]?.id).toBe('calendar-sync');
  });
});
