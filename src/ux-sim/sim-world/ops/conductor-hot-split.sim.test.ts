import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('the conductor split emits one seven-day measurement for the board cell', async () => {
  const cell = 'HOT-FILE-SPLIT-CONDUCTOR-352650';

  const docs = new URL('../../../../docs/conductor/', import.meta.url);
  const [conductor, archive] = await Promise.all([
    Bun.file(new URL('CONDUCTOR.md', docs)).text(),
    Bun.file(new URL('CONDUCTOR-ROADMAP-ARCHIVE.md', docs)).text(),
  ]);
  const archivedSection = '### NEXUS-WEB-STABLE —';
  expect(conductor).not.toContain(archivedSection);
  expect(conductor).toContain('(CONDUCTOR-ROADMAP-ARCHIVE.md#conductor-stages-0242-0245)');
  expect(archive).toContain(archivedSection);
  expect(archive).toContain('<a id="conductor-stages-0242-0245"></a>');

  const runDir = mkdtempSync(join(tmpdir(), 'conductor-hot-split-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'ops', seed: 1, engine: 'graph', only: cell, runDir,
      packRoot: worlds,
      expectFile: join(worlds, 'expect', 'ops', 'conductor-hot-split.json'),
      expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario: cell })]);
    const events = readFileSync(join(runDir, cell, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const measurements = events.filter(({ kind, data }) => kind === 'feature-overlap.hot-split' && data.event === 'measured');
    expect(measurements).toEqual([expect.objectContaining({
      kind: 'feature-overlap.hot-split',
      data: expect.objectContaining({
        cell,
        file: 'docs/conductor/CONDUCTOR.md',
        before: 19.27,
        after: 0.849,
        decreased: true,
        at: '2026-12-11T00:00:00.000Z',
      }),
    })]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
