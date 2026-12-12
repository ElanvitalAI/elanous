import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LedgerRow } from '../../land-graph/land-graph.js';
import { casePath, type CaseRow } from '../case-ledger/index.js';
import type { VerdictRow } from './calibrate.js';
import type { PhasePolicy } from './index.js';

function readJsonl<T>(path: string): T[] {
  try {
    return readFileSync(path, 'utf8').split('\n').filter(line => line.trim()).map(line => JSON.parse(line) as T);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** A landing proves completion and its time. Release evidence binds that PR to a P0 assignment. */
function landedP0(stateRoot: string, from: number, to: number): Set<number> {
  const landed = new Set<number>();
  for (const row of readJsonl<LedgerRow>(join(stateRoot, 'land-graph', 'ledger.jsonl'))) {
    if (row.mode !== 'live' || row.synthetic || (row.event !== 'landed' && row.event !== 'post-land-review-recovered')) continue;
    const time = Date.parse(row.doneAt ?? row.at);
    if (!Number.isFinite(time) || !Number.isSafeInteger(row.pr)) throw new Error('invalid landing receipt');
    if (time >= from && time < to) landed.add(row.pr);
  }
  const p0 = new Set<number>();
  if (!landed.size) return p0;
  const db = new Database(join(stateRoot, 'release', 'features.sqlite'), { readonly: true });
  try {
    const { checklistEvidencePrRefs } = require('../../cli/release-checklist-read-cli.js') as typeof import('../../cli/release-checklist-read-cli.js');
    const refs = db.query<{ ref: string }, []>(`
      SELECT evidence AS ref FROM assignments WHERE priority = 'P0' AND evidence IS NOT NULL
      UNION
      SELECT e.ref FROM evidence e JOIN assignments a USING (feature_id, version) WHERE a.priority = 'P0'
    `).all();
    for (const { ref } of refs) {
      for (const pr of checklistEvidencePrRefs(ref).prRefs.map(Number)) if (landed.has(pr)) p0.add(pr);
    }
  } finally { db.close(); }
  return p0;
}

/** Evidence in the same half-open interval as kpiIn. A source error also blocks unattended rollback. */
export function revertEvidence(stateRoot: string, verdicts: readonly VerdictRow[], policy: PhasePolicy, from: number, to: number): string[] {
  const reasons: string[] = [];
  try {
    const incidents = new Set<string>();
    for (const row of readJsonl<CaseRow>(casePath(stateRoot, 'incident'))) {
      if (row.domain !== 'incident') continue;
      const time = Date.parse(row.at);
      if (!Number.isFinite(time) || !row.id) throw new Error('invalid incident receipt');
      // Ignore notification-only notes. A merged detection carries a new count.
      if (time >= from && time < to && (!row.note || typeof row.meta?.count === 'number')) incidents.add(row.id);
    }
    if (incidents.size) reasons.push(`incident: ${[...incidents].join(', ')}`);
  } catch {
    reasons.push('incident evidence unavailable');
  }
  try {
    const p0 = landedP0(stateRoot, from, to);
    if (p0.size) reasons.push(`landed P0: ${[...p0].map(pr => `#${pr}`).join(', ')}`);
  } catch {
    reasons.push('landing/P0 evidence unavailable');
  }
  let stage: string | undefined;
  for (const row of [...verdicts].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const time = Date.parse(row.at);
    const next = policy.bottleneckOwner[row.verdict]?.stage;
    if (!next || !(time < to)) continue;
    if (time >= from && stage && stage !== next) reasons.push(`bottleneck stage: ${stage} → ${next} (${row.at})`);
    stage = next;
  }
  return reasons;
}
