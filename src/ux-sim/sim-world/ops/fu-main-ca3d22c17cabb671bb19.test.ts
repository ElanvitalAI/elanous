import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { identities } from './fu-main-ca3d22c17cabb671bb19.js';

test('identities parse nested names and ignore parentheses in strings and comments', () => {
  const result = identities('case.test.ts', `describe('outer )', () => { /* ) */ test('escaped \\'name', () => {}); });`);
  expect(result).toContain("case.test.ts > outer ) > escaped 'name");
  expect(result).toContain("outer ) > escaped 'name");
});

test('identities retain normal nested tests and ignore fake calls in strings', () => {
  const result = identities('case.test.ts', `const text = "test('fake', () => {})"; describe('suite', () => test('works', () => {}));`);
  expect(result).toContain('case.test.ts > suite > works');
  expect(result).not.toContain('fake');
});

test('the real ops scene keeps an unmatched identity unresolved', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'ops', seed: 1, engine: 'legacy',
      only: 'FU-MAIN-CA3D22C17CABB671BB19', expectBaseFile: null,
      stateRoot: root, runId: 'unmatched', isolate: 'inline' });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({
      expected: 'red',
      actual: 'fail',
      diffFirstLine: 'no matching identity for A70CC5E37C0D6FB27422',
      observedReason: 'failure remains unresolved',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
