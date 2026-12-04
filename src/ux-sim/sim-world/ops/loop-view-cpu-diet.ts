// Done-when: the loop-view age refresh policy is at least 30 seconds, leaving file events to trigger updates.
// Done-when: reconciliation closes an obsolete view in another workspace without opening a duplicate.
// Done-when: reconciliation closes the extra view when two live views of the same agent occupy its workspace.
// The policy check is a refresh-cadence proxy, not a CPU measurement. Hand identity and launch health are not covered.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadLoopViewPolicy, planLoopViewTabs, readLoopViewTabs, writeLoopViewTab } from '../../../loop-agent/v3/loop-view.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-VIEW-CPU-DIET',
  title: 'Loop view refresh cadence and duplicate reconciliation',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    mkdirSync(root, { recursive: true });
    writeLoopViewTab(root, { agent: 'steward-mail', ws: 'OP' });
    const declarations = readLoopViewTabs(root);
    const known = new Map([['steward-mail', 'COS']]);
    const command = ['eln', 'loop', 'view', 'steward-mail'];
    const policy = loadLoopViewPolicy();
    const moved = planLoopViewTabs(declarations, { panes: [
      { tab: 'current', workspace: 'OP', command },
      { tab: 'old', workspace: 'SUP', command },
    ] }, known);
    const duplicate = planLoopViewTabs(declarations, { panes: [
      { tab: 'current', workspace: 'OP', command },
      { tab: 'extra', workspace: 'OP', command },
    ] }, known);
    ctx.recorder.event('loop-view-diet', { ageRedrawSec: policy.ageRedrawSec, moved, duplicate });
    if (policy.ageRedrawSec < 30) return { ok: false, reason: 'loop view age refresh is faster than 30 seconds', diff: `ageRedrawSec=${policy.ageRedrawSec}, expected >=30` };
    if (JSON.stringify(moved) !== JSON.stringify({ open: [], close: [{ tab: 'old', agent: 'steward-mail' }] }))
      return { ok: false, reason: 'obsolete view in another workspace is not closed', diff: JSON.stringify(moved) };
    if (JSON.stringify(duplicate) !== JSON.stringify({ open: [], close: [{ tab: 'extra', agent: 'steward-mail' }] }))
      return { ok: false, reason: 'duplicate views in the same workspace are not closed', diff: JSON.stringify(duplicate) };
    return { ok: true };
  },
}];
