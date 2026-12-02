// Instance-layer child state-dir provenance helper — shared by els server and agent identity env
// without pulling `src/agent/**` into `src/els/**`.
import { resolveCurrentInstance } from './current.js';
import { treeDerivedRootFor } from './resolve.js';

/** Pin a child state root together with its origin; only reuse a parent's tag for the same root. */
export function stateDirSourceForChild(root: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env.ELANOUS_STATE_DIR === root && env.ELANOUS_STATE_DIR_SOURCE?.trim()) {
    return env.ELANOUS_STATE_DIR_SOURCE;
  }
  const current = resolveCurrentInstance();
  return root === treeDerivedRootFor(process.cwd()) || (current.root === root && current.layer === 'default')
    ? 'derived' : 'explicit';
}
