import { expect, test } from 'bun:test';
import { userFolderNoGit } from './user-folder-no-git.js';

test('USER-FOLDER-NO-GIT: plain folder → chat write → organ delivered → shelf shows artifacts → memory saved · git calls 0', async () => {
  const r = await userFolderNoGit();
  expect([r.ok, r.reason ?? '']).toEqual([true, '']);
  expect(r.observed.gitCalls).toEqual([]);
  expect((r.observed.shelf as { titles: string[] }).titles).toEqual(['report.brief', 'research.notes']);
}, 60_000);
