// Done-when: the loop-view age refresh policy is at least 30 seconds, leaving file events to trigger updates.
// Done-when: reconciliation closes an obsolete view in another workspace without opening a duplicate.
// Done-when: reconciliation closes the extra view when two live views of the same agent occupy its workspace.
// Synthetic file notifications exercise the production terminal dispatch and loop view session.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { boardRefreshes } from '../../../tui/board-terminal.js';
import { loopViewBoardOptions, loopViewSession } from '../../../loop-agent/v3/loop-view-cli.js';
import { loadLoopViewPolicy, placeLoopViewTabs, planLoopViewTabs, readLoopViewTabs, writeLoopViewTab } from '../../../loop-agent/v3/loop-view.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-VIEW-CPU-DIET',
  title: 'Loop view refresh cadence and duplicate reconciliation',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    mkdirSync(root, { recursive: true });
    writeLoopViewTab(root, { agent: 'steward-mail', open: true });
    const declarations = placeLoopViewTabs(readLoopViewTabs(root), () => 'OP');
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
    const home = join(root, 'loop-agents', 'steward-mail');
    const msgPath = join(root, 'msg', 'messages.db');
    let collects = 0;
    let loads = 0;
    const session = loopViewSession({
      target: 'steward-mail', stateRoot: root, cardsRoot: resolve(import.meta.dir, '../../../../graphs/loop-agents'), policy,
      mail: { unread: () => { collects++; return { count: 0, rows: [] }; }, sent: () => [] },
      history: { key: () => 'unchanged', load: async () => { loads++; return null; } },
    });
    session.refresh();
    await session.historyReady();
    const initialCollects = collects;
    const options = loopViewBoardOptions(policy, () => home, msgPath, ['COS']);
    let painted = 0;
    let didPaint: () => void = () => {};
    const watch = boardRefreshes(session, options, () => { session.frame(100, 24); painted++; didPaint(); }, () => {});
    try {
      await watch.tick();
      await watch.tick();
      if (initialCollects !== 1 || collects !== initialCollects || painted !== 2)
        return { ok: false, reason: 'age ticks must paint without collecting', diff: JSON.stringify({ initialCollects, collects, painted }) };

      painted = 0;
      const eventPaint = new Promise<void>(resolve => { didPaint = resolve; });
      for (let n = 0; n < 50; n++) {
        watch.event(join(root, 'msg'), 'messages.db-wal');
        watch.event(join(root, 'msg', 'inbox'), 'OTHER.bell');
      }
      if (collects !== initialCollects || painted !== 0) return { ok: false, reason: 'unrelated mail must not repaint', diff: JSON.stringify({ collects, painted }) };
      for (let n = 0; n < 50; n++) watch.event(join(root, 'msg', 'inbox'), 'COS.bell');
      const completed = await Promise.race([eventPaint.then(() => true), Bun.sleep(options.debounceMs! + 500).then(() => false)]);
      await session.historyReady();
      ctx.recorder.event('loop-view-refresh', { collects, loads, watchPaints: painted });
      if (!completed || collects !== initialCollects + 1 || loads !== 1 || Number(painted) !== 1)
        return { ok: false, reason: 'the agent mail burst must collect and paint once with cached history',
          diff: JSON.stringify({ completed, collects, loads, painted }) };
      return { ok: true };
    } finally {
      watch.close();
    }
  },
}];
