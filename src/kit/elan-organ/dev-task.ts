import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { LedgerRow } from '../../land-graph/land-graph.js';
import { addItem, type ChecklistAddInput } from '../../release-loop/checklist.js';
import { liveWorkingVersion } from '../../release-loop/working-version.js';
import { crossVersionStatusMap } from '../../release-loop/feature-store.js';
import { aggregateMissingOrgans, readMissingOrgans, type MissingOrganRow } from '../elan-resident/contract.js';

export interface DevTaskSubmission {
  readonly cell: string;
  readonly prs: readonly number[];
}

export interface MissingOrganBoard {
  has(id: string): boolean;
  add(cell: ChecklistAddInput): void;
  /** ELAN-MISSING-ORGAN-TO-CELL: open (not done) cells whose id starts with this prefix · absent = 0 (no cap reading). */
  openWithPrefix?(prefix: string): number;
}

/** graphs/policies/elan-missing-organ-cells.yaml — when another Elan's repeated gap becomes a cell. */
export interface MissingOrganCellPolicy { readonly repeatMin: number; readonly windowH: number; readonly sources: readonly string[]; readonly openPerAgentMax: number }
export const missingOrganCellPolicyPath = (repo = resolve(import.meta.dir, '../../..')): string => join(repo, 'graphs', 'policies', 'elan-missing-organ-cells.yaml');
export function parseMissingOrganCellPolicy(text: string): MissingOrganCellPolicy {
  const j = parse(text) as Record<string, unknown> | null;
  const n = (k: string): number => { const v = j?.[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v < 1) throw new Error(`elan-missing-organ-cells.yaml: ${k} must be a number ≥ 1`); return v; };
  const sources = Array.isArray(j?.sources) ? (j!.sources as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  if (!sources.length) throw new Error('elan-missing-organ-cells.yaml: sources must list at least one source');
  return { repeatMin: n('repeat_min'), windowH: n('window_h'), sources, openPerAgentMax: n('open_per_agent_max') };
}
/** The cell door's core-edge-proof (goal-contract@1 · sim ⊕ edges ⊕ universe): the core, the edge and the synthetic event all name the
 *  builder's planned scene `supervisors/GOAL-<id>-PROOF` (status new — the builder writes it with the organ) · done = that scene runs. */
const gapProofCommand = (id: string): string => `bun test -t 'GOAL-${id}-PROOF'`;
function gapContract(id: string, agent: string, organ: string): NonNullable<ChecklistAddInput['contract']> {
  const scene = { kind: 'sim' as const, ref: `supervisors/GOAL-${id}-PROOF`, status: 'new' as const };
  return {
    contract: 'goal-contract@1' as const,
    core: [{ id: 'C1', claim: `${agent} has an action for the breach it named «${organ}» and stops naming it`, security4: 'none' as const,
      proof: scene }],
    sim: { device: 'supervisors' as const, status: 'exists' as const },
    edges: [{ id: 'E1', case: `The breach recurs and the table still has no ${organ} row`, expect: 'pinned' as const, proof: scene }],
    universe: [{ id: 'U1', universe: 'test' as const, event: `A synthetic breach that once made ${agent} name ${organ} offers an action in its table`, proof: scene }],
  } as NonNullable<ChecklistAddInput['contract']>;
}
const isDevMission = (agent: string): boolean => agent === 'organ:dev-mission' || /^elan-dev-mission-\d+$/.test(agent);
const agentKey = (agent: string): string => agent.toUpperCase().replace(/[^A-Z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 24) || 'ELAN';

export type MissingOrganRegistration =
  | { readonly status: 'idle' }
  | { readonly status: 'registered' | 'retry'; readonly cell: string; readonly reason?: string };

// The missing-organ ledger provides evidence, and the release board is the durable registration receipt.
// Register one development gap per tick. A failed board write leaves the same gap eligible for retry.
export function registerNextMissingOrgan(
  rows: readonly MissingOrganRow[], board: MissingOrganBoard, policy: MissingOrganCellPolicy | null = null, nowMs: number = Date.now(),
): MissingOrganRegistration {
  const valid = (row: MissingOrganRow): boolean => row.organ.trim() !== '' && typeof row.why === 'string' && row.why.trim() !== '' && Number.isFinite(Date.parse(row.at));
  const gaps = aggregateMissingOrgans(rows.filter(row => isDevMission(row.agent) && valid(row)));
  for (const gap of gaps) {
    // Instance numbers are execution identities; every instance of the template shares its capability gap.
    const agent = gap.agent.startsWith('elan-dev-mission-') ? 'dev-mission' : gap.agent;
    const key = createHash('sha256').update(JSON.stringify([agent, gap.organ])).digest('hex').slice(0, 20).toUpperCase();
    const id = `ELAN-DEV-GAP-${key}`;
    try {
      if (board.has(id)) continue;
      board.add({
        id, dispatchKind: 'code',
        title: `Restore ${gap.organ} for ${agent}`,
        body: `Reproduce the recorded capability gap in the development mission and restore the missing capability.`,
        doneCriterion: `A targeted regression test replays the recorded gap and verifies that ${gap.organ} can act.`,
        source: `${gap.agent} · ${gap.lastAt} · ${gap.why}`,
        doneProof: { universe: 'test', command: gapProofCommand(id) }, contract: gapContract(id, agent, gap.organ),
        origin: { by: 'generator', generator: 'elan-organ-dev-task', purpose: 'work' },
      });
      return { status: 'registered', cell: id };
    } catch (error) {
      // The board door rejects duplicate ids transactionally, including collisions across versions.
      return { status: 'retry', cell: id, reason: error instanceof Error ? error.message : String(error) };
    }
  }
  // ELAN-MISSING-ORGAN-TO-CELL: any other Elan — a gap its brain named repeat_min times inside window_h is one cell (the fleet's goal
  // supply) · owner = that Elan's address · at most open_per_agent_max open gap cells per Elan (synonyms do not flood the board)
  if (!policy) return { status: 'idle' };
  const since = nowMs - policy.windowH * 3_600_000;
  const others = aggregateMissingOrgans(rows.filter(row => !isDevMission(row.agent) && policy.sources.includes(row.source) && valid(row)), since)
    .filter(g => g.count >= policy.repeatMin && !g.organ.endsWith(':unassigned'));
  for (const gap of others) {
    const prefix = `ELAN-GAP-${agentKey(gap.agent)}-`;
    const key = createHash('sha256').update(JSON.stringify([gap.agent, gap.organ])).digest('hex').slice(0, 16).toUpperCase();
    const id = `${prefix}${key}`;
    try {
      if (board.has(id)) continue;
      if ((board.openWithPrefix?.(prefix) ?? 0) >= policy.openPerAgentMax) continue;
      board.add({
        id, dispatchKind: 'code', owner: agentKey(gap.agent),
        title: `Restore ${gap.organ} for ${gap.agent} (brain named it ${gap.count}× in ${policy.windowH}h)`,
        body: `The ${gap.agent} Elan's brain kept answering «missing organ ${gap.organ}» — its closed choice table had no action for the breach. Build the organ as a declared action of that Elan (agent.yaml / policy YAML ⊕ a shared executor kind — no per-agent TS) and put it in the table, or show which existing action covers it and teach the table that row.`,
        doneCriterion: `A sim scene replays «${gap.why.slice(0, 120)}» and the Elan's table offers an action that moves the breached KPI; the brain stops naming ${gap.organ}.`,
        source: `${gap.agent} · ${gap.count}× · ${gap.firstAt} → ${gap.lastAt} · ${gap.kpis.join(',')} · ${gap.why}`.slice(0, 600),
        // the proof: the brain no longer names this organ in the window (the missing-organ list is the reading)
        doneProof: { universe: 'test', command: gapProofCommand(id) }, contract: gapContract(id, gap.agent, gap.organ),
        origin: { by: 'generator', generator: 'elan-organ-dev-task', purpose: 'work' },
      });
      return { status: 'registered', cell: id };
    } catch (error) {
      return { status: 'retry', cell: id, reason: error instanceof Error ? error.message : String(error) };
    }
  }
  return { status: 'idle' };
}

export function registerLiveDevTaskGap(stateRoot: string, version?: string): MissingOrganRegistration {
  const rows = readMissingOrgans(stateRoot);
  if (!rows.length) return { status: 'idle' };
  const board = crossVersionStatusMap();
  let policy: MissingOrganCellPolicy | null = null;
  try { policy = parseMissingOrganCellPolicy(readFileSync(missingOrganCellPolicyPath(), 'utf8')); } catch { policy = null; }   // no policy = dev-mission gaps only
  return registerNextMissingOrgan(rows, {
    has: id => board.has(id),
    add: cell => { addItem(version ?? liveWorkingVersion().version, cell); },
    openWithPrefix: prefix => [...board].filter(([id, st]) => id.startsWith(prefix) && st !== 'done' && st !== 'green').length,
  }, policy);
}

/** A cohort names its submissions before outcomes are read. Only live landing receipts count. */
export function measureDevTaskLandings(cohort: readonly DevTaskSubmission[], ledger: readonly LedgerRow[]) {
  const landedPrs = new Set(ledger.filter(row => row?.event === 'landed' && row.mode === 'live' && !row.synthetic).map(row => row.pr));
  const submitted = new Set(cohort.map(row => row.cell)).size;
  const allPrs = cohort.flatMap(row => row.prs);
  const valid = cohort.length === 10 && submitted === 10 && cohort.every(row => row.cell.trim()) &&
    allPrs.every(pr => Number.isSafeInteger(pr) && pr > 0) && new Set(allPrs).size === allPrs.length;
  const landed = valid ? cohort.filter(row => row.prs.some(pr => landedPrs.has(pr))).length : 0;
  return { submitted, landed, passed: valid && landed >= 7 };
}
