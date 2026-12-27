import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { dispatchChecklistAdd, dispatchChecklistSet } from '../../../skills/tools/ops-ledger.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-4E158827485F11D4A9CF',
  title: 'Checklist set preserves the pinned disposition and metadata',
  async run(ctx) {
    const track = process.env.ELANOUS_TRACK;
    setElanousConfigDir(ctx.universeRoot);
    process.env.ELANOUS_TRACK = 'OP';
    try {
      const added = await dispatchChecklistAdd({ dispatchKind: 'decision', id: 'F1', title: 'fill', version: '9.9.8', owner: 'OP', priority: 'P0' });
      const before = listChecklist('9.9.8').items.find(item => item.id === 'F1');
      const set = await dispatchChecklistSet({ id: 'F1', version: '9.9.8', status: 'yellow', evidence: 'Five messages checked', owner: 'OP', disposition: 'move', kind: 'postpub', dispatchKind: 'ops', priority: 'P2', deadlineVersion: '9.9.8', predecessors: [], ceoMinutes: 0, ceoDate: '', accelerator: false, refs: [] });
      const after = listChecklist('9.9.8').items.find(item => item.id === 'F1');
      ctx.recorder.event('checklist', { added: added.ok, before, set: set.ok, after });
      if (!added.ok || !set.ok || before?.disposition !== 'block' || after?.disposition !== 'block' || after.status !== 'yellow' || after.evidence !== 'Five messages checked' || after.owner !== 'OP' || after.priority !== 'P0' || after.dispatchKind !== 'decision' || after.kind !== undefined || after.ceoMinutes !== undefined)
        return simWorldFailure('Checklist set failed to preserve the pinned cell metadata');
      return { ok: true };
    } finally {
      if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
      resetElanousConfigDir();
    }
  },
}];
