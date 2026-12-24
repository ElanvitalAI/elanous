import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareDocumentFindings } from './document-findings.js';

const rules = `rules:\n  - id: BAN\n    kind: forbid\n    pattern: forbidden\n    scope: [any]\n    why: test\n    source: test\n`;
test('compares real rule and lint measurements and fails closed when main is unavailable', () => {
  const root = mkdtempSync(join(tmpdir(), 'quality-findings-'));
  const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); };
  try {
    git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
    mkdirSync(join(root, 'docs/brand'), { recursive: true });
    writeFileSync(join(root, 'docs/brand/brand-rules.yaml'), rules);
    writeFileSync(join(root, 'a.md'), 'forbidden\nL2\n');
    git('add', '.'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(root, 'a.md'), '\nforbidden\nL2\nforbidden\nL2\n');
    const result = compareDocumentFindings(root, ['a.md']);
    expect(result.kind).toBe('measured');
    if (result.kind !== 'measured') throw new Error(result.reason);
    expect(result.added.map(({ kind, code, line }) => ({ kind, code, line }))).toEqual([
      { kind: 'rule', code: 'BAN', line: 4 }, { kind: 'lint', code: 'bare-l2-naming', line: 5 },
    ]);
    writeFileSync(join(root, 'a.md'), '\nforbidden\nL2\n');
    expect(compareDocumentFindings(root, ['a.md'])).toEqual({ kind: 'measured', added: [] });
    git('update-ref', '-d', 'refs/remotes/origin/main');
    expect(compareDocumentFindings(root, ['a.md']).kind).toBe('unavailable');
    expect(compareDocumentFindings(root, []).kind).toBe('unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
