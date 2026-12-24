import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, relative, sep } from 'node:path';
import { lintBareL2Naming } from '../../autopilot/discovery/doc-lint.js';
import { checkBrandText } from '../../../scripts/brand/check.js';

export type DocumentFinding = { kind: 'rule' | 'lint'; file: string; code: string; detail: string; line: number };
export type DocumentComparison = { kind: 'measured'; added: DocumentFinding[] } | { kind: 'unavailable'; reason: string };

function git(root: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10_000, maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
  return result.stdout;
}
function key(f: DocumentFinding): string { return JSON.stringify([f.kind, f.file, f.code, f.detail]); }
function scan(file: string, text: string, rulesPath: string): DocumentFinding[] {
  const rule = checkBrandText(text, file, 'public-docs', rulesPath).map(f => ({ kind: 'rule' as const, file, code: f.id, detail: f.match, line: f.line }));
  const lint = lintBareL2Naming(file, text).map(f => ({ kind: 'lint' as const, file, code: f.rule, detail: f.message.replace(/^L\d+: /, ''), line: f.line }));
  return [...rule, ...lint];
}

/** Compare explicitly selected Markdown files with origin/main. Unreadable inputs are never interpreted as clean. */
export function compareDocumentFindings(cwd: string, paths: readonly string[]): DocumentComparison {
  let temp: string | undefined;
  try {
    const root = resolve(cwd, git(cwd, ['rev-parse', '--show-toplevel']).trim());
    const commit = git(root, ['rev-parse', '--verify', 'origin/main^{commit}']).trim();
    if (!/^[a-f0-9]{40}$/i.test(commit)) throw new Error('main commit unavailable');
    if (!paths.length) throw new Error('no documents selected');
    const files = [...new Set(paths.map(path => {
      const file = relative(root, realpathSync(resolve(cwd, path)));
      if (!file || file === '..' || file.startsWith(`..${sep}`) || !file.endsWith('.md')) throw new Error(`invalid document path: ${path} (root=${root}, cwd=${cwd}, relative=${file})`);
      return file.split(sep).join('/');
    }))];
    const rules = 'docs/brand/brand-rules.yaml';
    const baseRules = git(root, ['show', `${commit}:${rules}`]);
    temp = mkdtempSync(join(tmpdir(), 'quality-rules-'));
    const baseRulesPath = join(temp, basename(rules));
    writeFileSync(baseRulesPath, baseRules);
    const currentRules = join(root, rules);
    const added: DocumentFinding[] = [];
    for (const file of files) {
      const listing = git(root, ['ls-tree', '-z', commit, '--', file]);
      const base = listing ? git(root, ['show', `${commit}:${file}`]) : '';
      const current = readFileSync(join(root, file), 'utf8');
      const before = scan(file, base, baseRulesPath);
      const after = scan(file, current, currentRules);
      const counts = new Map<string, number>();
      for (const finding of before) counts.set(key(finding), (counts.get(key(finding)) ?? 0) + 1);
      for (const finding of after) {
        const id = key(finding), count = counts.get(id) ?? 0;
        if (count) counts.set(id, count - 1); else added.push(finding);
      }
    }
    return { kind: 'measured', added };
  } catch (error) {
    return { kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
  } finally { if (temp) rmSync(temp, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const result = compareDocumentFindings(process.cwd(), process.argv.slice(2));
  if (result.kind === 'unavailable') { console.error(`Quality comparison unavailable: ${result.reason}`); process.exitCode = 2; }
  else { for (const finding of result.added) console.log(`${finding.file}:${finding.line}: ${finding.kind} ${finding.code}: ${finding.detail}`); process.exitCode = result.added.length ? 1 : 0; }
}
