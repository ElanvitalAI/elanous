import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, claimItem, listChecklist } from '../../../release-loop/checklist.js';
import { liveCellLeases } from '../../../kit/cell-busy/leases-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-CHECKLIST-CLAIM-OWNERLESS-PROOF',
  title: 'OP can claim an ownerless checklist cell while another seat cannot steal an owned cell',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'ownerless-claim-'));
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const track = process.env.ELANOUS_TRACK;
    try {
      setElanousConfigDir(root);
      process.env.ELANOUS_TRACK = 'OP';
      const version = '9.9.18';
      addItem(version, { id: 'SIM-FREE', title: 'Free', dispatchKind: 'ops' });
      addItem(version, { id: 'SIM-OWNED', title: 'Owned', dispatchKind: 'ops', owner: 'TC' });
      const result = claimItem(version, 'SIM-FREE', 'MK');
      process.env.ELANOUS_TRACK = 'MK';
      const board = listChecklist(version);
      const item = board.items.find(i => i.id === 'SIM-FREE');
      const row = board.history.find(h => h.id === 'SIM-FREE' && h.field === 'claim');
      if (item?.owner !== 'MK' || row?.from != null || row?.to !== 'MK' || result.lease?.outcome !== 'leased') {
        throw new Error(`ownerless claim was not recorded: ${JSON.stringify({ item, row, lease: result.lease })}`);
      }
      const leases = liveCellLeases(root);
      if (leases.get(`${version}\u0000SIM-FREE`)?.seat !== 'MK') {
        throw new Error(`claim is not visible to fleet lease reader: ${JSON.stringify(leases)}`);
      }
      let refused = false;
      try { claimItem(version, 'SIM-OWNED', 'MK'); } catch { refused = true; }
      if (!refused || listChecklist(version).items.find(i => i.id === 'SIM-OWNED')?.owner !== 'TC') {
        throw new Error('claim stole a cell owned by a different seat');
      }
      ctx.recorder.event('checklist.ownerless-claim', { owner: item.owner, claimFrom: row.from, claimTo: row.to, lease: result.lease.outcome, foreignOwnerRefused: refused });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'ownerless checklist claim invariant failed', diff: String(error) };
    } finally {
      if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
