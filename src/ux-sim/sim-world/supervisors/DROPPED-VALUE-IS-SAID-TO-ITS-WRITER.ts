import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAudit } from '../../../kit/landing-audit/live.js';
import { resetOpsValuesMemo, withOpsValues } from '../../../kit/ops-values/reader.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import type { SimWorldScenario } from '../types.js';

export async function exercise(root: string) {
  const old = process.env.ELANOUS_RUNTIME_ROOT;
  process.env.ELANOUS_RUNTIME_ROOT = root; resetOpsValuesMemo();
  const policies = join(root, 'graphs/policies'), state = join(root, 'state');
  mkdirSync(policies, { recursive: true }); mkdirSync(join(state, 'land-graph'), { recursive: true });
  writeFileSync(join(state, 'land-graph/train.jsonl'), '');
  const key = 'example.yaml#limit', registry = join(policies, 'ops-values.yaml');
  writeFileSync(registry, `version: 1\nalarm_file: ops-values/alarms.jsonl\nexpiry_notice_hours: 6\nexpiry_last_call_hours: 2\nwriters: [OP, TC]\nkeys:\n  "${key}": { type: int, min: 0, max: 100 }\n`);
  writeFileSync(join(policies, 'example.yaml'), 'limit: 1\n');
  const db = OpsValueStore.open(state);
  const end = Date.parse('2099-01-01T20:00:00Z'), at = new Date(end - 86400000).toISOString();
  const read = (now: number) => withOpsValues('example.yaml', { limit: 1 }, { stateRoot: state, registryPath: registry, now });
  const alarm = join(state, 'ops-values/alarms.jsonl');
  const sent = new Map<string, { to: string; body: string }>(); let down = false;
  const audit = (nowMs: number) => runAudit({ stateRoot: state, nowMs, run: () => ({ rc: 0, out: 'ok' }), incidents: null,
    expiryMail: (id, to, body) => { if (down) return false; if (!sent.has(id)) sent.set(id, { to, body }); return true; } });
  try {
    assert.ok(db, 'Failed to open the ops value store');
    db.set(key, 8, 'OP', 'test', new Date(end).toISOString(), at); read(end - 7 * 3600000);
    read(end + 1); down = true; audit(end + 7200000); assert.equal(sent.size, 0);
    down = false; audit(end + 7200000); assert.equal(sent.size, 1);
    assert.match([...sent.values()][0]!.body, /expired; 8 → 1/); assert.equal([...sent.values()][0]!.to, 'OP');
    audit(end + 7200000); resetOpsValuesMemo(); audit(end + 7200000); assert.equal(sent.size, 1);
    db.set(key, 9, 'OP', 'test', null, at); read(end + 7200000);
    appendFileSync(alarm, '{broken\n');
    db.set(key, 4, 'TC', 'test', null, at); read(end + 7200000); audit(end + 7200000);
    assert.equal(sent.size, 2); assert.match([...sent.values()][1]!.body, /replaced; 9 → 4; new writer: TC/);
    db.set(key, 3, 'TC', 'test', null, at); read(end + 7200000); audit(end + 7200000); assert.equal(sent.size, 2);
    db.unset(key, 'OP', 'test', at); read(end + 7200000); audit(end + 7200000); assert.equal(sent.size, 3);
    assert.match([...sent.values()][2]!.body, /removed; 3 → 1/); assert.equal([...sent.values()][2]!.to, 'TC');
    db.set(key, 7, 'OP', 'test', new Date(end + 86400000).toISOString(), at);
    read(end + 86400000 - 7 * 3600000); audit(end + 86400000 - 3600000);
    const afterNotice = sent.size; assert.equal(afterNotice, 4, 'expiry road announced to the writer'); read(end + 86400000 - 1800000); audit(end + 86400000 - 1800000);
    assert.equal(sent.size, afterNotice, 'ending-soon is not sent after the expiry road already announced it');
    assert.match(readFileSync(alarm, 'utf8'), /ending-soon/);
    const lines = readFileSync(alarm, 'utf8'); assert.match(lines, /"cause":"expired"/); assert.match(lines, /"cause":"removed"/);
  } finally { db?.close(); if (old === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = old; resetOpsValuesMemo(); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'DROPPED-VALUE-IS-SAID-TO-ITS-WRITER', title: 'Dropped values reach their writers', async run({ universeRoot, recorder }) {
  for (const seed of [1, 2]) await exercise(join(universeRoot, `seed-${seed}`));
  recorder.event('ops-value.drop', { seeds: 2 }); return { ok: true };
} }];
