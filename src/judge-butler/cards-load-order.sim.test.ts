import { beforeAll, describe, expect, test } from 'bun:test';
// JUDGE-BUTLER-CIRC-IMPORT-MAIN regression guard — load-order independence of cards' green rules.
//
// Cycle on un-fixed main: cards.ts:6 → land-graph/pr-binding.ts:13 →
// land-graph/cell-link.ts:18 → release-loop/landed-but-yellow → … → cards —
// cards' module body gets re-entered mid-init and throws TDZ. Deterministic
// probes on un-fixed main 91c505bd throw in both adverse entry orders:
//   pr-binding first → "Cannot access 'PR_BINDING_POLICY' before initialization" (the historical joint-run trigger)
//   cards first      → "Cannot access 'cardsDir' before initialization"
// The fix cut the cycle edge (lazy require of landed-but-yellow at cell-link's
// single call site), so every order initializes cleanly. Dynamic import keeps
// the entry order inside each describe's beforeAll (not the test body — a
// test-body `await import('./repo-module.js')` trips TEST-INTERFERENCE-RATCHET's
// body-dynamic-import form; beforeAll is the ratchet's own prescribed escape,
// same timing relative to module-cache order as the test body would have had).
// Order B runs first because it is the historical trigger — a re-introduced
// static cell-link → landed-but-yellow import turns this file red again.

describe('order B (historical joint-run trigger): pr-binding body first', () => {
  let cards: typeof import('./cards.js');
  beforeAll(async () => {
    await import('../land-graph/pr-binding.js');
    cards = await import('./cards.js');
  });

  test('DEFAULT_GREEN_RULES fully defined', () => {
    expect(Array.isArray(cards.DEFAULT_GREEN_RULES.prBinding)).toBe(true);
    // 출처: #41567 — 기본 규칙이 비지 않았는지 확인(하한 0 = «존재» 판정 · NUMGUARD)
    expect(cards.DEFAULT_GREEN_RULES.prBinding.length).toBeGreaterThan(0);
    // 출처: #41567 — 기본 규칙이 비지 않았는지 확인(하한 0 = «존재» 판정 · NUMGUARD)
    expect(cards.DEFAULT_GREEN_RULES.prMetaFetchPerTick).toBeGreaterThan(0);
  });
});

describe('order A: cards body first', () => {
  let cards: typeof import('./cards.js');
  beforeAll(async () => {
    cards = await import('./cards.js');
  });

  test('DEFAULT_GREEN_RULES fully defined', () => {
    expect(Array.isArray(cards.DEFAULT_GREEN_RULES.prBinding)).toBe(true);
    // 출처: #41567 — 기본 규칙이 비지 않았는지 확인(하한 0 = «존재» 판정 · NUMGUARD)
    expect(cards.DEFAULT_GREEN_RULES.prBinding.length).toBeGreaterThan(0);
    // 출처: #41567 — 기본 규칙이 비지 않았는지 확인(하한 0 = «존재» 판정 · NUMGUARD)
    expect(cards.DEFAULT_GREEN_RULES.prMetaFetchPerTick).toBeGreaterThan(0);
  });
});
