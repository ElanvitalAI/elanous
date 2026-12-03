// DOC-L-NAMING-RULE (0.4.8 P2 · 내부 문서 `LOOP-GRAPH-CORE` 이름 규칙):
// Verifies that `lintBareL2Naming` (wired into `scripts/docs-lint.ts`) warns on bare `L2`,
// accepts explicitly qualified prefixes (`cap:L2`, `ARG-L2`/`ARG-H2`, `조직 L2`, `상세 L2`, `게이트 L2`, etc.),
// skips fenced code blocks, and confirms 0 violations across all `내부 문서 `*`` files.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { lintBareL2Naming } from './doc-lint.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const CONDUCTOR_DIR = join(REPO_ROOT, 'docs', 'conductor');

function walkMarkdown(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkMarkdown(full, out);
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

describe('DOC-L-NAMING-RULE: bare L2 naming lint + docs/conductor/ zero violations', () => {
  test('warns on bare L2 in prose, tables, and inline code', () => {
    const sample = [
      '# Sample',
      '기본 = L2 로 둔다.',
      '흐름 그래프 상한 L1~L2 에서 적용.',
      '| L2 감독자 | 설명 |',
      '단독 `L2` 표기는 모호하다.',
    ].join('\n');
    const warnings = lintBareL2Naming('docs/conductor/sample.md', sample);
    expect(warnings.map((w) => [w.rule, w.line])).toEqual([
      ['bare-l2-naming', 2],
      ['bare-l2-naming', 3],
      ['bare-l2-naming', 4],
      ['bare-l2-naming', 5],
    ]);
  });

  test('accepts qualified cap:L2, ARG-L2, 조직 L2, 상세 L2, 게이트 L2, meta-quotes, and fenced code blocks', () => {
    const sample = [
      '# Clean Sample',
      '구조 상한은 `cap:L0..L3`, `cap:L1~L2`, `cap:L2`, `cap: L2` 로 적는다.',
      'ARG 는 ARG-L2, ARG L2, ARG-H2 로 구분한다.',
      '조직 층은 조직 L0~L2, 조직 L2 감독자, org:L2 로 적는다.',
      '서피스 상세도는 상세 L0~L2, 상세 L2, 게이트는 게이트 L2 로 적는다.',
      '하드웨어 비유: 레지스터→L1→L2→L3→DRAM.',
      '접두 없이 «L2» 만 쓰지 않는다 (맨 «L2» 경고).',
      '```mermaid',
      '  subgraph L2["L2 감독자"]',
      '  L1 --> L2',
      '```',
    ].join('\n');
    expect(lintBareL2Naming('docs/conductor/clean.md', sample)).toEqual([]);
  });

  test('all docs/conductor/**/*.md files have 0 bare-l2-naming violations', () => {
    const files = walkMarkdown(CONDUCTOR_DIR);
    expect(files.includes(join(CONDUCTOR_DIR, 'LOOP-GRAPH-CORE.md'))).toBe(true);
    const violations = files.flatMap((full) =>
      lintBareL2Naming(relative(REPO_ROOT, full), readFileSync(full, 'utf8')),
    );
    expect(violations).toEqual([]);
  });
});
