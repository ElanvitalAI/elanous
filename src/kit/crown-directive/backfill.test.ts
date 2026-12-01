import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadCrownDirectivePolicy,
  measureSeatMemoryGaps,
  runCrownMemoryBackfill,
  type BackfillSourcesInput,
} from './index.js';
import {
  findSeatMemory,
  listSeatMemories,
  pinSeatMemory,
  readSeatMemoryIndex,
  saveSeatMemory,
  seatMemoryDir,
} from '../../seat-memory/seat-memory.js';

const tempRoots: string[] = [];
afterEach(() => {
  for (const r of tempRoots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const utc = (day: number, hour: number, mm: number): Date => new Date(Date.UTC(2026, 11, day, hour, mm, 0));

function buildFixtureSources(baseDay: number): BackfillSourcesInput {
  const activeUntil = utc(baseDay + 20, 0, 0).toISOString();
  const expiredUntil = utc(baseDay - 2, 0, 0).toISOString();
  return {
    contextBus: [
      {
        sourceRef: 'bus:decision:land-policy-1',
        slug: 'landing-policy-diff',
        quote: 'Receipt validity follows own PR diff and rehearsal absorbs full gate',
        scope: 'landing policy diff receipt',
        recordedAt: utc(baseDay - 1, 9, 0).toISOString(),
        targetSeats: ['OP', 'TC', 'UX', 'MK'],
        expiresAt: activeUntil,
        pinCandidate: true,
        recallQuery: 'landing policy diff receipt rehearsal',
      },
      {
        sourceRef: 'bus:handoff:two-pillars-2',
        slug: 'two-pillars-kits-ledger',
        quote: 'Shared kits and durable ledgers drive every loop without scattered scripts',
        scope: 'two pillars kits ledger',
        recordedAt: utc(baseDay - 1, 10, 0).toISOString(),
        targetSeats: ['OP', 'TC'],
        expiresAt: activeUntil,
        pinCandidate: true,
        recallQuery: 'two pillars kits ledger loop',
      },
      {
        sourceRef: 'bus:commitment:old-billing-superseded',
        slug: 'old-billing-rule',
        quote: 'Old rule replaced before backfill finishes',
        scope: 'old billing superseded',
        recordedAt: utc(baseDay - 2, 5, 0).toISOString(),
        targetSeats: ['OP'],
        expiresAt: activeUntil,
        pinCandidate: true,
      },
    ],
    crownBus: [
      {
        sourceRef: 'crown-bus:utterance:memory-write-3',
        slug: 'memory-write-important',
        quote: 'Record important directives voluntarily into seat memory and verify recall',
        scope: 'memory write important recall',
        recordedAt: utc(baseDay - 1, 11, 0).toISOString(),
        targetSeats: ['ALL'],
        expiresAt: activeUntil,
        pinCandidate: true,
        recallQuery: 'memory write important recall',
      },
      {
        sourceRef: 'crown-bus:utterance:duplicate-of-existing',
        slug: 'duplicate-existing-op',
        quote: 'Already remembered directive in OP seat store',
        scope: 'existing op rule',
        recordedAt: utc(baseDay - 1, 12, 0).toISOString(),
        targetSeats: ['OP'],
        expiresAt: activeUntil,
        pinCandidate: true,
      },
      {
        sourceRef: 'crown-bus:utterance:expired-4',
        slug: 'expired-directive-note',
        quote: 'Temporary expired notice before window',
        scope: 'expired notice',
        recordedAt: utc(baseDay - 4, 3, 0).toISOString(),
        targetSeats: ['OP'],
        expiresAt: expiredUntil,
        pinCandidate: true,
      },
    ],
    crownDirectiveMail: [
      {
        sourceRef: 'mail:crown:billing-update-5',
        slug: 'account-policy-update',
        quote: 'Use policy YAML for account rotation and supersede legacy billing card',
        scope: 'account policy yaml rotation',
        recordedAt: utc(baseDay - 1, 13, 0).toISOString(),
        targetSeats: ['OP'],
        expiresAt: activeUntil,
        pinCandidate: true,
        supersedes: ['legacy-billing-card', 'old-billing-rule'],
        recallQuery: 'account policy yaml rotation billing',
      },
      {
        sourceRef: 'mail:crown:rail-cadence-6',
        slug: 'rail-cadence-on-demand',
        quote: 'Run scheduled rail cadence every two hours and on demand when policy changes',
        scope: 'rail cadence on demand',
        recordedAt: utc(baseDay - 1, 14, 0).toISOString(),
        targetSeats: ['OP'],
        expiresAt: activeUntil,
        pinCandidate: false,
        recallQuery: 'rail cadence on demand policy',
      },
    ],
    claudeOpMemory: [
      {
        sourceRef: 'claude-memory:guardian-duties-7',
        slug: 'guardian-maintenance-duties',
        quote: 'Guardian owns host health, metering, and rotating maintenance windows',
        scope: 'guardian maintenance duties',
        recordedAt: utc(baseDay - 1, 15, 0).toISOString(),
        targetSeats: ['OP'],
        expiresAt: activeUntil,
        pinCandidate: true,
        recallQuery: 'guardian maintenance duties metering',
      },
    ],
  };
}

describe('MEMORY-BACKFILL-CROWN — gap measurement, 4-source dedup/supersede/pin, 5/5 recall & ledger', () => {
  test('measures OP/TC/UX/MK gaps, deduplicates, marks superseded, pins active only, passes 5/5 isolated recall, and writes MEMORY-BACKFILL.md', () => {
    const root = mkdtempSync(join(tmpdir(), 'crown-backfill-'));
    tempRoots.push(root);
    const stateRoot = join(root, 'state');
    const memoryBase = join(stateRoot, 'elanous', 'memory');
    const now = utc(5, 12, 0);

    // Seed pre-existing cards across OP, TC, UX, MK with known mtimes to verify gap measurement.
    const seedCard = (seat: string, name: string, body: string, mtime: Date, pin = false) => {
      const dir = seatMemoryDir(seat, memoryBase);
      mkdirSync(dir, { recursive: true });
      const res = saveSeatMemory({ name, description: `${seat} seed ${name}`, type: 'feedback', body }, dir, seat, { origin: 'seed', now: mtime });
      expect(res.ok).toBe(true);
      if (pin) pinSeatMemory(name, dir);
      const saved = findSeatMemory(dir, name)!;
      utimesSync(join(dir, saved.file), mtime, mtime);
    };

    seedCard('OP', 'existing-op-card', '원문: «Already remembered directive in OP seat store»', utc(3, 10, 0));
    seedCard('OP', 'legacy-billing-card', '원문: «Legacy billing prohibition before policy YAML»', utc(3, 11, 0), true);
    seedCard('TC', 'tc-last-card', 'TC gap seed', utc(3, 8, 0));
    seedCard('UX', 'ux-last-card', 'UX gap seed', utc(2, 14, 0));
    seedCard('MK', 'mk-last-card', 'MK gap seed', utc(1, 11, 0));

    const preGaps = measureSeatMemoryGaps({ memoryBase, nowMs: now.getTime() });
    expect(preGaps.map((g) => `${g.seat}:${g.cardCount}:${g.lastCardName}`)).toEqual([
      'OP:2:legacy-billing-card',
      'TC:1:tc-last-card',
      'UX:1:ux-last-card',
      'MK:1:mk-last-card',
    ]);

    const ledgerPath = join(root, 'seat-state', 'OP', 'evidence', '20261205', 'MEMORY-BACKFILL.md');
    const result = runCrownMemoryBackfill({
      stateRoot,
      memoryBase,
      sources: buildFixtureSources(5),
      now,
      policy: loadCrownDirectivePolicy(),
      ledgerPath,
      sampleSize: 5,
      seed: 1128,
    });

    // Source accounting covers all 4 sources.
    expect(result.sourceCounts).toEqual({
      'context-bus': 3,
      'crown-bus': 3,
      'crown-directive-mail': 2,
      'claude-op-memory': 1,
    });

    // 6 active non-duplicate non-superseded cards recorded; 1 duplicate, 1 superseded candidate, 1 expired skipped.
    expect(result.recordedNames).toHaveLength(6);
    expect(result.plan.duplicates).toHaveLength(1);
    expect(result.plan.supersededCandidates).toHaveLength(1);
    expect(result.plan.expiredCandidates).toHaveLength(1);

    // Only pinCandidate !== false active cards are pinned (5 pinned, 1 unpinned).
    expect(result.pinnedNames).toHaveLength(5);
    expect(result.recordedNames.some((n) => n.includes('rail-cadence-on-demand'))).toBe(true);
    expect(result.pinnedNames.some((n) => n.includes('rail-cadence-on-demand'))).toBe(false);

    // Existing legacy-billing-card marked superseded («대체됨»), unpinned, removed from active index.
    expect(result.supersededExistingNames).toEqual(['legacy-billing-card']);
    const opDir = seatMemoryDir('OP', memoryBase);
    const oldBilling = findSeatMemory(opDir, 'legacy-billing-card')!;
    expect(oldBilling.description).toContain('대체됨');
    expect(oldBilling.pinned).toBeFalsy();
    expect(oldBilling.triage?.supersededBy).toContain('account-policy-update');
    expect(readSeatMemoryIndex(opDir)).not.toContain('legacy-billing-card.md');

    // All-seat cards promoted to _common.
    expect(result.promotedToCommonNames).toHaveLength(2);

    // Isolated test-universe 5/5 recall check passes with 0 superseded leaks.
    expect(result.recall.sampled).toBe(5);
    expect(result.recall.hits).toBe(5);
    expect(result.recall.supersededLeakCount).toBe(0);
    expect(result.recall.passed).toBe(true);

    // Ledger file written with all required sections.
    expect(existsSync(ledgerPath)).toBe(true);
    const ledger = readFileSync(ledgerPath, 'utf8');
    expect(ledger).toContain('## 1. 공백 구간 실측 (OP · TC · UX · MK)');
    expect(ledger).toContain('## 3. 후보 표 (원문 · 시각 · 출처 · 대상 자리 · 상태)');
    expect(ledger).toContain('대체됨');
    expect(ledger).toContain('5/5 (PASS');

    // Idempotent second run writes 0 duplicates and leaves OP store count unchanged.
    const countBefore = listSeatMemories(opDir).length;
    const second = runCrownMemoryBackfill({
      stateRoot,
      memoryBase,
      sources: buildFixtureSources(5),
      now,
      policy: loadCrownDirectivePolicy(),
    });
    expect(second.recordedNames).toEqual([]);
    expect(second.supersededExistingNames).toEqual([]);
    expect(listSeatMemories(opDir)).toHaveLength(countBefore);
  });
});
