// WIN-PWSH7-DESKTOP-BUNDLE — the desktop tells its children where the bundled Elanous pwsh 7 lives (ELANOUS_BUNDLED_GIT_DIR
// shape). The variable name is the policy's (shell-profiles.yaml powershell_child.bundled_env — the same key the shared
// PowerShell door reads) and the folder name is the lock's `dir`; neither is spelled here. Whether the folder is used is the
// door's call (marker = lock version · arch · ZIP SHA256 · pwsh.exe present), not this file's.
import { win32 } from 'node:path';
import shellProfiles from '../../../graphs/policies/shell-profiles.yaml';
import { pwshRuntimeLock, type PwshRuntimeLock } from '../../../src/platform/win-pwsh-runtime.js';

/** shell-profiles.yaml powershell_child.bundled_env — refused unless it is an ELANOUS_* name. */
export function bundledPwshEnvKey(policy: unknown = shellProfiles): string {
  const key = (policy as { powershell_child?: { bundled_env?: unknown } } | null)?.powershell_child?.bundled_env;
  if (typeof key !== 'string' || !/^ELANOUS_[A-Z_]+$/.test(key)) throw new Error('invalid shell-profiles.yaml: powershell_child.bundled_env');
  return key;
}

/** `<resources>\<lock dir>` — where electron-builder puts vendor/<lock dir>/<version>. */
export function bundledPwshDir(resources: string, lock: PwshRuntimeLock = pwshRuntimeLock()): string {
  return win32.join(resources, lock.dir);
}

/** Sets the bundled pwsh folder on a child env (overwrites, as the bundled Git root does) and returns the env. */
export function withBundledPwsh<T extends Record<string, string | undefined>>(env: T, resources: string): T {
  (env as Record<string, string | undefined>)[bundledPwshEnvKey()] = bundledPwshDir(resources);
  return env;
}
