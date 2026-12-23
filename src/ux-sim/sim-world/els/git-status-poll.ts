import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElsCore } from '../../../els/core.js';
import { createGitLabels, type GitLabel } from '../../../els/git-label.js';
import { emptyJournal } from '../../../els/space.js';
import type { SimWorldScenario } from '../types.js';

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIDE-SERVE-GIT-STATUS-POLL',
  title: 'Pane listings share a worktree badge and refresh after a staged edit within the Git budget',
  async run(ctx) {
    const root = join(realpathSync(ctx.universeRoot), 'checkout');
    const subdir = join(root, 'src');
    const index = join(root, '.git', 'index');
    mkdirSync(join(root, '.git'), { recursive: true });
    mkdirSync(subdir, { recursive: true });
    writeFileSync(index, 'clean');

    let at = 0;
    const calls: Array<{ at: number; root: string }> = [];
    const gitLabels = createGitLabels(async (checkout): Promise<GitLabel> => {
      calls.push({ at, root: checkout });
      return { branch: 'main', ahead: 0, behind: 0, root: checkout,
        dirty: readFileSync(join(checkout, '.git', 'index'), 'utf8') === 'staged' };
    }, () => at);
    const journal = emptyJournal();
    journal.workspaces.push({ id: 'ws', name: 'Workspace', rootCwd: root, purpose: '', host: '' });
    for (const [i, cwd] of [root, subdir].entries()) {
      const paneId = `pane-${i}`;
      const tabId = `tab-${i}`;
      journal.tabs.push({ id: tabId, workspaceId: 'ws', label: paneId, focusPaneId: paneId });
      journal.panes.push({ id: paneId, tabId, kind: 'pty', title: paneId, cwd, command: [],
        state: 'idle', restore: 'none', ptyId: '', scrollback: '' });
    }
    const core = createElsCore({
      load: () => journal,
      save: () => {},
      spawn: () => { throw new Error('Unexpected PTY spawn'); },
      mailBadges: () => new Map(),
      gitLabels,
    });
    const start = core.start();
    if (start) return { ok: false, reason: 'Side server core failed to start', diff: start.message };

    const listing = () => (JSON.parse(core.list().message) as { panes: { git?: GitLabel }[] }).panes;
    const cleanBeforeEdit: boolean[] = [];
    const dirtyAfterRefresh: boolean[] = [];
    for (; at <= 60_000; at += 3_000) {
      if (at === 27_000) {
        writeFileSync(index, 'staged');
        ctx.recorder.event('git.index.changed', { at });
        await new Promise<void>((resolve) => setTimeout(resolve, 200)); // the filesystem event is real time, the listings are not
      }
      const panes = listing();
      if (at === 27_000) cleanBeforeEdit.push(...panes.map((pane) => pane.git?.dirty === false));
      if (at === 33_000) dirtyAfterRefresh.push(...panes.map((pane) => pane.git?.dirty === true));
      await settle();
    }
    ctx.recorder.event('git.status.refreshes', { calls, cleanBeforeEdit, dirtyAfterRefresh });
    const expected = [0, 30_000]; // event-driven since #43482: no change after the edit, no third probe
    const ok = calls.length === expected.length
      && calls.every((call, i) => call.at === expected[i] && call.root === root)
      && cleanBeforeEdit.length === 2 && cleanBeforeEdit.every(Boolean)
      && dirtyAfterRefresh.length === 2 && dirtyAfterRefresh.every(Boolean);
    return ok ? { ok: true } : { ok: false, reason: 'Badge refresh or Git budget mismatch',
      diff: JSON.stringify({ calls, cleanBeforeEdit, dirtyAfterRefresh }) };
  },
}];
