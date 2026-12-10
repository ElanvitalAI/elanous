// WATCH-PREGATE-RECEIPT-STALE-HOST-FALSE-DONE-4 — per-slug registration of the four contract scenes.
// The scene drivers live in watch-pregate-receipt-stale-3.ts (real exported watch entrypoints only:
// armWaker · evaluateWaker · measurePredicate · defaultWaitProbes · CommitmentLedger · evaluatePregateReceipts).
// This module registers them under the per-slug pack `watch-pregate-receipt-fresh` (SIM-SUPERVISORS-SHARD:
// per-slug pack + expectation shard only — shared indexes are never modified).
import { simWorldScenarios as baseScenarios } from './watch-pregate-receipt-stale-3.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = baseScenarios.map((scene) => ({
  ...scene,
  id: 'SUP-WATCH-PREGATE-RECEIPT-FRESH',
  title: 'Per-slug pack registration: fresh, stale, host-unreachable and synthetic-event pregate receipt scenes stay green',
}));
