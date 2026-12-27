import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { placing, retry } from './RECLAIMED-WORK-IS-PLACED-FIRST.js';
import { fullStage, missingEnd } from './RECLAIMED-WORK-IS-PLACED-FIRST.js';
import { unstartableRepair } from './RECLAIMED-WORK-IS-PLACED-FIRST.js';
import { runSimKit } from '../../simkit/run.js';

for (const seed of [1, 2]) test(`repair proof runs through SimKit seed ${seed}`, async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-58272-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-58272-PROOF', seeds: [seed], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-58272-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);

for (const seed of [1, 2]) for (const full of [false, true]) test(`unstartable reclaimed repair ${full ? 'at full cap' : 'yields to ordinary'} seed ${seed}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'unstartable-reclaimed-'));
  try {
    const result = unstartableRepair(root, seed, full);
    expect(result.launches).toEqual(full ? [] : ['ORDINARY']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const seed of [1, 2]) test(`unstartable reclaimed repair does not duplicate ordinary work on retry seed ${seed}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'unstartable-retry-'));
  try {
    expect(unstartableRepair(root, seed, false, true).launches).toEqual(['ORDINARY']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const seed of [1, 2]) test(`unanswered quiet check holds answered batch seed ${seed}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'quiet-check-'));
  try {
    expect(missingEnd(root, 'capsule', 'quiet').after).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const seed of [1, 2]) for (const running of [1, 2]) test(`reclaimed work respects stage cap with ${running} running seed ${seed}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'reclaimed-cap-'));
  try {
    expect(fullStage(root, seed, 2, running)).toEqual(running === 1 ? ['RECLAIM-1'] : []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const seed of [1, 2]) test(`full stage places only reclaimed seed ${seed}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'full-stage-'));
  try {
    expect(fullStage(root, seed).sort()).toEqual(['RECLAIM-1', 'RECLAIM-2']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const seed of [1, 2]) for (const path of ['mission', 'capsule'] as const) for (const answer of ['silent', 'answered'] as const) test(`deadline ${path} ${answer} seed ${seed}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'missing-end-'));
  try {
    const result = missingEnd(root, path, answer);
    expect(result.before).toEqual([]);
    expect(result.after).toEqual(answer === 'silent' ? ['WORK-MISSING'] : []);
    expect(result.again).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const seed of [1, 2]) test(`reclaimed placement seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'reclaimed-'));
  try {
    const result = await placing(root, seed);
    expect(result.waiting.every(w => w?.why.includes('taken back since'))).toBe(true);
    expect(result.launches.flat().slice(0, 4).sort()).toEqual([...result.ids].sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const mode of ['stops', 'gone', 'silent'] as const) test(`handover asks again: ${mode}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'reclaimed-retry-'));
  try {
    const result = await retry(root, mode);
    expect(result.asks).toBeGreaterThanOrEqual(2);
    expect(result.rows.some(row => row.kind === 'handover' && row.exit === 'waits')).toBe(true);
    expect(result.launches.length > 0).toBe(mode !== 'silent');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
