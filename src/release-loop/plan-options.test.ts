import { expect, test } from 'bun:test';
import { releaseSteps } from './release-graph-exec.js';

test('release plan options expose the repository and cut worktree paths to the cut command', () => {
  const files = { notesFile: '/tmp/release/notes.md', prepDir: '/tmp/release/prepared' };
  const clock = { rehearsalAt: '2026-12-24T00:00:00Z', cutAt: '2026-12-24T01:00:00Z', publishAt: '2026-12-24T02:00:00Z' };
  const release = releaseSteps('0.4.27', clock, files, {
    repo: '/tmp/release/repo',
    worktree: '/tmp/release/cut',
    railHqHost: null,
    pregateHosts: [],
  });
  const cut = release.find(step => step.id === 'cut');
  expect(cut?.cmd).toContain('/tmp/release/repo');
  expect(cut?.cmd).toContain('/tmp/release/cut');
});
