import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../ux-sim/in-process-cli.js';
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

    // Idempotent second run (simulating process restart) writes 0 duplicates and compares against existing store.
    const countBefore = listSeatMemories(opDir).length;
    const restartLedgerPath = join(root, 'seat-state', 'OP', 'evidence', '20261205', 'MEMORY-BACKFILL-RERUN.md');
    const second = runCrownMemoryBackfill({
      stateRoot,
      memoryBase,
      sources: buildFixtureSources(5),
      now,
      policy: loadCrownDirectivePolicy(),
      ledgerPath: restartLedgerPath,
    });
    expect(second.recordedNames).toEqual([]);
    expect(second.supersededExistingNames).toEqual([]);
    expect(second.rerunComparison).toEqual({
      existingBefore: countBefore,
      duplicateSkipped: 7,
      newRecorded: 0,
      existingAfter: countBefore,
      zeroDuplicates: true,
    });
    expect(readFileSync(restartLedgerPath, 'utf8')).toContain('## 8. 재실행 및 기존 카드 대조');
    expect(listSeatMemories(opDir)).toHaveLength(countBefore);
  });

  test('failure path 1: source read failure marks unread source in ledger while healthy sources continue', () => {
    const root = mkdtempSync(join(tmpdir(), 'crown-backfill-read-fail-'));
    tempRoots.push(root);
    const stateRoot = join(root, 'state');
    const ledgerPath = join(root, 'MEMORY-BACKFILL.md');
    const baseSources = buildFixtureSources(5);

    const res = runCrownMemoryBackfill({
      stateRoot,
      sources: {
        contextBus: baseSources.contextBus,
        crownDirectiveMail: baseSources.crownDirectiveMail,
        claudeOpMemory: baseSources.claudeOpMemory,
      },
      sourceReaders: {
        'crown-bus': () => {
          throw new Error('crown-bus.jsonl permission denied');
        },
      },
      now: utc(5, 12, 0),
      policy: loadCrownDirectivePolicy(),
      ledgerPath,
    });

    expect(res.unreadSources).toEqual([
      { sourceKind: 'crown-bus', sourceRef: 'crown-bus', error: 'crown-bus.jsonl permission denied' },
    ]);
    expect(res.sourceCounts['crown-bus']).toBe(0);
    expect(res.recordedNames).toHaveLength(5);
    const ledger = readFileSync(ledgerPath, 'utf8');
    expect(ledger).toContain('## 6. 미열람 출처 및 원천 읽기 실패');
    expect(ledger).toContain('미열람');
    expect(ledger).toContain('crown-bus.jsonl permission denied');
  });

  test('failure path 2: card write failure is recorded in ledger, excluded from success count, and retried cleanly', () => {
    const root = mkdtempSync(join(tmpdir(), 'crown-backfill-write-fail-'));
    tempRoots.push(root);
    const stateRoot = join(root, 'state');
    const memoryBase = join(stateRoot, 'elanous', 'memory');
    const ledgerPath = join(root, 'MEMORY-BACKFILL.md');
    const failCardNeedle = 'rail-cadence-on-demand';

    const first = runCrownMemoryBackfill({
      stateRoot,
      memoryBase,
      sources: buildFixtureSources(5),
      now: utc(5, 12, 0),
      policy: loadCrownDirectivePolicy(),
      ledgerPath,
      writeCard(input, dir, seat, gate) {
        if (input.name.includes(failCardNeedle)) {
          return { ok: false, error: 'disk-readonly-injected' };
        }
        return saveSeatMemory(input, dir, seat, gate);
      },
    });

    expect(first.failedWrites).toHaveLength(1);
    expect(first.failedWrites[0]!.cardName).toContain(failCardNeedle);
    expect(first.failedWrites[0]!.error).toBe('disk-readonly-injected');
    expect(first.recordedNames.some((n) => n.includes(failCardNeedle))).toBe(false);
    expect(first.recordedNames).toHaveLength(6);

    const ledger = readFileSync(ledgerPath, 'utf8');
    expect(ledger).toContain('쓰기 실패 (disk-readonly-injected)');
    expect(ledger).toContain('## 7. 쓰기 실패 후보 (성공 미집계)');
    expect(ledger).toContain('- OP 신규 기록: 6건');
    expect(ledger).toContain('- 쓰기 실패(성공 미집계): 1건');

    // Retry without write fault records ONLY the previously failed card (zero duplicates).
    const retry = runCrownMemoryBackfill({
      stateRoot,
      memoryBase,
      sources: buildFixtureSources(5),
      now: utc(5, 12, 0),
      policy: loadCrownDirectivePolicy(),
    });
    expect(retry.failedWrites).toEqual([]);
    expect(retry.recordedNames).toHaveLength(1);
    expect(retry.recordedNames[0]).toContain(failCardNeedle);
  });

  test('CLI memory-backfill --seat eln-OP --universe test runs end-to-end and supports fault flags in test universe', async () => {
    const root = mkdtempSync(join(tmpdir(), 'crown-backfill-cli-'));
    tempRoots.push(root);
    const stateDir = join(root, 'cli-state');
    const sourcesFile = join(root, 'sources.json');
    const nowSources = buildFixtureSources(5);
    writeFileSync(sourcesFile, JSON.stringify({
      contextBus: nowSources.contextBus,
      crownBus: (nowSources.crownBus ?? []).map((item) =>
        item.slug === 'expired-directive-note'
          ? { ...item, expiresAt: '2020-01-01T00:00:00.000Z' }
          : item,
      ),
      crownDirectiveMail: nowSources.crownDirectiveMail,
      claudeOpMemory: nowSources.claudeOpMemory,
    }), 'utf8');

    const okRun = await simCli([
      'memory-backfill',
      '--seat', 'eln-OP',
      '--universe', 'test',
      '--state-root', stateDir,
      '--sources', sourcesFile,
      '--json',
    ], {
      allowPaths: [['memory-backfill']],
      stateRoot: stateDir,
    });
    expect(okRun.exitCode).toBe(0);
    const parsed = JSON.parse(okRun.stdout) as {
      universe: string;
      seat: string;
      recordedNames: string[];
      ledgerPath: string;
      unreadSources: unknown[];
      failedWrites: unknown[];
    };
    expect(parsed.universe).toBe('test');
    expect(parsed.seat).toBe('OP');
    expect(parsed.recordedNames).toHaveLength(7);
    expect(parsed.unreadSources).toEqual([]);
    expect(parsed.failedWrites).toEqual([]);
    expect(existsSync(parsed.ledgerPath)).toBe(true);

    const faultStateDir = join(root, 'cli-fault-state');
    const faultRun = await simCli([
      'memory', 'backfill',
      '--seat', 'eln-OP',
      '--universe', 'test',
      '--state-root', faultStateDir,
      '--sources', sourcesFile,
      '--fail-source', 'crown-bus',
      '--fail-write',
      '--json',
    ], {
      allowPaths: [['memory', 'backfill']],
      stateRoot: faultStateDir,
    });
    expect(faultRun.exitCode).toBe(0);
    const faultParsed = JSON.parse(faultRun.stdout) as {
      recordedNames: string[];
      unreadSources: { sourceKind: string }[];
      failedWrites: unknown[];
      ledgerMarkdown: string;
    };
    expect(faultParsed.recordedNames).toEqual([]);
    expect(faultParsed.unreadSources.some((u) => u.sourceKind === 'crown-bus')).toBe(true);
    expect(faultParsed.failedWrites.length).not.toBe(0);
    expect(faultParsed.ledgerMarkdown).toContain('미열람');
    expect(faultParsed.ledgerMarkdown).toContain('쓰기 실패');
  });
});
