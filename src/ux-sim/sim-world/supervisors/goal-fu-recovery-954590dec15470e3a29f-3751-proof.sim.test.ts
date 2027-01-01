import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { NOW } from './goal-fu-recovery-954590dec15470e3a29f-3751-proof.js';
import { loadIncidentPolicy, POLICY_PATH, raise, readIncidents, tick, type AutoResolveFacts, type IncidentIo } from '../../../kit/incident/index.js';

test('scene GOAL-FU-RECOVERY-954590DEC15470E3A29F-3751-PROOF passes on both engines', async () => {
  const only = 'GOAL-FU-RECOVERY-954590DEC15470E3A29F-3751-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'incident-3751-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only,
      seed: 1,
      engine: 'both',
      runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', 'goal-fu-recovery-954590dec15470e3a29f-3751-proof.json'),
      expectBaseFile: null,
    });
    expect(result.rows.map((row) => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 300_000);

const tickMoved = (t: ReturnType<typeof tick>): string[] => [...t.climbed, ...t.carded, ...t.deferred].map((k) => k.split('→')[0]!);

test('E1: without the rule the baseline-failing-focused incident stays open and climbs again', () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-3751-off-'));
  const RULE_ANCHOR = "    - id: pr-baseline-failing-focused-closed\n      fact: 'pr-closed'\n      match: '^pr-(\\d+)-baseline-failing-focused$'\n";
  const facts: AutoResolveFacts = {
    hostGone: () => null,
    kpiOk: () => null,
    readbackMet: () => null,
    prClosed: (pr) => (pr === 60185 ? true : null),
  };
  const at = (m: number) => new Date(NOW + m * 60_000);
  const mkIo = (policy: IncidentIo['policy'], dir: string): IncidentIo => ({ stateRoot: join(root, dir), policy, notify: () => {}, facts });
  try {
    const text = readFileSync(POLICY_PATH, 'utf8');
    if (!text.includes(RULE_ANCHOR)) throw Error('E1 mutation anchor missing in policy.yaml');
    const shipped = mkIo(loadIncidentPolicy().policy!, 'shipped');
    expect(raise(shipped, { key: 'pr-60185-baseline-failing-focused', owner: 'TRAIN-MANAGER', severity: 'P1', detail: 'focused tests fail', by: 'LAND-GRAPH' }, at(0)).outcome).toBe('opened');
    const t1 = tick(shipped, at(61));
    expect(t1.autoResolved ?? []).toEqual(['pr-60185-baseline-failing-focused']);
    expect(tickMoved(t1)).not.toContain('pr-60185-baseline-failing-focused');

    const patched = join(root, 'policy-no-rule.yaml');
    writeFileSync(patched, text.replace(RULE_ANCHOR, ''));
    const { policy: noRule, error } = loadIncidentPolicy(patched);
    if (!noRule) throw Error(`E1 patched policy failed to parse: ${error}`);
    const pre = mkIo(noRule, 'no-rule');
    expect(raise(pre, { key: 'pr-60185-baseline-failing-focused', owner: 'TRAIN-MANAGER', severity: 'P1', detail: 'focused tests fail', by: 'LAND-GRAPH' }, at(0)).outcome).toBe('opened');
    const t2 = tick(pre, at(61));
    expect(t2.autoResolved ?? []).toEqual([]);
    expect(tickMoved(t2)).toContain('pr-60185-baseline-failing-focused');
    expect(readIncidents(pre).find((i) => i.key === 'pr-60185-baseline-failing-focused')!.state).toBe('detected');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
