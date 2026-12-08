import { expect, test } from 'bun:test';
import { resolveBackupTargets } from '../../../../scripts/hq-survival-backup-graph.js';

test('Guardian graph tags determine backup targets', () => {
  const graph = [
    { host: 'backup-host', path: 'release/0.4.x/features.sqlite', tags: ['backup'] },
    { host: 'other-host', path: 'data/critpath-prepared-copy', tags: ['backup', 'important'] },
    { host: 'backup-host', path: 'release/0.4.x/critpath-prepared', tags: ['backup'] },
    { host: 'backup-host', path: 'release/0.4.x/critpath-prepared/chunk', tags: ['backup'] },
    { host: 'backup-host', path: 'other', tags: [] },
  ];
  expect(resolveBackupTargets(graph)).toEqual([
    { host: 'backup-host', path: 'release/0.4.x/features.sqlite' },
    { host: 'other-host', path: 'data/critpath-prepared-copy' },
  ]);
});
