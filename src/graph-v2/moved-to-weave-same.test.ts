import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sameEngineInput } from './same-engine-input.js';

// Every graph file that this change moves from the old form to the Weave gives the engine the same input as its text at the merge base.
// The old text is read from git, so a graph that main changed after the move was written is compared with main's text, not with the text of the day of the move.
const root = resolve(import.meta.dir, '../..');
const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const isWeave = (text: string): boolean => /^apiVersion:\s*elanous\.dev\/graph\/v2\s*$/m.test(text);
const isOld = (text: string): boolean => !isWeave(text) && /^(?:nodes|entry_node|terminal_nodes|edges):/m.test(text);

function base(): string | undefined {
  for (const ref of [process.env.ELANOUS_GATE_BASE_SHA, 'origin/main', 'refs/remotes/origin/main']) {
    if (!ref) continue;
    try { return git('merge-base', ref, 'HEAD').trim(); } catch { /* next */ }
  }
  return undefined;
}

test('a graph moved to the Weave gives the engine the same input as its old text at the merge base', () => {
  const sha = base();
  if (!sha) { console.log('@@moved base not found: nothing compared'); return; }   // a tree without git history (a packed release) moves nothing
  const changed = git('diff', '--name-only', '-z', '--diff-filter=M', sha, 'HEAD', '--', 'graphs', 'plugins').split('\0').filter(p => /\.ya?ml$/i.test(p));
  const rows: string[] = [];
  const bad: string[] = [];
  for (const path of changed) {
    const before = git('show', `${sha}:${path}`);
    const after = readFileSync(join(root, path), 'utf8');
    if (!isOld(before) || !isWeave(after)) continue;
    const differences = sameEngineInput(before, after, { trustedRecipes: path.startsWith('graphs/') });
    rows.push(`${path}\t${differences.length}`);
    if (differences.length) bad.push(`${path}: ${differences.slice(0, 5).map(d => `${d.path}${d.message ? ` (${d.message})` : ` old=${JSON.stringify(d.oldValue)} weave=${JSON.stringify(d.weaveValue)}`}`).join('; ')}`);
  }
  console.log(`@@moved base=${sha.slice(0, 12)} files=${rows.length} different=${bad.length}`);
  for (const row of rows) console.log(`@@row\t${row}`);
  expect(bad).toEqual([]);
});
