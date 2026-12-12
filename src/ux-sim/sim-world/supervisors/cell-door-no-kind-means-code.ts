// SIM-WORLD supervisors · CELL-DOOR-NO-KIND-MEANS-CODE (0.4.13 P0).
// Done-when: the cell door applies the code contract check to a cell with no dispatchKind (the same default the conductor uses),
// so a contractless placeable cell is refused at add time, not at conductor verify.
//
// S: 12-12 감사 — core-edge-proof skipped a cell with no dispatchKind; the fleet conductor (board.eligible.unset_dispatch_kind) and
//    supply-refill take that cell as code → 957 contractless 0.4.13 yellows · 81 goal-rejected rows in 24h at conductor verify.
// Drives the REAL store door (release-loop/checklist addItem · setItem → cellDoor → principles-lint) in an isolated config dir, and
// the REAL conductor write ⊕ verify over a legacy contractless cell. Every expectation is a literal.
//   C1  a declared writer's (CLI hand) kind-less cell without a contract → refused at add, naming core-edge-proof · nothing stored
//   C2  the same cell with a complete goal-contract@1 → stored · an ops cell without a contract → stored (not a code cell)
//   E1  a done-when set on an EXISTING kind-less contractless cell (the 957) is not refused by the contract rule (this PR moves none)
//   U1  that legacy cell, read by the conductor, is refused at verify («배치 불가 · 계약 없음») — never launched
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { pickCandidates, verifyGoal, writeGoal } from '../../../kit/fleet-conductor/index.js';
import { PrinciplesRefusedError } from '../../../kit/principles-lint/live.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const V = '9.13.0';
const proof = { universe: 'test', command: 'bun test src/kit/principles-lint/core-edge-proof.test.ts' };
const hand = { by: 'hand' as const, via: 'cli' };

export interface NoKindResult {
  readonly noKind: string;
  readonly withContract: string;
  readonly opsNoContract: string;
  readonly stored: string[];
  readonly legacySet: string;
  readonly legacyVerify: string[];
}

const outcome = (fn: () => unknown): string => {
  try { fn(); return 'stored'; } catch (e) { return e instanceof PrinciplesRefusedError ? `refused ${e.findings.map(f => f.rule).join(',')}` : `error ${String(e).slice(0, 200)}`; }
};

export function runNoKindScene(root: string): NoKindResult {
  const old = getElanousConfigDirOverride();
  setElanousConfigDir(join(root, 'cell-door-no-kind'), 'programmatic');
  try {
    const noKind = outcome(() => addItem(V, { id: 'NK-BARE', title: 'kind-less code cell', origin: hand, doneProof: proof }));
    const withContract = outcome(() => addItem(V, { id: 'NK-CONTRACT', title: 'kind-less cell with contract', origin: hand, doneProof: proof, contract: simCellContract('NK-CONTRACT') }));
    const opsNoContract = outcome(() => addItem(V, { id: 'NK-OPS', title: 'ops cell', dispatchKind: 'ops', origin: hand, doneProof: proof }));
    // a legacy cell written before the door (no origin = no declared writer — how the 957 sit on the board)
    addItem(V, { id: 'NK-LEGACY', title: 'legacy contractless cell', priority: 'P0' });
    const legacySet = outcome(() => setItem(V, 'NK-LEGACY', { doneCriterion: 'focused exit 0', doneProof: proof, origin: hand }, 'OP'));
    const policy = loadFleetConductorPolicy();
    const legacy = listChecklist(V).items.filter(x => x.id === 'NK-LEGACY').map(x => ({ ...x, status: 'yellow' }));
    const [cand] = pickCandidates(V, legacy, new Set(), policy, 1, Date.parse('2026-12-12T05:00:00Z'));
    const legacyVerify = cand ? verifyGoal(cand.id, writeGoal(cand, 'Do it.', policy), policy).map(e => e.split(' — ')[1] ?? e) : ['not picked'];
    return { noKind, withContract, opsNoContract, stored: listChecklist(V).items.map(x => x.id).sort(), legacySet, legacyVerify };
  } finally {
    resetElanousConfigDir();
    if (old) setElanousConfigDir(old, 'programmatic');
  }
}

const EXPECTED: NoKindResult = {
  noKind: 'refused core-edge-proof',
  withContract: 'stored',
  opsNoContract: 'stored',
  stored: ['NK-CONTRACT', 'NK-LEGACY', 'NK-OPS'],
  legacySet: 'stored',
  legacyVerify: ['the cell has no complete goal-contract@1 on the board'],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-DOOR-NO-KIND-MEANS-CODE',
  title: 'A kind-less cell is a code cell at the door: refused at add without a contract · the legacy contractless cells stay refused at verify',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = runNoKindScene(ctx.universeRoot);
    ctx.recorder.event('cell-door.no-kind-means-code', { ...got });
    return JSON.stringify(got) === JSON.stringify(EXPECTED)
      ? { ok: true }
      : { ok: false, reason: 'cell door no kind', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
