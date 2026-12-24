import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMap, parseDocument } from 'yaml';

function form(text: string): 'old' | 'new' | 'other' | 'invalid' {
  const doc = parseDocument(text);
  if (doc.errors.length) return 'invalid';
  const root = doc.contents;
  if (!isMap(root)) return 'other';
  if ((root.get('apiVersion') as unknown) === 'elanous.dev/graph/v2') return 'new';
  return ['nodes', 'entry_node', 'terminal_nodes', 'edges'].some(key => root.has(key)) ? 'old' : 'other';
}

/** Compare each graph's identity with the merge base, not just a count: replacement cannot hide an addition. */
export function checkOldGraphForm(cwd: string, base: string): string[] {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const sha = git('merge-base', base, 'HEAD').trim();
  const changed = git('diff', '--name-only', '-z', sha, '--', 'graphs', 'plugins');
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z', '--', 'graphs', 'plugins');
  const paths = new Set((changed + untracked).split('\0').filter(p => /\.ya?ml$/i.test(p) && !/(?:^|\/)(?:_schema|recipes)(?:\/|\.ya?ml$)/.test(p) && !/\.(?:layout|schema)\.ya?ml$/i.test(p)));
  const baseFiles = new Set(git('ls-tree', '-r', '--name-only', '-z', sha, '--', 'graphs', 'plugins').split('\0'));
  const failures: string[] = [];
  for (const path of paths) {
    const before = baseFiles.has(path) ? form(git('show', `${sha}:${path}`)) : 'other';
    let text: string;
    try { text = readFileSync(join(cwd, path), 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    const after = form(text);
    if (after === 'old' && before !== 'old') failures.push(`${path}: new old-form graph`);
    if ((after === 'invalid' || after === 'other') && before === 'old') failures.push(`${path}: cannot classify graph`);
  }
  return failures;
}
