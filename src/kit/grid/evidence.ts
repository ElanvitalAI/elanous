// A words piece is checked against the named tree, not the body's working folder.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValues } from '../ops-values/reader.js';

const policy = () => withOpsValues('grid-evidence.yaml', parse(readFileSync(join(policiesDir(), 'grid-evidence.yaml'), 'utf8'))) as { min_line_chars: number; max_answer_chars: number; max_skill_chars: number };
export const answerLimit = () => policy().max_answer_chars;
/** The most that the skills of one body may take of its goal. */
export const skillLimit = () => policy().max_skill_chars;
export const hasCommit = (repo: string, commit: string) => spawnSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: repo }).status === 0;
/** `asks` = the words of the condition. A commit alone shows only that it is in the history, so it answers only a condition that names it. */
export function answerEvidence(repo: string, commit: string, by: string | undefined, asks: string): string | null {
  if (!by) return 'no evidence';
  const places = [...by.matchAll(/(?:^|[\s`"'])([\w@()./-]+):(\d+)(?=[\s`"',;]|$)/gu)];
  if (places.length) {
    for (let i = 0; i < places.length; i++) {
      const m = places[i]!, path = m[1]!, place = `${path}:${m[2]}`;
      if (path.startsWith('/') || path.split('/').some(p => p === '.' || p === '..')) return `cannot look up ${place}`;
      const r = spawnSync('git', ['show', `${commit}:${path}`], { cwd: repo, encoding: 'utf8' });
      if (r.status !== 0) return `cannot look up ${place}`;
      const actual = r.stdout.split(/\r?\n/u)[Number(m[2]) - 1]?.trim();
      const after = by.slice(m.index! + m[0].length, places[i + 1]?.index ?? by.length);
      if (!actual || actual.length < policy().min_line_chars || !after.includes(actual)) return `quote does not match ${place}; there: ${JSON.stringify(actual ?? '(no line)')}`;
    }
    return null;
  }
  const hash = /(?:^|\s)([0-9a-f]{40})(?:\s|$)/u.exec(by)?.[1];
  if (hash && !(asks.match(/\b[0-9a-f]{8,40}\b/gu) ?? []).some(named => hash.startsWith(named))) return 'cannot look up a commit the condition does not name; quote the line instead';
  if (hash) return spawnSync('git', ['merge-base', '--is-ancestor', hash, commit], { cwd: repo }).status === 0 ? null : 'commit is not in the checkout history';
  return 'no followable evidence';
}
