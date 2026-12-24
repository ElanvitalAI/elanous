import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { NOW } from './goal-fail-struct-278e69f342e0bb6eb7e0-3757-proof.js';
import { loadIncidentPolicy, POLICY_PATH, raise, readIncidents, tick, type AutoResolveFacts, type IncidentIo } from '../../../kit/incident/index.js';

test('scene GOAL-FAIL-STRUCT-278E69F342E0BB6EB7E0-3757-PROOF passes on both engines', async () => {
  const only = 'GOAL-FAIL-STRUCT-278E69F342E0BB6EB7E0-3757-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'incident-3757-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', 'goal-fail-struct-278e69f342e0bb6eb7e0-3757-proof.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);

const tickMoved = (t: ReturnType<typeof tick>): string[] => [...t.climbed, ...t.carded, ...t.deferred].map(k => k.split('→')[0]!);

/** E1 runs against a patched COPY of policy.yaml (data, not code — no module patching, no mocks): the pre-repair
 *  policy, the pr-merge-conflict-closed rule removed. The shipped policy runs first as the baseline (the sweep
 *  resolves the merged PR's incident before the climb), so nothing but the missing rule can leave the row open.
 *  With the rule gone the same incident stays open and the tick climbs it again — the x3 feedstock returns. */
test('E1: without the rule the merge-conflict incident stays open and climbs again (the pre-repair x3 feedstock)', () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-3757-off-'));
  const RULE_ANCHOR = "    - id: pr-merge-conflict-closed\n      fact: pr-closed\n      match: '^pr-(\\d+)-merge-conflict'\n";
  const facts: AutoResolveFacts = {
    hostGone: () => null, kpiOk: () => null, readbackMet: () => null,
    prClosed: pr => (pr === 600 ? true : null),
  };
  const at = (m: number) => new Date(NOW + m * 60_000);
  const mkIo = (policy: IncidentIo['policy'], dir: string): IncidentIo => ({ stateRoot: join(root, dir), policy, notify: () => {}, facts });
  try {
    const text = readFileSync(POLICY_PATH, 'utf8');
    if (!text.includes(RULE_ANCHOR)) throw Error('E1 mutation anchor missing in policy.yaml');
    // Baseline — the shipped policy: the sweep closes the merged PR's incident before the tick climbs.
    const shipped = mkIo(loadIncidentPolicy().policy!, 'shipped');
    expect(raise(shipped, { key: 'pr-600-merge-conflict', owner: 'TRAIN-MANAGER', severity: 'P1', detail: 'land refusal: merge-conflict', by: 'LAND-GRAPH' }, at(0)).outcome).toBe('opened');
    const t1 = tick(shipped, at(61));
    expect(t1.autoResolved ?? []).toEqual(['pr-600-merge-conflict']);
    expect(tickMoved(t1)).not.toContain('pr-600-merge-conflict');
    // The mutation — the pre-repair policy: no rule closes it, the tick climbs it again (the card re-mints).
    const patched = join(root, 'policy-no-rule.yaml');
    writeFileSync(patched, text.replace(RULE_ANCHOR, ''));
    const { policy: noRule, error } = loadIncidentPolicy(patched);
    if (!noRule) throw Error(`E1 patched policy failed to parse: ${error}`);
    const pre = mkIo(noRule, 'no-rule');
    expect(raise(pre, { key: 'pr-600-merge-conflict', owner: 'TRAIN-MANAGER', severity: 'P1', detail: 'land refusal: merge-conflict', by: 'LAND-GRAPH' }, at(0)).outcome).toBe('opened');
    const t2 = tick(pre, at(61));
    expect(t2.autoResolved ?? []).toEqual([]);
    expect(tickMoved(t2)).toContain('pr-600-merge-conflict');
    expect(readIncidents(pre).find(i => i.key === 'pr-600-merge-conflict')!.state).toBe('detected');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 300_000);
