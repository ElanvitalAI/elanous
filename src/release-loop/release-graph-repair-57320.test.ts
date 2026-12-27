import { expect, test } from 'bun:test';
import { cutWorktree, rehearsalSteps } from './release-graph-exec.js';

test('rehearsal accepts explicit PlanPaths at the graph boundary', () => {
  const repo = '/fixture/repo';
  const steps = rehearsalSteps('0.4.27', {
    rehearsalAt: '2026-12-24T00:00:00Z',
    cutAt: '2026-12-24T01:00:00Z',
    publishAt: '2026-12-24T02:00:00Z',
  }, { notesFile: '/fixture/rehearsal/notes.md', prepDir: '/fixture/rehearsal/prep' }, {
    repo,
    railHqHost: null,
    pregateHosts: [],
  });
  const cut = steps.find(step => step.id === 'cut');
  expect(cut?.cmd).toContain(`git worktree add --detach ${repo}/.claude/wt/release-0.4.27-rehearsal`);
  expect(cutWorktree('0.4.27', { repo, worktree: '/fixture/cut' })).toBe('/fixture/cut');
});
