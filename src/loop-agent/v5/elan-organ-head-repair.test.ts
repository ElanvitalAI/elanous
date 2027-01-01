import { test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLiveOrganCli } from './elan-organ-run.js';

const now = new Date('2026-12-22T12:00:00Z');
const head = 'a'.repeat(40), moved = 'b'.repeat(40);

test('formed PR with a changed head waits instead of using either body door', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-head-'));
  let implementStarts = 0, legacyStarts = 0;
  const door = { async start() { implementStarts++; return { run: 'fake' }; }, async observe() { return { state: 'working' as const }; }, async stop() {} };
  const rows = [1, 2, 3].map(pr => ({ pr, head, at: now.toISOString(), cls: 'test', why: 'failed', nextOwner: null }));
  const repairSource = { rows: () => rows, laneTouched: () => new Set<number>(), tried: () => new Set<string>(), greenReceipt: () => null, pr: async () => ({ state: 'OPEN', isDraft: false, headRefOid: head }) };
  const implementWorld = { now: () => now, board: () => ({ version: '0.4.27', cells: rows.map(r => ({ id: `LAND-REPAIR-${r.pr}`, status: 'yellow', updatedAt: '2026-12-22T10:00:00Z' })) }), openPrs: () => new Map(rows.map(r => [r.pr, { number: r.pr, head: moved, branch: `repair-${r.pr}` }])), commitsSince: () => 0, weights: () => ({ codex: 1 }), prescriptions: () => [], doors: { 'main-thread': door, 'harness-child': door, subagent: door } };
  let exception = '';
  try {
    await runLiveOrganCli('land-repair', undefined, 1, true, { onReport() {} }, { stateRoot: root, now: () => now, repairSource, implementWorld, deps: (async () => { legacyStarts++; throw new Error('legacy path reached'); }) as never });
  } catch (e) { exception = String(e); }
  if (implementStarts !== 0 || legacyStarts !== 0) throw new Error(`head mismatch: expected implement=0 legacy=0, observed implement=${implementStarts} legacy=${legacyStarts} (${exception})`);
});

test('matching heads enter the implement door, not the legacy door', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-matching-'));
  const started: number[] = []; let legacy = 0;
  const door = { async start(t: { pr: number | null }) { started.push(t.pr!); return { run: `fake:${t.pr}` }; }, async observe() { return { state: 'working' as const }; }, async stop() {} };
  const rows = [1, 2, 3].map(pr => ({ pr, head, at: now.toISOString(), cls: 'test', why: 'failed', nextOwner: null }));
  const repairSource = { rows: () => rows, laneTouched: () => new Set<number>(), tried: () => new Set<string>(), greenReceipt: () => null, pr: async () => ({ state: 'OPEN', isDraft: false, headRefOid: head }) };
  const implementWorld = { now: () => now, board: () => ({ version: '0.4.27', cells: rows.map(r => ({ id: `LAND-REPAIR-${r.pr}`, status: 'yellow', updatedAt: '2026-12-22T10:00:00Z' })) }), openPrs: () => new Map(rows.map(r => [r.pr, { number: r.pr, head, branch: `repair-${r.pr}` }])), commitsSince: () => 0, weights: () => ({ codex: 1 }), prescriptions: () => [], doors: { 'main-thread': door, 'harness-child': door, subagent: door } };
  await runLiveOrganCli('land-repair', undefined, 1, true, { onReport() {} }, { stateRoot: root, now: () => now, repairSource, implementWorld, deps: (async () => { legacy++; throw new Error('legacy path reached'); }) as never });
  if (JSON.stringify(started) !== '[1,2]' || legacy !== 0) throw new Error(`matching heads: expected implement=[1,2] legacy=0, observed implement=${JSON.stringify(started)} legacy=${legacy}`);
});
