// Instance-layer child state-dir provenance helper — shared by els server and agent identity env
// without pulling `src/agent/**` into `src/els/**`.
import { sameStatePath } from '../platform/win-path.js';
import { resolveCurrentInstance } from './current.js';
import { treeDerivedRootFor } from './resolve.js';

/** Pin a child state root together with its origin; only reuse a parent's tag for the same root. */
export function stateDirSourceForChild(root: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (sameStatePath(env.ELANOUS_STATE_DIR, root, platform) && env.ELANOUS_STATE_DIR_SOURCE?.trim()) {
    return env.ELANOUS_STATE_DIR_SOURCE;
  }
  const current = resolveCurrentInstance();
  return root === treeDerivedRootFor(process.cwd()) || (current.root === root && current.layer === 'default')
    ? 'derived' : 'explicit';
}
