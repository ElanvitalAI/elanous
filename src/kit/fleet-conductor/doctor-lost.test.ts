import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { failures } from '../failure-inbox/index.js';
import { liveDeps } from '../../loop-agent/bodies/run-doctor.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import { recordLostOutcomes } from './doctor-triage.js';
import type { BatchRow } from './graph-nodes.js';

test('equal lost outcomes across hosts remain one case across replay', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-case-'));
  try {
    const batches = Object.fromEntries(Array.from({ length: 2 }, (_, i) => [`b${i}`, {
      id: `b${i}`, host: `host-${i}`, goals: [`G${i}`], state: 'harvested',
      outcomes: [{ goal: `G${i}`, class: 'lost', reason: 'no envelope' }],
    }])) as unknown as Record<string, BatchRow>;
    recordLostOutcomes(batches, root, +at);
    recordLostOutcomes(batches, root, +at + 1);
    expect(failures(root).map(r => r.count)).toEqual([2]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const at = new Date('2026-12-27T00:00:00Z');
describe('run doctor fleet walk', () => {
  test('counts each confirmed missing envelope once after repeated walks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'doctor-lost-'));
    try {
      const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, pregates: {}, batches: {
        b1: { id: 'b1', host: 'host-a', goals: ['A', 'B'], state: 'lost', at: at.toISOString(), outcomes: [
          { goal: 'A', class: 'lost', reason: 'no envelope' }, { goal: 'B', class: 'lost', reason: 'no envelope' }] },
        b2: { id: 'b2', host: 'host-b', goals: ['C'], state: 'harvested', at: at.toISOString(), outcomes: [
          { goal: 'C', class: 'pr', reason: 'reported' }] },
      } }));
      const walk = liveDeps(root).fleet!;
      await withPolicies({ window_h: 24, settle_min: 60, fleet_card_wait_min: 60 }, async () => { walk(at); walk(at); });
      const rows = failures(root).filter(r => r.signature === 'watch-diff:lost');
      expect(rows.map(r => [r.ref, r.count])).toEqual([
        ['watch-diff:lost-reason:no%20envelope', 2],
      ]);
      appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...rows[0], status: 'closed', closed: +at }) + '\n');
      await withPolicies({ window_h: 24, settle_min: 60, fleet_card_wait_min: 60 }, async () => { liveDeps(root).fleet!(at); });
      expect(failures(root).filter(r => r.signature === 'watch-diff:lost').length).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
