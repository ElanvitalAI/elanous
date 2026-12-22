import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reviveScene, reviveFailures, type Scene } from './organ-revive-verify-escalate.js';
for (const scene of ['PROOF', 'EDGE-STALE-HOLDER', 'EDGE-SLOW-OK', 'EDGE-STARVED'] as Scene[]) test(`ORGAN-REVIVE-VERIFY-ESCALATE ${scene}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'revive-scene-'));
  try { expect(reviveFailures(await reviveScene(root, scene), scene)).toEqual([]); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readHeldTick } from '../../../kit/tick-lock/locked-tick.js';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { revivalProbe, verifyMinutes, type ReviveRow } from '../../../kit/op-mandate/revival.js';
test('live evidence: released holder is not stale; busy lock names exact PID; registry cap deferral is read', () => {
  const root = mkdtempSync(join(tmpdir(), 'revive-reader-'));
  const home = join(root, 'loop-agents/train-manager'); mkdirSync(home, { recursive: true });
  const lock = new Database(join(home, 'tick-lock.sqlite'));
  const db = new Database(join(root, 'graph-trigger-registry.db'));
  const at = '2026-12-22T00:00:00Z';
  writeFileSync(join(home, 'tick-holder.json'), JSON.stringify({ pid: 4242, startedAt: at }));
  const row = { pid: null, revived_at: at } as ReviveRow;
  try {
    expect(readHeldTick(home, Date.parse(at))).toBeUndefined();
    lock.exec('BEGIN IMMEDIATE');
    expect(readHeldTick(home, Date.parse(at) + 60_000)?.pid).toBe(4242);
    db.exec('CREATE TABLE graph_trigger_fires(graph_id TEXT, updated_at TEXT, status TEXT, error TEXT)');
    db.query('INSERT INTO graph_trigger_fires VALUES (?, ?, ?, ?)').run('train-manager-agent', at, 'retry-wait', 'deferred: run_concurrency.tick_spawn 6/6');
    const m = loadMandate(); const facts = revivalProbe(root, m)('TRAIN-MANAGER', row, Date.parse(at) + 60_000);
    expect(facts.trigger).toContain('deferred: run_concurrency');
    expect(facts.holder?.ageSec).toBe(60);
    expect(verifyMinutes({ ...m, revival: { ...m.revival, verify_within_min: Infinity } }, { ...facts, cadenceMin: 3, timeoutSec: 600 })).toBe(6);
    expect(verifyMinutes({ ...m, revival: { ...m.revival, verify_within_min: 900 } }, { ...facts, timeoutSec: 120 })).toBe(2);
    expect(verifyMinutes({ ...m, revival: { ...m.revival, verify_within_min: -1 } }, facts)).toBe(1);
  } finally { lock.close(); db.close(); rmSync(root, { recursive: true, force: true }); }
});
