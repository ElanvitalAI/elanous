import assert from 'node:assert/strict';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { compareDocumentFindings } from '../../../kit/quality/document-findings.js';
import { runComparison, reportOutcome, type CommandRunner, type ComparisonFilesystem } from '../../../../scripts/tsc-baseline-comparison.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUALITY-ONLY-NEW-FINDINGS',
  title: 'Type findings compare against measured main',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'head');
    const workspace = join(ctx.universeRoot, 'baseline');
    const base = join(workspace, 'baseline');
    const files = new Set([join(root, 'bun.lock'), join(base, 'bun.lock'), join(root, 'node_modules')]);
    const fs: ComparisonFilesystem = {
      exists: path => files.has(path), makeTemp: () => workspace, read: () => 'same lockfile',
      link: (_source, destination) => { files.add(destination); }, remove: () => {},
    };
    let unavailable = false;
    const run: CommandRunner = async (command, args, cwd) => {
      if (command === 'git' && args[0] === 'fetch' && unavailable) return { status: 1, stdout: '', stderr: 'offline' };
      let stdout = '';
      if (command === 'git' && args[0] === 'rev-parse') stdout = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') stdout = `worktree ${root}\n`;
      if (command === 'bun') {
        const diagnostic = (line: number, message: string) => ({ line: `${cwd}/src/a.ts(${line},1): error TS2322: ${message}`, message });
        const known = diagnostic(cwd === root ? 9 : 1, `Cannot use ${cwd}/src/a.ts`);
        stdout = JSON.stringify({ version: 1, diagnostics: cwd === root ? [known, diagnostic(12, 'new error')] : [known] });
      }
      return { status: 0, stdout, stderr: '' };
    };
    const result = await runComparison(root, [], { fs, run });
    assert.equal(result.kind, 'added', 'a measured new type error is attributed');
    if (result.kind !== 'added') throw new Error('missing added finding');
    assert.deepEqual(result.added, [{ file: 'src/a.ts', code: 'TS2322', message: 'new error' }], 'shifted existing diagnostic is not new, even across worktrees');
    unavailable = true;
    const missing = await runComparison(root, [], { fs, run });
    assert.equal(missing.kind, 'unavailable', 'an unmeasured main does not blame the PR');
    assert.equal(reportOutcome(missing).exitCode, 2);
    const repo = join(ctx.universeRoot, 'documents');
    mkdirSync(join(repo, 'docs/brand'), { recursive: true });
    const git = (...args: string[]) => {
      const command = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (command.status !== 0) throw new Error(`git failed: ${command.stderr}`);
    };
    git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'docs/brand/brand-rules.yaml'), 'rules:\n  - id: BAN\n    kind: forbid\n    pattern: forbidden\n    scope: [any]\n    why: test\n    source: test\n');
    writeFileSync(join(repo, 'a.md'), 'forbidden\nL2\n');
    git('add', '.'); git('commit', '-qm', 'main'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(repo, 'a.md'), '\nforbidden\nL2\nforbidden\nL2\n');
    const documents = compareDocumentFindings(repo, ['a.md']);
    if (documents.kind !== 'measured') throw new Error(`document comparison unavailable: ${documents.reason}`);
    assert.deepEqual(documents.added.map(({kind, code, line}) => ({kind, code, line})), [
      { kind: 'rule', code: 'BAN', line: 4 }, { kind: 'lint', code: 'bare-l2-naming', line: 5 },
    ], 'only new rule and lint findings are attributed despite line shifts');
    git('update-ref', '-d', 'refs/remotes/origin/main');
    assert.equal(compareDocumentFindings(repo, ['a.md']).kind, 'unavailable', 'missing main does not blame the PR');
    ctx.recorder.event('quality.type-comparison', { added: result.added.length, baseline: missing.kind });
    return { ok: true };
  },
}];
