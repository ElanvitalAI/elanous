import { expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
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
