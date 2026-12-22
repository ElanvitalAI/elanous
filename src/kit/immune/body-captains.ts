// IMMUNE-BODY-ZONE-FIELD-CAPTAINS: five field rows over existing verdicts, never a second liveness judge.
// Observe: guardian patrol snapshot/log. Judge: worker census and conductor results.
// Repair/handoff: durable failure inbox; its existing HEAL/RECOVERY routing owns treatment and escalation.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { WorkerCensus } from '../../worker/census.js';
import type { WorkerBody } from '../../worker/profile.js';
import { failures, recordFailure } from '../failure-inbox/index.js';
import { ledgerReadState, readLedger } from '../fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import type { BodyKind } from './body-patrol.js';

type Captain = { kind: BodyKind; owner: string; source: 'census' | 'conductor'; bodies: WorkerBody[] };
export interface CaptainRow {
  kind: BodyKind; owner: string; observed: number | null; incomplete: string | null;
  failures: string[]; at: string;
}
export const bodyCaptainsPath = (root: string) => join(root, 'immune', 'body-captains.json');

function captains(): Captain[] {
  const p = parse(readFileSync(new URL('../../../graphs/policies/immune-body.yaml', import.meta.url), 'utf8'));
  const rows: Captain[] = p.field_captains;
  if (!Array.isArray(rows) || rows.length !== p.bodies.length || new Set(rows.map(r => r.kind)).size !== rows.length ||
      rows.some(r => !p.bodies.some((b: { kind: string }) => b.kind === r.kind) || !r.owner ||
        !['census', 'conductor'].includes(r.source) || !Array.isArray(r.bodies))) throw Error('Invalid body captain policy');
  return rows;
}

export function runBodyCaptains(input: { stateRoot: string; now: Date; census: WorkerCensus | null }): CaptainRow[] {
  const { stateRoot, now, census } = input;
  const dir = join(stateRoot, 'immune'); mkdirSync(dir, { recursive: true });
  const unlock = acquireLockSync(join(dir, 'body-captains.lock'), { maxTries: 1, breakDeadHolder: true });
  try {
    const prior = failures(stateRoot);
    // Same evidence is delivered once, even after triage closes it; changed evidence can open a new episode.
    const handoff = (captain: Captain, ref: string, state: string, evidence: unknown) => {
      const line = `Body ${captain.kind}: ${state}`;
      const detail = JSON.stringify(evidence);
      const old = prior.find(r => r.kind === 'loop' && r.ref === ref && r.line === line && r.evidence === detail);
      return old?.id ?? recordFailure(line, { kind: 'loop', ref, evidence: detail, by: captain.owner }, stateRoot, +now);
    };
    const conductor = { dir: loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', stateRoot) };
    const rows = captains().map(captain => {
      const row: CaptainRow = { kind: captain.kind, owner: captain.owner, at: now.toISOString(), observed: null, incomplete: null, failures: [] };
      if (captain.source === 'conductor') {
        if (ledgerReadState(conductor) !== 'ok') { row.incomplete = 'Conductor ledger unavailable'; return row; }
        const batches = Object.values(readLedger(conductor).batches).filter(b => !b.executionPath || b.executionPath === 'capsule');
        row.observed = batches.length;
        for (const b of batches) {
          if (b.state === 'unreadable') row.incomplete = 'Capsule result unreadable';
          // Do not infer a dead host or kill a holder from elapsed time. Harvest owns lost/refused verdicts.
          if (b.state === 'lost' || b.state === 'refused') row.failures.push(handoff(captain, `batch:${b.id}`, b.state,
            { host: b.host, at: b.at, lostAt: b.lostAt, goals: b.goals, state: b.state }));
        }
      } else {
        if (!census || census.sourceErrors.length) { row.incomplete = census?.sourceErrors.join('; ') || 'Worker census unavailable'; return row; }
        const workers = census.profiles.filter(w => captain.bodies.includes(w.body));
        row.observed = workers.length;
        if (census.unobserved.length) row.incomplete = 'Some worker hosts were not observed';
        for (const w of workers) {
          if (w.state === 'no-pane') row.incomplete = 'Worker pane unavailable';
          // Preserve census's progress / waiting-on-children verdict instead of adding another timeout.
          // Terminal `failed` rows stay in census for callers to read outcomes; only live `stalled` bodies need captain handoff.
          if (w.state === 'stalled') row.failures.push(handoff(captain, `worker:${w.id}`, w.state,
            { host: w.host, body: w.body, state: w.state, heartbeatAt: w.heartbeatAt, parent: w.parent, cell: w.cell }));
        }
      }
      return row;
    });
    const path = bodyCaptainsPath(stateRoot), tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(rows) + '\n'); renameSync(tmp, path);
    return rows;
  } finally { unlock(); }
}
