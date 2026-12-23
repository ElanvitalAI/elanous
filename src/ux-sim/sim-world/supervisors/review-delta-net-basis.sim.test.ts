import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deltaWithdrawals, findingCodeTokens, scopeRemovedTokens } from '../../../agent-substrate/review-delta-net-basis.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { runNetBasisFixture } from './review-delta-net-basis.js';

const temps: string[] = [];
afterEach(() => { while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true }); });
const PACK_ROOT = join(import.meta.dir, '..', '..', 'worlds');

describe('REVIEW-DELTA-NET-BASIS', () => {
  test('withdrawal = interdiff deletions absent from main; deletions of main code stay unmarked', () => {
    const diff = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,1 @@\n-const mainLine = 1;\n-const prOnly = 2;\n }\n';
    expect(deltaWithdrawals(diff, () => 'const mainLine = 1;\n')).toEqual([{ file: 'a.ts', removed: 2, withdrawn: 1 }]);
    expect(deltaWithdrawals(diff, () => 'const mainLine = 1;\nconst prOnly = 2;\n')).toEqual([]);
    expect(deltaWithdrawals(diff, () => null)).toEqual([{ file: 'a.ts', removed: 2, withdrawn: 2 }]);
    expect(deltaWithdrawals(diff, () => undefined)).toEqual([]);
  });

  test('scope-removed clue only when the named code was PR-own and is gone; main-only names are untouched', () => {
    expect(findingCodeTokens('`deps.probeScript` · `src/a.ts:3` · `runCoreTurn()` · `gate.ts` · `ok`')).toEqual(['probeScript', 'runCoreTurn']);
    const prior = '+export function probeScript() {}\n+const keepMe = 1;\n';
    const now = '+const keepMe = 1;\n';
    expect(['`probeScript` 결함', '`keepMe` 결함', '`runCoreTurn` 결함'].map(f => scopeRemovedTokens(f, prior, now)))
      .toEqual([['probeScript'], [], []]);
  });

  test('real assembler: split → clue + FIXED + PASS · rename · cross-file move keep the carry · main edit stays judgeable', async () => {
    const root = mkdtempSync(join(tmpdir(), 'review-net-basis-'));
    temps.push(root);
    const split = await runNetBasisFixture(join(root, 'split'), 'split');
    expect(split.prompts).toHaveLength(1);
    expect(split.prompts[0]).toContain('판정 기준 = main 대비 PR 순변경');
    expect(split.prompts[0]).toContain('- src/gate.ts: 지운');
    expect(split.prompts[0]).toContain('앞 지적(직전 head must #1)');
    expect(split.prompts[0]).toContain('[단서: 지적 대상 `probeScript`');
    expect(split.result?.verdict).toBe('pass');
    const rename = await runNetBasisFixture(join(root, 'rename'), 'rename');
    expect(rename.result?.verdict).toBe('fail');
    expect(String(rename.result?.mustFix)).toContain('probeScript');
    const mainfix = await runNetBasisFixture(join(root, 'mainfix'), 'mainfix');
    expect(mainfix.prompts[0]).toContain('(철회 단서 · main 대비 동작으로 판정)');
    expect(mainfix.prompts[0]).not.toContain('회귀 아님');
    const move = await runNetBasisFixture(join(root, 'move'), 'move');
    expect(move.prompts[0]).toContain('인용 파일 `src/gate.ts` 를 지금 head 의 PR 이 더는 고치지 않음');
    expect(move.result?.verdict).toBe('fail');
    expect(String(move.result?.mustFix)).toContain('probeScript');
    const unread = await runNetBasisFixture(join(root, 'move-unread'), 'move-unread');
    expect(unread.prompts[0]).toContain('(직전 head 의 PR 파일 목록 미측정)');
    expect(unread.result?.verdict).toBe('fail');
    expect(String(unread.result?.mustFix)).toContain('probeScript');
  }, 60_000);

  test('scene passes on both engines', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'review-net-basis-sim-'));
    temps.push(runRoot);
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: PACK_ROOT, only: 'REVIEW-DELTA-NET-BASIS', seed: 1, engine: 'both',
      expectFile: join(PACK_ROOT, 'expect', 'supervisors', 'review-delta-net-basis.json'), expectBaseFile: null, runDir: join(runRoot, 's1'),
    });
    expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  }, 60_000); // five real-git review runs per engine
});
