import { expect, test } from 'bun:test';
import { simWorldScenarios as priorScenes } from './land-guard-archive-deps.js';
import { archiveFailureEvidence, simWorldScenarios } from './promise-kept-land-guard-archive-deps.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

test('missing original archive scene returns a complete failure', async () => {
  const scenes = priorScenes as SimWorldScenario[];
  const index = scenes.findIndex(scene => scene.id === 'LAND-GUARD-ARCHIVE-DEPS');
  expect(index).toBe(0);
  const [original] = scenes.splice(index, 1);
  try {
    const ctx = { recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({
      ok: false,
      reason: 'Original archive scene missing',
      diff: 'Expected LAND-GUARD-ARCHIVE-DEPS in the original archive scenes; it was missing',
    });
  } finally {
    scenes.splice(index, 0, original!);
  }
});

test('archive fault evidence detects a removed path and a failed dependency read', () => {
  const sources: Record<string, string> = {
    'src/land-guard/guard.ts': "import '../git-fs/origin-url.js';",
    'src/git-fs/origin-url.ts': 'export {};',
  };
  const files = { exists: (p: string) => p in sources, read: (p: string) => sources[p]! };
  expect(archiveFailureEvidence(files, ['src/land-guard', 'src/git-fs'], 'src/land-guard/guard.ts')).toEqual({
    missing: ['src/git-fs/origin-url.ts'],
    readFailure: 'Injected dependency read failure: src/git-fs/origin-url.ts',
  });
  expect(archiveFailureEvidence(files, ['src/land-guard'], 'src/land-guard/guard.ts')).toEqual({
    missing: ['src/git-fs/origin-url.ts'],
    readFailure: 'Injected dependency read failure: src/git-fs/origin-url.ts',
  });
});
