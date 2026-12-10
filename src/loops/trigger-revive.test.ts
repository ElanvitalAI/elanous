// TRIGGER-REVIVE-DOOR (OP 12-09 18:5x): tc/ux/mk-super-agent stayed `retired` after their live body landed — retire had no way back.
// revive = retired → live (fires kept) · unknown = error · live = no change · lint names a live-starting agent whose trigger is retired.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listTriggers, openTriggerRegistry, retireTrigger, retiredLiveAgentFindings, reviveTrigger, setTriggerStage } from './trigger-registry.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const NOW = new Date('2026-12-09T10:00:00.000Z');

function registry() {
  const root = mkdtempSync(join(tmpdir(), 'trigger-revive-')); roots.push(root);
  const db = openTriggerRegistry(root);
  const decl = (id: string) => JSON.stringify({ graphId: id });
  for (const id of ['tc-super-agent', 'admin-agent']) {
    db.run(`INSERT INTO graph_trigger_registry (graph_id, decl_json, decl_sha, stage, registered_at, updated_at) VALUES (?, ?, 'sha', 'live', ?, ?)`, [id, decl(id), NOW.toISOString(), NOW.toISOString()]);
  }
  return db;
}

test('revive: retired → live · live stays · unknown is an error', () => {
  const db = registry();
  try {
    retireTrigger(db, 'tc-super-agent', NOW);
    expect(reviveTrigger(db, 'tc-super-agent', NOW)).toEqual({ graphId: 'tc-super-agent', was: 'retired', stage: 'live', changed: true });
    expect(reviveTrigger(db, 'tc-super-agent', NOW)).toEqual({ graphId: 'tc-super-agent', was: 'live', stage: 'live', changed: false });
    expect(() => reviveTrigger(db, 'nope', NOW)).toThrow('no trigger nope');
  } finally { db.close(); }
});

test('lint: a live-starting agent with a retired trigger is an error · an off agent or a live trigger is not', () => {
  const db = registry();
  try {
    setTriggerStage(db, 'tc-super-agent', 'retired', NOW);
    setTriggerStage(db, 'admin-agent', 'retired', NOW);
    const rows = listTriggers(db).map(r => ({ graphId: r.graphId, stage: r.stage }));
    const found = retiredLiveAgentFindings(rows, [
      { id: 'tc-super-agent', trigger: 'tc-super-agent', levelStart: 'live' },
      { id: 'admin', trigger: 'admin-agent', levelStart: 'off' },
      { id: 'dsp', trigger: 'dsp-agent', levelStart: 'live' },
    ]);
    expect(found.map(f => f.code)).toEqual(['trigger-retired-live-agent']);
    expect(found[0]!.message.startsWith('loop agent tc-super-agent starts live')).toBe(true);
  } finally { db.close(); }
});
