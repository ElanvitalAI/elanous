// LATE-BOUND-SEAMS ratchet (TSC-RADIUS · OP 12-04) — a non-literal `require(x)` / `import(x)` removes its target from the
// TypeScript program (the chain cuts' radius win) and from type checking of that call. They stay rare and declared:
// graphs/policies/late-bound-seams.yaml lists every chain-cut seam (file · constant · target · the test that pins it). This test only
// checks that the registry rows are true; it does not cap the number of sites (대표 12-04 05:33 — no simple ceiling ratchets).
import { describe, expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { parse } from 'yaml';

const ROOT = join(import.meta.dir, '..', '..');
type Seam = { file: string; symbol: string; target: string; test: string; pr?: number; status: 'landed' | 'pending' };
const policy = parse(readFileSync(join(ROOT, 'graphs', 'policies', 'late-bound-seams.yaml'), 'utf8')) as { seams: Seam[] };

describe('late-bound seams', () => {
  test('every landed seam names a constant in its file, a target that exists, and an existing pinning test', () => {
    for (const s of policy.seams) {
      const src = existsSync(join(ROOT, s.file)) ? readFileSync(join(ROOT, s.file), 'utf8') : '';
      const present = src.includes(s.symbol);
      if (s.status === 'pending' && !present) continue; // its PR has not landed yet
      expect({ seam: s.symbol, present }).toEqual({ seam: s.symbol, present: true });
      const target = join(dirname(join(ROOT, s.file)), s.target).replace(/\.js$/, '.ts');
      expect({ seam: s.symbol, target: relative(ROOT, target), exists: existsSync(target) }).toEqual({ seam: s.symbol, target: relative(ROOT, target), exists: true });
      expect({ seam: s.symbol, test: s.test, exists: existsSync(join(ROOT, s.test)) }).toEqual({ seam: s.symbol, test: s.test, exists: true });
    }
  });
});
