import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fedKpi, formatFedKpi } from '../../../fed-state/kpi.js';
import type { Fact } from '../../../fed-state/ledger.js';
import type { CapsuleKpiEvidence } from '../../../fed-state/capsule-kpi.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-20T12:00:00Z');
const row = (ref: string, body: CapsuleKpiEvidence['body'], levels: CapsuleKpiEvidence['levels'],
  requiredLevel: CapsuleKpiEvidence['requiredLevel']): Fact => ({
  ts: '2026-12-20T11:30:00Z', type: 'work', state: 'capsule-outcome', ref,
  capsule: { contract: 'capsule-kpi@1', body, levels, requiredLevel },
});
const sub = (id: string) => row(id, 'in-process', ['L0'], 'L0');
const proof = 'GOAL-SUBAGENT-KPI-SHARE-PROMOTION-PROOF';
const scenes: Array<{ id: string; rows: Fact[]; want: string[] }> = [
  { id: proof, rows: [sub('a'), sub('b'), sub('c'), row('d', 'child-harness', ['L0', 'L1', 'L2a', 'L2b', 'L3'], 'L2b')], want: [
    'Subagent share: 75% (3/4 capsule jobs) · target ≥70% · OK',
    'Promotion rate by source level: L0 25% (1/4) · L1 100% (1/1) · L2a 100% (1/1) · L2b 100% (1/1)',
    'Over-isolation rate: 100% (1/1 L3 jobs)',
  ] },
  { id: `${proof}-NO-L3`, rows: [sub('a'), sub('b')], want: [
    'Subagent share: 100% (2/2 capsule jobs) · target ≥70% · OK',
    'Promotion rate by source level: L0 0% (0/2) · L1 n/a (0/0) · L2a n/a (0/0) · L2b n/a (0/0)',
    'Over-isolation rate: n/a (0/0 L3 jobs)',
  ] },
  { id: `${proof}-LOW-SHARE`, rows: [sub('a'), row('b', 'pod', ['L3'], 'L3')], want: [
    'Subagent share: 50% (1/2 capsule jobs) · target ≥70% · WARN',
    'Promotion rate by source level: L0 0% (0/1) · L1 n/a (0/0) · L2a n/a (0/0) · L2b n/a (0/0)',
    'Over-isolation rate: 0% (0/1 L3 jobs)',
  ] },
];
export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  id: scene.id, title: scene.id,
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fed-state');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'facts.jsonl');
    // Replay a duplicate and inject both window boundaries: neither may inflate the cohort.
    const outside = [
      { ...sub('old'), ts: '2026-12-20T10:59:59Z' },
      { ...sub('future'), ts: now.toISOString() },
    ];
    writeFileSync(path, [...scene.rows, scene.rows[0], ...outside].map(r => JSON.stringify(r)).join('\n') + '\n');
    const k = fedKpi({ path, now, window: '1h' });
    const lines = formatFedKpi(k).split('\n');
    ctx.recorder.event('capsule.kpi', { lines, capsule: k.capsule });
    const missing = scene.want.filter(line => !lines.includes(line));
    return missing.length ? { ok: false, diff: `Missing KPI rows: ${missing.join('; ')}` } : { ok: true };
  },
}));
