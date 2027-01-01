// LLM-CATALOG-LITERALS ratchet (LLM-CATALOG-ONE · CEO 12-03 05:5x) — scanner literals + the tree may not grow over the frozen baseline.
// Runs on every land through the ratchet preflight (scripts/ratchets/*.test.ts).
import { describe, expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(120_000);
import { BASELINE_PATH, countSource, EXEMPT_FILES, growth, readBaseline, scanRepo, shrink, total } from './llm-catalog-literals';

let treeScan: Record<string, number> | undefined;
const scanTreeOnce = (): Record<string, number> => treeScan ??= scanRepo();

describe('llm-catalog-literals scanner', () => {
  test('counts a model id, one per line', () => {
    expect(countSource(`const M = 'claude-haiku-4-5';`)).toBe(1);
    expect(countSource(`  terra:  { provider: openai-codex, model: gpt-6.1-terra }`)).toBe(1);
    expect(countSource(`model: 'openrouter/z-ai/glm-5.3'`)).toBe(1);
    expect(countSource(`x('gpt-5.6-sol')`)).toBe(1);
    expect(countSource(`a = 'google/gemini-4-hydrogen'\nb = 'grok-4.7'`)).toBe(2);
    expect(countSource(`const two = ['gpt-6-luna', 'gpt-6-astra'];`)).toBe(1);
    expect(countSource(`foo(); // gpt-6.1-sol`)).toBe(1);   // a trailing comment on a code line still counts
  });

  test('ignores comment lines and names that are not model ids', () => {
    expect(countSource(`// gpt-6.1-terra was the old default`)).toBe(0);
    expect(countSource(` * claude-opus-4-8 retired`)).toBe(0);
    expect(countSource(`# or-neon ran google/gemini-4-hydrogen`)).toBe(0);
    expect(countSource(`  or-hydrogen: { route: or-hydrogen }`)).toBe(0);
    expect(countSource(`catalogModelId('claude.flagship')`)).toBe(0);
    expect(countSource(`const g = 'gpt-6.1x-sol';`)).toBe(0);
  });

  test('growth and shrink are per file', () => {
    expect(growth({ 'src/a.ts': 2, 'src/new.ts': 1 }, { 'src/a.ts': 2 })).toEqual(['src/new.ts 1 > 0']);
    expect(growth({ 'src/a.ts': 3 }, { 'src/a.ts': 2 })).toEqual(['src/a.ts 3 > 2']);
    expect(growth({ 'src/a.ts': 1 }, { 'src/a.ts': 2 })).toEqual([]);
    expect(shrink({ 'src/a.ts': 1, 'src/new.ts': 4 }, { 'src/a.ts': 2, 'src/gone.ts': 1 })).toEqual({ 'src/a.ts': 1 });
  });

  test('only the catalog is exempt', () => {
    expect([...EXEMPT_FILES]).toEqual(['graphs/policies/llm/catalog.yaml']);
  });
});

describe('llm-catalog-literals tree', () => {
  test('tree checks reuse one immutable scan', () => {
    const first = scanTreeOnce();
    const second = scanTreeOnce();
    expect(second).toBe(first);
  });

  test('no file carries more model-id lines than the frozen baseline', () => {
    const now = scanTreeOnce();
    const base = readBaseline(BASELINE_PATH);
    expect(base.schema).toBe(1);
    expect(growth(now, base.counts)).toEqual([]);
    expect(total(now)).toBeLessThanOrEqual(total(base.counts));
  }, 120_000);

  test('the baseline itself never grows past the LLM-CATALOG-ONE snapshot (223 lines ⊕ 1 for #42144 sol-default)', () => {
    expect(total(readBaseline(BASELINE_PATH).counts)).toBeLessThanOrEqual(224); // 출처: #42147 LLM-CATALOG-ONE scan 12-03 (origin/main 257 → 223) + 1 for #42144 sol-default
  });

  test('the files this PR moved onto the catalog stay at zero', () => {
    const now = scanTreeOnce();
    for (const f of ['graphs/policies/llm/hands.yaml', 'src/anthropic/models.ts', 'src/autopilot/mission-engine.ts', 'src/autopilot/mission-se-bridge.ts',
      'src/llm/mission-router.ts', 'src/llm/model-defaults.ts', 'src/seat/model-by-difficulty.ts', 'src/self-dev/role-provider-chain.ts']) {
      expect([f, now[f] ?? 0]).toEqual([f, 0]);
    }
  }, 120_000);
});
