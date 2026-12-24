import { afterEach, expect, test } from 'bun:test';
import { isUndoProductPath } from './product-path.js';

const originalEnv = { ...process.env };
afterEach(() => { process.env = { ...originalEnv }; });

test('undo measurements reject scenes, tests, fixtures and documents', () => {
  for (const path of ['src/core.ts', 'apps/web/index.ts', 'graphs/work/example.yaml', 'scripts/build.sh']) expect(isUndoProductPath(path)).toBe(true);
  for (const path of ['src/ux-sim/world.ts', 'src/a.test.ts', 'src/a-test.ts', 'src/tests/helper.ts', 'src/fixtures/example.ts',
    'src/__fixtures__/example.ts', 'src/kit/example.fixture.ts', 'src/kit/example-fixture.ts', 'docs/example.md', 'README.md']) expect(isUndoProductPath(path)).toBe(false);
});
