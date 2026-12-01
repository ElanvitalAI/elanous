// MKT-MEMBER-PORTFOLIO-MEMORY (0.4.13 P2) — Per-member isolated portfolio memory store.
// Guarantees zero cross-member recall/citation leakage and strictly member-scoped deletion.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

export interface PortfolioPositionCard {
  readonly cardId: string;
  readonly ownerMemberId: string;
  readonly ticker: string;
  readonly side: 'long' | 'short' | 'watch';
  readonly quantity: number;
  readonly thesis: string;
  readonly tags: readonly string[];
  readonly updatedAt: string;
}

export interface UpsertPositionCardInput {
  readonly cardId: string;
  readonly ticker: string;
  readonly side: 'long' | 'short' | 'watch';
  readonly quantity: number;
  readonly thesis: string;
  readonly tags?: readonly string[];
  readonly updatedAt?: string;
}

export interface PortfolioCitation {
  readonly cardId: string;
  readonly ownerMemberId: string;
  readonly ticker: string;
  readonly excerpt: string;
}

export interface MemberPortfolioMemoryStore {
  upsertPositionCard(memberId: string, input: UpsertPositionCardInput): PortfolioPositionCard;
  recallPortfolioCards(memberId: string, query?: string): readonly PortfolioPositionCard[];
  citePortfolioCards(memberId: string, query?: string): readonly PortfolioCitation[];
  deleteMemberPortfolioCard(memberId: string, cardId: string): boolean;
  purgeMemberPortfolio(memberId: string): number;
  memberStorePath(memberId: string): string;
}

const VALID_MEMBER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;

function assertSafeMemberId(raw: string): string {
  const id = raw.trim();
  if (!VALID_MEMBER_ID.test(id)) {
    throw new Error(`invalid memberId (must match ${VALID_MEMBER_ID.source}): ${raw}`);
  }
  return id;
}

function memberFilePath(baseDir: string, memberId: string): string {
  const safeId = assertSafeMemberId(memberId);
  const root = resolve(baseDir, 'members');
  const dir = resolve(root, safeId);
  if (dir !== root && !dir.startsWith(`${root}${sep}`)) {
    throw new Error(`member path escapes store root: ${memberId}`);
  }
  return join(dir, 'portfolio-cards.json');
}

function readMemberCards(filePath: string, expectedMemberId: string): PortfolioPositionCard[] {
  if (!existsSync(filePath)) return [];
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { cards?: unknown };
  if (!parsed || !Array.isArray(parsed.cards)) return [];
  // Defense-in-depth: never surface any record whose ownerMemberId does not match the caller's scope.
  return (parsed.cards as PortfolioPositionCard[]).filter(
    (card) => card && typeof card === 'object' && card.ownerMemberId === expectedMemberId,
  );
}

function writeMemberCards(filePath: string, memberId: string, cards: readonly PortfolioPositionCard[]): void {
  mkdirSync(join(filePath, '..'), { recursive: true });
  writeFileSync(
    filePath,
    `${JSON.stringify({ schema: 1, ownerMemberId: memberId, cards }, null, 2)}\n`,
    'utf8',
  );
}

function matchesQuery(card: PortfolioPositionCard, query: string | undefined): boolean {
  const q = query?.trim().toLowerCase();
  if (!q) return true;
  const tokens = q.split(/\s+/u).filter(Boolean);
  const haystack = [card.ticker, card.cardId, card.side, card.thesis, ...card.tags].join(' ').toLowerCase();
  return tokens.some((tok) => haystack.includes(tok));
}

/** Create a strictly per-member isolated portfolio memory store rooted at `baseDir`. */
export function createMemberPortfolioMemoryStore(baseDir: string): MemberPortfolioMemoryStore {
  return {
    memberStorePath(memberId: string): string {
      return memberFilePath(baseDir, memberId);
    },

    upsertPositionCard(memberId: string, input: UpsertPositionCardInput): PortfolioPositionCard {
      const safeId = assertSafeMemberId(memberId);
      const filePath = memberFilePath(baseDir, safeId);
      const existing = readMemberCards(filePath, safeId);
      const card: PortfolioPositionCard = {
        cardId: input.cardId.trim(),
        ownerMemberId: safeId,
        ticker: input.ticker.trim().toUpperCase(),
        side: input.side,
        quantity: input.quantity,
        thesis: input.thesis.trim(),
        tags: [...(input.tags ?? [])].map((t) => t.trim()).filter(Boolean),
        updatedAt: input.updatedAt ?? new Date().toISOString(),
      };
      const next = [...existing.filter((c) => c.cardId !== card.cardId), card].sort((a, b) => a.cardId.localeCompare(b.cardId));
      writeMemberCards(filePath, safeId, next);
      return card;
    },

    recallPortfolioCards(memberId: string, query?: string): readonly PortfolioPositionCard[] {
      const safeId = assertSafeMemberId(memberId);
      const filePath = memberFilePath(baseDir, safeId);
      return readMemberCards(filePath, safeId).filter((card) => matchesQuery(card, query));
    },

    citePortfolioCards(memberId: string, query?: string): readonly PortfolioCitation[] {
      const recalled = this.recallPortfolioCards(memberId, query);
      return recalled.map((card) => ({
        cardId: card.cardId,
        ownerMemberId: card.ownerMemberId,
        ticker: card.ticker,
        excerpt: `${card.ticker} (${card.side} x${card.quantity}): ${card.thesis}`,
      }));
    },

    deleteMemberPortfolioCard(memberId: string, cardId: string): boolean {
      const safeId = assertSafeMemberId(memberId);
      const filePath = memberFilePath(baseDir, safeId);
      const existing = readMemberCards(filePath, safeId);
      const next = existing.filter((c) => c.cardId !== cardId.trim());
      if (next.length === existing.length) return false;
      writeMemberCards(filePath, safeId, next);
      return true;
    },

    purgeMemberPortfolio(memberId: string): number {
      const safeId = assertSafeMemberId(memberId);
      const filePath = memberFilePath(baseDir, safeId);
      const existing = readMemberCards(filePath, safeId);
      const dir = join(filePath, '..');
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
      return existing.length;
    },
  };
}
