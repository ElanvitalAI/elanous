// CONTEXT-MEMORY-UPGRADE sim scenes under bun test (seeds 1–5 × legacy/graph engine labels) + reversion proofs + E4 receipt.
// Expected values are independent literals (rule 11).
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetSeatBootCacheForTest } from '../../../seat/seat-boot-preamble.js';
import { runContextMemoryUpgradeEval, seededMemoryCardsIntact, type ContextMemoryUpgradeReceipt } from '../../../seat-memory/context-memory-upgrade-eval.js';
import { resetSeatMemoryRecallForTest, saveSeatMemory, seatMemoryDir, type SeatMemoryEntry } from '../../../seat-memory/seat-memory.js';
import { crownTurnTail, seatMemoryRecallText } from '../../../seat-memory/seat-memory-layers.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './context-memory-upgrade.js';

setDefaultTimeout(120_000);
const dirs: string[] = [];
afterEach(() => {
  resetSeatBootCacheForTest();
  resetSeatMemoryRecallForTest();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

test('seeded cards retain identity and content while writeback adds a card', () => {
  const seed: SeatMemoryEntry = { name: 'seed', file: 'seed.md', type: 'feedback', description: 'original rule', body: 'keep this correction', links: [], pinned: true };
  const added: SeatMemoryEntry = { ...seed, name: 'writeback', file: 'writeback.md' };
  expect(seededMemoryCardsIntact([seed], [seed, added])).toBe(true);
  expect(seededMemoryCardsIntact([seed], [])).toBe(false);
  expect(seededMemoryCardsIntact([seed], [added])).toBe(false);
  for (const changed of [
    { ...seed, body: 'lost correction' },
    { ...seed, description: 'changed rule' },
    { ...seed, file: 'replaced.md' },
    { ...seed, pinned: false },
  ]) expect(seededMemoryCardsIntact([seed], [changed, added])).toBe(false);
});

test('the scene list is literal', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual([
    'CONTEXT-MEMORY-UPGRADE-CONTINUITY',
    'CONTEXT-MEMORY-UPGRADE-OP-EVAL-5',
    'CONTEXT-MEMORY-UPGRADE-FAULTS',
  ]);
});

for (const scene of simWorldScenarios) {
  test(`${scene.id} · seeds 1–5 × legacy/graph green`, async () => {
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const universeRoot = mkdtempSync(join(tmpdir(), `sim-cmu-${scene.id}-`));
        dirs.push(universeRoot);
        const ctx = {
          world: 'memory', scenarioId: scene.id, seed, engine, universeRoot,
          recorder: { event: () => {} },
          random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
          device: () => { throw new Error('no device'); },
        } as unknown as SimWorldScenarioContext;
        const r = await scene.run(ctx);
        out.push(`${engine}:${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
      }
    }
    expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
  });
}

describe('reversion proofs and E4 receipt', () => {
  test('mid-session model switch re-delivers recalled feedback card when modelKey changes (and skips without modelKey)', () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-cmu-model-switch-'));
    dirs.push(root);
    const opCwd = join(root, 'hq', 'seats', 'OP');
    mkdirSync(opCwd, { recursive: true });
    const base = join(root, 'mem-base');
    const dir = seatMemoryDir('OP', base);
    const deps = { seatMemoryRoot: base, home: join(root, 'home'), env: {} as NodeJS.ProcessEnv };
    saveSeatMemory({
      name: 'feedback-shadow-mode-forbidden',
      description: '어제 교정: 그림자 모드 금지 · 실행 후 실측 영수 필수',
      type: 'feedback',
      body: '어제 교정: shadow 모드로 우회하지 말고 실측 영수로 검증한다.',
    }, dir, 'OP', { origin: 'sim.reversion', now: new Date('2026-11-30T05:00:00.000Z') });

    const query = '어제 교정 그림자 모드 금지 확인';
    // Same modelKey on same sessionId → second turn dedups (already-shown)
    const firstSame = seatMemoryRecallText({ cwd: opCwd, userText: query, sessionId: 'sess-1', modelKey: 'sim-provider-a:sim-model-alpha' }, deps);
    const secondSame = seatMemoryRecallText({ cwd: opCwd, userText: query, sessionId: 'sess-1', modelKey: 'sim-provider-a:sim-model-alpha' }, deps);
    // Switching modelKey on the SAME sessionId → fresh recall delivered to the new model
    const afterSwitch = seatMemoryRecallText({ cwd: opCwd, userText: query, sessionId: 'sess-1', modelKey: 'sim-provider-b:sim-model-beta' }, deps);
    expect(firstSame).toContain('### feedback-shadow-mode-forbidden [feedback]');
    expect(secondSame).toBeNull();
    expect(afterSwitch).toContain('### feedback-shadow-mode-forbidden [feedback]');
  });

  test('crownTurnTail excludes crown cards superseded via body supersedes: marker', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sim-cmu-supersede-'));
    dirs.push(dir);
    const now = new Date('2026-11-30T05:00:00.000Z');
    saveSeatMemory({
      name: 'crown-1128-stock-start-old',
      description: '주식 시작일 12-07 구 기준 · 만료 2099-01-01T00:00:00.000Z',
      type: 'feedback',
      body: '구 기준 12-07',
    }, dir, 'OP', { origin: 'sim.supersede', now, meta: { kind: '교정', scope: 'seat', sourceEventId: 'decision:crown-1128-stock-start-old', reason: 'sim directive' } });
    saveSeatMemory({
      name: 'crown-1128-stock-start-latest',
      description: '주식 시작일 12-12 최신 기준 · 만료 2099-01-01T00:00:00.000Z',
      type: 'feedback',
      body: '최신 기준 12-12\nsupersedes: crown-1128-stock-start-old',
    }, dir, 'OP', { origin: 'sim.supersede', now, meta: { kind: '교정', scope: 'seat', sourceEventId: 'decision:crown-1128-stock-start-latest', reason: 'sim directive' } });

    const tail = crownTurnTail(
      { seat: 'OP', dir, nowMs: now.getTime(), snapshot: null },
      { prefix: 'crown-', turnMaxCards: 15, turnMaxChars: 1500, turnCardChars: 70, updateMaxChars: 1500 },
    )!;
    expect(tail.cards).toEqual(['crown-1128-stock-start-latest']);
    expect(tail.text).not.toContain('crown-1128-stock-start-old');
  });

  test('emits verifiable E4 receipt with proactive >= 4/5, inference >= 4/5, repeats 0, memoryLoss false, all faults passed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-cmu-receipt-'));
    dirs.push(root);
    const receiptPath = process.env.E4_RECEIPT || join(root, 'context-memory-upgrade-e4-receipt.json');
    const receipt = await runContextMemoryUpgradeEval({
      universeRoot: join(root, 'u'),
      seed: 1,
      engine: 'graph',
      receiptPath,
    });
    expect(existsSync(receiptPath)).toBe(true);
    const parsed = JSON.parse(readFileSync(receiptPath, 'utf8')) as ContextMemoryUpgradeReceipt;
    expect(parsed.cell).toBe('CONTEXT-MEMORY-UPGRADE');
    expect(parsed.verdict).toBe('PASS');
    expect(parsed.memoryLoss).toBe(false);
    expect(parsed.correctionRepeats).toBe(0);
    expect(parsed.topBlockerAnswered).toBe(true);
    expect(parsed.opEval).toEqual({ proactive: 5, inference: 5, total: 5, passThreshold: 4 });
    expect(parsed.failurePaths.map((f) => [f.path, f.passed])).toEqual([
      ['memory-read-fail', true],
      ['memory-write-fail', true],
      ['restart-continuity', true],
      ['concurrent-and-boundary', true],
    ]);
    expect(receipt).toEqual(parsed);
  });
});
