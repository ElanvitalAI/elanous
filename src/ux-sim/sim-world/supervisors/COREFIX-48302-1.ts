import { strict as assert } from 'node:assert';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveWorkNext, liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { liveSeatRoles, seatRuleOf } from '../../../kit/seat-area/index.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { addItem } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48302-1', title: 'A hand remains a hand when the workspace ladder calls it a coordinator',
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try {
      const version = '9.9.21', hand = 'HAND-01', cell = 'COREFIX-48302-CELL';
      addItem(version, { id: cell, title: 'Repair docs/example.md', priority: 'P0', doneCriterion: 'docs/example.md repaired' });
      const makeContext = () => liveWorkNextContext(Date.now(), { readOpenPrs: () => [], newestPrs: () => [], receipts: () => [], verdicts: () => [], lanes: () => undefined, active: () => new Map(), mergeLog: () => ({ log: '', shallow: false }) });
      // A workspace journal can make the hand its coordinator even though YAML declares it a hand.
      const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: hand, seats: [] }] });
      assert.equal(seatRuleOf(hand, liveSeatRoles().policy).rule.kind, 'hand');
      assert.equal(ladder.depthOf(hand), 2);
      const context = () => ({ ...makeContext(), ladder });
      const result = liveWorkNext(hand, { version, ctx: context() });
      ctx.recorder.event('hand-pull', { code: result.code, line: result.line });
      assert.equal(result.code, 0, JSON.stringify(result));
      assert.equal(result.code === 0 && result.cell.id, cell);
      const again = liveWorkNext(hand, { version, ctx: context() });
      assert.equal(again.code, 4, again.line);
      const coordinator = liveWorkNext('OP', { version, ctx: context() });
      assert.equal(coordinator.code, 3, coordinator.line);
      assert.match(coordinator.line, /coordinators cannot pull hand cells/u);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error instanceof Error ? error.stack ?? error.message : error), 'hand role pull');
    } finally {
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
