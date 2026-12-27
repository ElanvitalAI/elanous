import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replayPlacement } from '../ux-sim/sim-world/supervisors/GOAL-SPOT-PLACEMENT-MEM-TERM-PROOF.js';
import { demandExtra, loadSpotPolicy, rankOffers } from './spot-workers';

test('test-only demand retains cheapest c8g; gate demand bands memory ahead of placement score', () => {
  const p0 = loadSpotPolicy();
  const p = { ...p0, offers: p0.offers.filter(o => ['c8g.2xlarge', 'm7g.2xlarge', 'r7g.2xlarge'].includes(o.type)) };
  const prices = Object.fromEntries(p.offers.map(o => [o.id, o.type.startsWith('c8g') ? 0.1 : 0.2]));
  const scores = Object.fromEntries(p.offers.map(o => [o.id, o.type.startsWith('c8g') ? 10 : o.type.startsWith('r7g') ? 5 : 1]));
  const input = { prices, scores, onDemand: {}, hold: null, spentUsd: 0 };
  const queued = {
    blocked: 'host-room',
    kpi: { waitPerSlot: 20 },
  };
  const testDemand = demandExtra({ stages: { test: queued } }, p);
  expect(testDemand?.tscDemand).toBeUndefined();
  expect(rankOffers(p, input).usable[0]?.offer.type).toBe('c8g.2xlarge');
  const gateDemand = demandExtra({ stages: { land: queued } }, p);
  expect(gateDemand?.tscDemand).toBe(true);
  const ranked = rankOffers(p, { ...input, tscFloorGb: 25 }).usable;
  expect(ranked.map(x => x.offer.type)).toEqual(['r7g.2xlarge','r7g.2xlarge','r7g.2xlarge','r7g.2xlarge','m7g.2xlarge','m7g.2xlarge','m7g.2xlarge','m7g.2xlarge','c8g.2xlarge','c8g.2xlarge','c8g.2xlarge','c8g.2xlarge']);
});

test('the registered spot placement proof covers gate priority and stock fallback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-memory-'));
  try {
    expect(await replayPlacement(join(root, 'pregate'), 'pregate', true)).toEqual([
      { id: 'aws-spot-r8g-2xl-a', memGb: 64 },
      { id: 'aws-spot-m8g-2xl-a', memGb: 32 },
    ]);
    expect(await replayPlacement(join(root, 'test'), 'test')).toEqual([
      { id: 'aws-spot-r8g-2xl-a', memGb: 64 },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('named test-stage demand skips zero-slot c8g when desk-capable offers are out of stock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-test-stock-'));
  try {
    expect(await replayPlacement(join(root, 'test'), 'test', true)).toEqual([
      { id: 'aws-spot-r8g-2xl-a', memGb: 64 },
      { id: 'aws-spot-m8g-2xl-a', memGb: 32 },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the real guardian path keeps test-only pressure on the cheapest c8g offer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-test-only-'));
  try {
    expect(await replayPlacement(join(root, 'test-only-pressure'), 'test', false, true)).toEqual([
      { id: 'aws-spot-c8g-2xl-a', memGb: 16 },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
