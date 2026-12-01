// MKT-MEMBER-PORTFOLIO-MEMORY (0.4.13 P2) — verifies strict per-member portfolio memory isolation:
// zero cross-member recall/citation, strictly member-scoped delete/purge, path-traversal refusal,
// and defense-in-depth owner filtering.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemberPortfolioMemoryStore } from './member-portfolio-memory.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('MKT-MEMBER-PORTFOLIO-MEMORY — strict per-member isolation and scoped deletion', () => {
  test('member A position cards have 0 recall and 0 citation in member B queries', () => {
    const root = mkdtempSync(join(tmpdir(), 'mkt-portfolio-iso-'));
    temps.push(root);
    const store = createMemberPortfolioMemoryStore(root);

    store.upsertPositionCard('member-a', {
      cardId: 'pos-01',
      ticker: 'NVDA',
      side: 'long',
      quantity: 25,
      thesis: 'AI accelerator demand thesis alpha',
      tags: ['semis', 'core'],
    });
    store.upsertPositionCard('member-b', {
      cardId: 'pos-01',
      ticker: '097950.KO',
      side: 'watch',
      quantity: 10,
      thesis: 'Food and bio margin recovery thesis beta',
      tags: ['food-bio'],
    });

    // Member A sees only its own card.
    const aRecall = store.recallPortfolioCards('member-a', 'NVDA');
    expect(aRecall.map((c) => `${c.ownerMemberId}:${c.ticker}`)).toEqual(['member-a:NVDA']);

    // Member B querying Member A's ticker or thesis keyword gets 0 cards and 0 citations.
    expect(store.recallPortfolioCards('member-b', 'NVDA')).toEqual([]);
    expect(store.citePortfolioCards('member-b', 'NVDA')).toEqual([]);
    expect(store.recallPortfolioCards('member-b', 'alpha')).toEqual([]);
    expect(store.citePortfolioCards('member-b', 'semis')).toEqual([]);

    // Member B sees only its own card.
    const bCitations = store.citePortfolioCards('member-b', '097950.KO');
    expect(bCitations.map((c) => `${c.ownerMemberId}:${c.ticker}`)).toEqual(['member-b:097950.KO']);
  });

  test('delete and purge affect only the requesting member scope even when cardIds match', () => {
    const root = mkdtempSync(join(tmpdir(), 'mkt-portfolio-del-'));
    temps.push(root);
    const store = createMemberPortfolioMemoryStore(root);

    store.upsertPositionCard('member-a', {
      cardId: 'shared-id',
      ticker: 'AAPL',
      side: 'long',
      quantity: 5,
      thesis: 'Member A core holding',
    });
    store.upsertPositionCard('member-b', {
      cardId: 'shared-id',
      ticker: 'MSFT',
      side: 'long',
      quantity: 8,
      thesis: 'Member B core holding',
    });

    expect(store.deleteMemberPortfolioCard('member-a', 'shared-id')).toBe(true);
    expect(store.recallPortfolioCards('member-a')).toEqual([]);
    expect(store.recallPortfolioCards('member-b').map((c) => c.ticker)).toEqual(['MSFT']);

    store.upsertPositionCard('member-a', {
      cardId: 'pos-a2',
      ticker: 'TSM',
      side: 'watch',
      quantity: 12,
      thesis: 'Foundry capacity watch',
    });
    expect(store.purgeMemberPortfolio('member-a')).toBe(1);
    expect(store.recallPortfolioCards('member-a')).toEqual([]);
    expect(store.recallPortfolioCards('member-b').map((c) => c.ticker)).toEqual(['MSFT']);
  });

  test('defense-in-depth rejects path traversal member IDs and filters foreign-owned tampered cards', () => {
    const root = mkdtempSync(join(tmpdir(), 'mkt-portfolio-sec-'));
    temps.push(root);
    const store = createMemberPortfolioMemoryStore(root);

    for (const badId of ['../member-b', 'member/a', '', '   ', '..']) {
      expect(() => store.recallPortfolioCards(badId)).toThrow('invalid memberId');
    }

    store.upsertPositionCard('member-b', {
      cardId: 'pos-b',
      ticker: 'GOOG',
      side: 'long',
      quantity: 3,
      thesis: 'Member B legitimate card',
    });
    const bFile = store.memberStorePath('member-b');
    const raw = JSON.parse(readFileSync(bFile, 'utf8')) as { schema: number; ownerMemberId: string; cards: unknown[] };
    raw.cards.push({
      cardId: 'injected-a',
      ownerMemberId: 'member-a',
      ticker: 'SECRET',
      side: 'long',
      quantity: 99,
      thesis: 'Injected foreign card',
      tags: [],
      updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0)).toISOString(),
    });
    writeFileSync(bFile, JSON.stringify(raw, null, 2), 'utf8');

    expect(store.recallPortfolioCards('member-b', 'SECRET')).toEqual([]);
    expect(store.recallPortfolioCards('member-b').map((c) => c.ticker)).toEqual(['GOOG']);
  });
});
