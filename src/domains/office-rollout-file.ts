import { readFile, realpath } from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import { validateRolloutPlan } from './office-rollout-card';

/** The authenticated storage resolver supplies the user/org rollout directory, never a client path.
 * OFFICE-ELANOUS-ROLLOUT owns writing rollout.json and issuing a new id for each changed plan. */
export async function readScopedRolloutPlan(scopeDirectory: string) {
  const root = await realpath(scopeDirectory);
  const file = await realpath(join(root, 'rollout.json'));
  const rel = relative(root, file);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Rollout file escaped its scope');
  return validateRolloutPlan(JSON.parse(await readFile(file, 'utf8')));
}
