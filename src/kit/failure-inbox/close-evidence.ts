import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { Failure } from './index.js';
import { policiesDir } from '../ops-values/reader.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { readWorldView } from '../../resource-ledger/room-view.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { ledgerReadState, loadFleetConductorPolicy, readLedger } from '../fleet-conductor/graph-nodes.js';
import { coverLine } from './detail.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';

export const cleanupEvidence = /^(pr-closed|superseded-by|merged-into|subject-gone|test-gone|obsolete-backfill)(?:\s|$)/i;
/** The test file a test failure names (`file > suite > case`) · null = not a test failure. */
export const failingFile = (row: Pick<Failure, 'kind' | 'ref'>): string | null =>
  ['test', 'main-red'].includes(row.kind) ? /^(\S+\.test\.[cm]?[jt]sx?) > /.exec(row.ref ?? '')?.[1] ?? null : null;
/** What one repair fixes: the failing test file, or for a loop or other failure the message without its numbers and commit ids
 *  (12-22: 22 waiting repairs said «Body hand-tab: stalled», one per tab). Host failures go to HEAL and PR failures belong to their head. */
export const repairScope = (row: Pick<Failure, 'kind' | 'ref' | 'line'>): string | null => {
  const file = failingFile(row);
  if (file) return `file ${file}`;
  if (row.kind !== 'loop' && row.kind !== 'other') return null;
  return `${row.kind} ${row.line.replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi, '#').replace(/\d+/g, '#')}`;
};
/** The incident a row was merged into · null = closed another way or open. */
export const mergedInto = (row: Pick<Failure, 'closed' | 'proof'>): string | null =>
  row.closed === undefined ? null : /^merged-into (\S+)$/.exec(row.proof ?? '')?.[1] ?? null;
/** The other cases an incident repairs too: read from the rows merged into it, so one close is one write and a stop in the middle loses none. */
export const coversOf = (rows: readonly Failure[], id: string): Failure[] => rows.filter(r => mergedInto(r) === id);
export const conductorDir = (root: string) => loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
export function closePolicy() {
  const p = parse(readFileSync(join(policiesDir(), 'failure-inbox.yaml'), 'utf8')).close;
  const n = (key: string) => { if (!Number.isFinite(p?.[key])) throw Error('Invalid failure close policy'); return Math.floor(Math.max(1, Math.min(Number.MAX_SAFE_INTEGER / 86_400_000, p[key]))); };
  return { ageMs: n('backfill_age_days') * 86_400_000, bulkMax: n('bulk_max') };
}
export type CloseDeps = { pr?: (n: number) => { number: number; state: string; mergedAt: string | null; body: string }; /** The repository main is read from (default: the one this command runs in) */ git?: GitRun };
export function verifyCleanup(row: Failure, proof: string, rows: Failure[], root: string, now: number, deps: CloseDeps = {}): void {
  const deny = () => { throw Error('Unverified closure evidence: ' + proof); };
  const ledger = () => {
    const dir = conductorDir(root);
    if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
    return readLedger({ dir });
  };
  const pr = (n: number) => {
    if (deps.pr) return deps.pr(n);
    if (!Number.isSafeInteger(n) || n <= 0) throw Error('Invalid PR number');
    const r = runGhCliWithResult(['pr', 'view', String(n), '--json', 'number,state,mergedAt,body']);
    if (!r.ok) throw Error('PR evidence unavailable');
    return JSON.parse(r.stdout.toString('utf8')) as ReturnType<NonNullable<CloseDeps['pr']>>;
  };
  const closed = /^pr-closed #([1-9]\d*)$/.exec(proof);
  if (closed) {
    const n = Number(closed[1]), linked = row.kind === 'pr' ? Number(row.ref?.replace('#', '')) : row.goalId && ledger().goals[row.goalId]?.pr;
    const p = pr(n);
    if (n !== linked || p.number !== n || p.state !== 'CLOSED' || p.mergedAt !== null) deny();
    return;
  }
  const superseded = /^superseded-by (\S+)$/.exec(proof);
  if (superseded) {
    const ref = superseded[1]!;
    if (/^#[1-9]\d*$/.test(ref)) {
      if (row.kind === 'pr' && Number(row.ref?.replace('#', '')) === Number(ref.slice(1))) deny();
      const p = pr(Number(ref.slice(1)));
      // The replacement itself must name this incident, not merely exist.
      if (p.number !== Number(ref.slice(1)) || !['OPEN', 'MERGED'].includes(p.state) ||
          !p.body.split(/\s+/).includes('failure:' + row.id)) deny();
    } else {
      const replacement = rows.find(r => r.id === ref);
      const sameBundleKind = row.ref?.startsWith('main-types:') && replacement?.ref?.startsWith('main-types:');
      if (!replacement || replacement.id === row.id || replacement.closed !== undefined || replacement.submitted <= row.submitted ||
          replacement.kind !== row.kind || (!sameBundleKind && replacement.ref !== row.ref) || (row.goalId !== undefined && replacement.goalId === row.goalId) ||
          (!sameBundleKind && (row.signature ? replacement.signature !== row.signature : replacement.line !== row.line))) deny();
    }
    return;
  }
  // Several cases of one test file, or one failure seen in several places, are one repair: the open incident that stays carries the names of the rest.
  const merged = /^merged-into (\S+)$/.exec(proof);
  if (merged) {
    const kept = rows.find(r => r.id === merged[1]);
    const intoMainTypesBundle = row.ref?.startsWith('main-types:') && !row.goalId && kept?.ref?.startsWith('main-types:') && !!kept.goalId;
    if (!kept || kept.id === row.id || kept.closed !== undefined || kept.pendingProof || coversOf(rows, row.id).length ||
        (!intoMainTypesBundle && (!repairScope(row) || repairScope(kept) !== repairScope(row)))) deny();
    // The kept repair must still be able to tell its worker about this case: it was not launched yet, and the list fits its text.
    // A goal read from the board has no goalId on its record, only its name.
    if (readLedger({ dir: conductorDir(root) }).goals[kept!.goalId ?? 'FU-RECOVERY-' + kept!.id]?.status === 'placed') deny();
    if ([...coversOf(rows, kept!.id), row].map(coverLine).join('\n').length > loadFleetConductorPolicy().write.factsMaxChars) deny();
    return;
  }
  // TEST-GONE: a failing test whose file main does not have can never be measured green. The named commit of main and main as it is now must both be without it.
  const gone = /^test-gone ([0-9a-f]{40})$/.exec(proof);
  if (gone) {
    const file = failingFile(row), git = deps.git ?? gitAt(process.cwd());
    if (!file) deny();
    if (git(['merge-base', '--is-ancestor', gone[1]!, 'origin/main']).status !== 0) deny();
    for (const at of [gone[1]!, 'origin/main']) {
      const has = git(['ls-tree', '-r', '--name-only', at, '--', file!]);
      if (has.status !== 0 || has.stdout.trim()) deny();
    }
    return;
  }
  if (proof === 'subject-gone') {
    if (!['host', 'loop', 'other'].includes(row.kind) || !row.ref) deny();
    const actors = readWorldView(resourceLedgerPath(root), new Date(now)).actors;
    const ref = row.ref!, worker = ref.startsWith('worker:') ? ref.slice(7) : null;
    let host: unknown;
    try { host = JSON.parse(row.evidence ?? '{}').host; } catch { /* no mapping */ }
    const allowed = row.kind === 'host' ? ['host', 'vm'] : ['seat', 'pane', 'run', 'process', 'hand-workspace', 'loop'];
    const matches = actors.filter(a => allowed.includes(a.kind) && (a.id === ref || (row.kind === 'host' && ['host', 'vm'].includes(a.kind) && a.host === ref) ||
      (worker !== null && ((a.id === 'seat:' + worker) || (a.kind === 'pane' && a.purpose === worker && a.host === host)))));
    if (!matches.length || matches.some(a => !a.registered || a.declaredState !== 'off' ||
      (['host', 'vm'].includes(a.kind) && !['retired', 'removed'].includes(String(a.meta.registryState))))) deny();
    return;
  }
  if (proof === 'obsolete-backfill') {
    const batch = row.ref?.startsWith('batch:') ? ledger().batches[row.ref.slice(6)] : undefined;
    const at = batch ? Date.parse(batch.lostAt ?? batch.at) : NaN;
    if (!batch || !['lost', 'refused'].includes(batch.state) || row.kind !== 'loop' ||
        !Number.isFinite(at) || at >= row.submitted || now - at <= closePolicy().ageMs) deny();
    return;
  }
  deny();
}

export function verifyHostReady(row: Failure, proof: string, root: string, now: number) {
  // The train's receipt is a measured gate head (RED still proves the host ran the gate).
  if (/^host ready [a-f0-9]{40}$/i.test(proof) && row.by === 'TRAIN-MANAGER' && row.ref === 'fleet-capacity') {
    const { mainRedStatePath } = require('../silence-sources/index.js') as typeof import('../silence-sources/index.js');
    const measurement = JSON.parse(readFileSync(mainRedStatePath(root), 'utf8'));
    if (measurement.head === proof.split(' ').at(-1) && Date.parse(measurement.checkedAt) >= row.submitted && Date.parse(measurement.checkedAt) <= now) return;
  }
  const match = /^host ready ([^\s/]+)(?:\/([^\s/]+) measured (\S+))?$/.exec(proof);
  if (match) {
    const { resourceFacts } = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const { capabilityView, healBundleView } = require('../host-readiness/capability.js') as typeof import('../host-readiness/capability.js');
    const host = resourceFacts({ ledgerPath: resourceLedgerPath(root), now: new Date(now), fresh: true }).hosts.find(h => h.host === match[1]);
    const gap = row.by === 'HEAL' && row.ref === 'fleet-capacity' &&
      row.line === `Capability gap ${match[1]}/${match[2]}: restore granted abilities and remeasure.`;
    const linked = row.ref === match[1] || gap;
    if (host && linked && capabilityView(host, now).capabilities.includes('base') &&
        (!match[2] || ((gap ? healBundleView : capabilityView)(host, now).bundles.includes(match[2]) && Number.isFinite(Date.parse(match[3]!)) && Date.parse(match[3]!) >= row.submitted && Date.parse(match[3]!) <= now))) return;
  }
  throw Error('Host readiness evidence unavailable; use verified cleanup evidence for stale incidents');
}
