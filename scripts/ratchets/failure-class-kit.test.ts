import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The light gate discovers this file via scripts/ratchets/*.test.ts.
test('CLASSIFY-FAILURE-KIT-ONE keeps terminal cause selection in the kit', () => {
  for (const [name, readsLedger] of [['run-doctor', true], ['autopsy', true], ['run-supervisor', false]] as const) {
    const source = readFileSync(join(import.meta.dir, '../../src/loop-agent/bodies', `${name}.ts`), 'utf8');
    expect(source).toMatch(/from ['"]\.\.\/\.\.\/kit\/failure-class\/run\.js['"]/u);
    expect(source).toMatch(/\bclassifyRunFailure\(/u);
    if (readsLedger) expect(source).toMatch(/\brunFailureEvidence\(/u);
    expect(source).not.toMatch(/\b(?:lastNodeOutcome|terminal!?\??\.cls)\b/u);
  }
});
