import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { ineligibleWhy } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { createChecklistSimForwardPort, liveDebtCellId, runSimForwardHoleChain } from '../../../release-loop/sim-forward-hole.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export async function runPlaceholderProofScene(root: string) {
  const old = getElanousConfigDirOverride();
  setElanousConfigDir(root, 'programmatic');
  try {
    const version = '9.13.0';
    const shared = { owner: 'TC', priority: 'P1' as const, origin: { by: 'generator' as const, generator: 'heal', purpose: 'work' as const }, body: 'The nightly check of host-a ended with code 1.', doneCriterion: 'The nightly check of host-a ends with code 0.' };
    addItem(version, { ...shared, origin: shared.origin, id: 'PROOF-PLACEHOLDER', title: 'Heal finding', dispatchKind: 'ops',
      doneProof: { universe: 'ops-synthetic', command: 'eln work who PROOF-PLACEHOLDER' } });
    addItem(version, { ...shared, origin: shared.origin, id: 'PROOF-COMMITTED', title: 'Contract-backed code work',
      contract: simCellContract('PROOF-COMMITTED') });
    // Terra must 1 — an older proofless -LIVE row (written before the door pinned it) is re-judged on the re-run
    addItem(version, { id: liveDebtCellId('PROOF-OLD'), title: 'old live debt', owner: 'TC', priority: 'P1', dispatchKind: 'ops' });
    addItem(version, { ...shared, origin: shared.origin, id: 'PROOF-OLD', title: 'Older contract-backed work', contract: simCellContract('PROOF-OLD') });
    const rerun = await runSimForwardHoleChain({
      hole: { cellId: 'PROOF-OLD', version, boundary: 'device', missingReason: 'device offline', device: 'supervisors', universe: 'test' },
      checklist: createChecklistSimForwardPort(),
      steps: [{ id: 'device-check', kind: 'hole', boundary: 'device', run: () => ({ ok: true, summary: 'synthetic device responded' }) }],
    });
    if (!rerun.ok) throw new Error(rerun.errors.join('; '));
    const debt = await runSimForwardHoleChain({
      hole: { cellId: 'PROOF-COMMITTED', version, boundary: 'device', missingReason: 'device offline', device: 'supervisors', universe: 'test' },
      checklist: createChecklistSimForwardPort(),
      steps: [{ id: 'device-check', kind: 'hole', boundary: 'device', run: () => ({ ok: true, summary: 'synthetic device responded' }) }],
    });
    if (!debt.ok) throw new Error(debt.errors.join('; '));
    const { items } = listChecklist(version);
    const pinned = items.find(item => item.id === 'PROOF-PLACEHOLDER');
    const committed = items.find(item => item.id === 'PROOF-COMMITTED');
    return {
      disposition: pinned?.disposition,
      refusalWithCodeKind: pinned && ineligibleWhy({ ...pinned, dispatchKind: 'code' }, loadFleetConductorPolicy(), Date.now()),
      contract: committed?.contract?.contract,
      contractDisposition: committed?.disposition,
      liveDebt: items.find(item => item.id === debt.liveDebt.id)?.disposition,
      oldLiveDebt: items.find(item => item.id === liveDebtCellId('PROOF-OLD'))?.disposition,
    };
  } finally {
    resetElanousConfigDir();
    if (old) setElanousConfigDir(old, 'programmatic');
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLACEHOLDER-PROOF-CELL-CREATORS',
  title: 'A programmatic cell with only a placeholder proof is pinned at the store door',
  async run(ctx) {
    const got = await runPlaceholderProofScene(ctx.universeRoot);
    ctx.recorder.event('cell-door.placeholder-proof', got);
    return got.disposition === 'block' && got.refusalWithCodeKind === 'disposition block'
      && got.contract === 'goal-contract@1' && got.contractDisposition === undefined && got.liveDebt === 'block'
      && got.oldLiveDebt === 'block'
      ? { ok: true } : { ok: false, reason: 'unexpected cell admission', diff: JSON.stringify(got) };
  },
}];
