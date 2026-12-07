import { expect, test } from 'bun:test';
import { BrainDoor, type StatusRow } from '../kit/brain-door/live.js';
import { loadReviewMixPolicy } from '../kit/review-mix/index.js';

test('the brain door rotates among accounts evidenced on the execution host', () => {
  const now = Date.parse('2026-12-07T10:00:00Z');
  const wildcard: StatusRow = {
    host: 'remote', provider: 'codex', account: '*', factAccount: '*',
    signedIn: true, signinAt: new Date(now).toISOString(), lastOkAt: null, lastFail: null,
    hold: null, usedPercent: null, capPercent: null, resetsAt: null, leftUsd: null,
    pace: null, cost: 'subscription',
  };
  const door = new BrainDoor({
    ledgerPath: '/dev/null', now: () => now, gradeSteps: () => [], append: () => {},
    buildFacts: () => ({
      usage: [], caps: {}, defaultCapPct: 100,
      pace: { 'codex:third': { state: 'cold', endMs: null } }, routerUses: {}, routerRoutes: {},
    }),
  });
  const route = loadReviewMixPolicy().reviewers.terra.engine;
  const third = { ...wildcard, account: 'third', factAccount: 'third' };
  expect(door.forHostRoute('remote', route, [wildcard, { ...third, host: 'other' }])).toMatchObject({ ok: true, account: 'default' });
  expect(door.forHostRoute('remote', route, [wildcard, third])).toMatchObject({ ok: true, account: 'third' });
});
