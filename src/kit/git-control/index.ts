import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export type ObjectPresence = 'there' | 'not there' | 'not known in time';
const policy = JSON.parse(readFileSync(new URL('../../../policies/git-control.json', import.meta.url), 'utf8')) as { probeTimeoutMs: number; fetchTimeoutMs: number };
if (![policy.probeTimeoutMs, policy.fetchTimeoutMs].every(n => Number.isSafeInteger(n) && n > 0)) throw Error('Invalid git-control policy');
export const gitControlPolicy = Object.freeze(policy);

/** A failed process is not evidence that an object is absent. */
export function objectPresence(repo: string, object: string): ObjectPresence {
  const r = spawnSync('git', ['cat-file', '-e', object], { cwd: repo, encoding: 'utf8', timeout: policy.probeTimeoutMs,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
  if (r.status === 0) return 'there';
  if (r.status === 128 && /(?:Not a valid object name|not a valid object name|bad object|could not get object info)/i.test(r.stderr || '')) return 'not there';
  return 'not known in time';
}
