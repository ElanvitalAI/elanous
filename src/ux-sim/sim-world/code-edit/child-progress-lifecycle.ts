import assert from 'node:assert/strict';
import { createChildTabs } from '../../../els/child-tabs.js';
import { createElsCore } from '../../../els/core.js';
import { elsJournalPath, loadJournal, saveJournal } from '../../../els/journal.js';
import { dispatchChild, type ElsRequest } from '../../../els/server.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-PROGRESS-LIFECYCLE',
  title: 'Streamed child progress remains visible through task completion',
  async run(ctx) {
    const journalPath = elsJournalPath(ctx.universeRoot);
    const core = createElsCore({
      load: () => loadJournal(journalPath),
      save: (journal) => saveJournal(journalPath, journal),
      spawn: () => { throw new Error('Child tab must stay virtual'); },
    });
    const tabs = createChildTabs({ core });
    const send = (request: Extract<ElsRequest, { op: 'child' }>) => dispatchChild(tabs, request);
    const id = ctx.scenarioId;
    const intermediate = 'Applied patch';
    const summary = 'Checks passed';

    try {
      assert.equal(send({ op: 'child', action: 'start', id, ws: 'SIM', cwd: ctx.universeRoot,
        source: 'subagent', label: 'Synthetic edit', immediateTab: true }).exitCode, 0);
      const pane = loadJournal(journalPath).panes.find((row) => row.kind === 'harness-child');
      assert.ok(pane);
      const { cols, rows } = core.paneSize(pane.id);
      const progress = (line: string) => send({ op: 'child', action: 'progress', id, line });
      assert.equal(progress(intermediate).exitCode, 0);
      assert.equal((await core.frame(pane.id)).message, intermediate);
      for (let row = 0; row < rows; row++) assert.equal(progress(`Check ${row}`).exitCode, 0);

      assert.equal(send({ op: 'child', action: 'end', id, ok: true, summary }).exitCode, 0);
      const completed = loadJournal(journalPath).panes.find((row) => row.id === pane.id);
      assert.equal(completed?.state, 'done');
      assert.ok(completed.scrollback.includes(intermediate));
      assert.equal(progress('Late progress').exitCode, 1);
      assert.deepEqual(loadJournal(journalPath).panes.find((row) => row.id === pane.id), completed);

      const live = await core.frame(pane.id);
      const history = await core.frame(pane.id, rows);
      assert.equal(live.exitCode, 0);
      assert.equal(history.exitCode, 0);
      const visible = live.message.replace(/^\[screen [^\]]*\]\n/, '').split('\n').slice(0, rows);
      if (!visible.some((line) => line.includes(summary))) {
        return { ok: false, diff: 'Completion summary is outside the visible panel' };
      }
      assert.ok(!live.message.includes(intermediate), 'Live panel should show the tail');
      assert.match(history.message, new RegExp(`^\\[screen ${cols}x${rows} scrolled-back=[1-9]\\d*\\]`));
      assert.ok(history.message.includes(intermediate), 'Scrollback must reveal the intermediate output');
      ctx.recorder.event('child-progress.completed', { state: completed.state, intermediate, summary });
      return { ok: true };
    } finally {
      tabs.dismiss(id);
      core.stopAll();
    }
  },
}];
