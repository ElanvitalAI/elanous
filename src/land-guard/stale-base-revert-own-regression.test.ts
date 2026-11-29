import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectStaleBaseRevert, deletedRanges, parseDeclaredRemovals } from './stale-base-revert.js';

function repo(): { dir: string; run: (...a: string[]) => string; write: (f: string, body: string) => void; commit: (msg: string) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'stale-revert-'));
  const run = (...a: string[]): string => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } }).trim();
  run('init', '-q', '-b', 'main');
  return {
    dir, run,
    write: (f, body) => writeFileSync(join(dir, f), body),
    commit: (msg) => { run('add', '-A'); run('commit', '-q', '-m', msg); return run('rev-parse', 'HEAD'); },
  };
}

const twelve = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima'];

test('own rewrite is refused with a filled declaration candidate, not automatically declared', () => {
  const r = repo();
  try {
    r.write('a.ts', 'base\n'); r.commit('base');
    r.write('a.ts', `base\n${twelve.join('\n')}\n`); r.commit('feat: prior (#9001)');
    r.run('checkout', '-q', '-b', 'feature');
    r.write('a.ts', 'base\nreplacement\n'); r.commit('refactor: rewrite');
    const result = detectStaleBaseRevert(r.dir, 'main', 'feature');
    expect(result.ok).toBe(false);
    expect(result.card).toContain('의도된 삭제: a.ts (PR 수정으로 기존 줄 대체; 의도 확인 후 사용)');
    expect(result.card).toContain(r.run('rev-parse', 'feature'));
    expect(result.card).toContain('승인 아님');
    expect(result.card).toContain('HEAD 변경 시 후보 무효');
    expect(result.hits.map((hit) => hit.file)).toEqual(['a.ts']);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});
