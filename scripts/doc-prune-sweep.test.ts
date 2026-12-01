import { describe, expect, test } from 'bun:test';
import { sweep } from './doc-prune-sweep.js';
import { runDocsRevision, runDocsStale } from '../src/cli/docs-cli.js';

const docs = [
  { path: 'docs/z.md', superseded: false },
  { path: 'docs/b.md', superseded: true },
  { path: 'docs/a.md', superseded: true },
];
function dependencies(failStale = false) {
  return {
    runDocsStale: (async (_path, opts, _root, overrides) => {
      expect(opts.axis).toBe('all');
      if (failStale) { overrides!.printError!('unavailable'); return 1; }
      overrides!.print!(JSON.stringify({ checked: 9, stale: 3, documents: docs })); return 0;
    }) as typeof runDocsStale,
    runDocsRevision: (async (path, _opts, _root, overrides) => {
      if (path === 'docs/b.md') { overrides!.printError!('history failure'); return 1; }
      overrides!.print!(JSON.stringify({ path, branch: 'equal' })); return 0;
    }) as typeof runDocsRevision,
  };
}
describe('read-only docs sweep', () => {
  test('prioritizes superseded signals, bounds work, and surfaces failures', async () => {
    const result = await sweep('/repo', 2, 0, dependencies());
    expect(result.candidates.map((c) => c.path)).toEqual(['docs/a.md', 'docs/b.md']);
    expect(result.remaining).toBe(1);
    expect(result.candidates[1].revisionError).toBe('history failure');
    expect(result.safety).toContain('not deletion evidence');
  });
  test('offset reaches remaining documents without implying completion', async () => {
    const result = await sweep('/repo', 2, 2, dependencies());
    expect(result.candidates.map((c) => c.path)).toEqual(['docs/z.md']);
    expect(result.remaining).toBe(0);
  });
  test('fails closed when stale assessment or bounds fail', async () => {
    await expect(sweep('/repo', 2, 0, dependencies(true))).rejects.toThrow('unavailable');
    await expect(sweep('/repo', 0)).rejects.toThrow('limit');
    await expect(sweep('/repo', 2, -1)).rejects.toThrow('offset');
  });
});
