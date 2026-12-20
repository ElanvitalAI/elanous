import { posix, win32 } from 'node:path';
import {
  bundledGitPolicy, InvalidShellProfilesPolicy, loadShellProfilesPolicy, scriptShell, userShell,
  type ScriptShellResult, type ShellAdapterDeps,
} from './default-shell.js';

/** For installs, keep Git's exec path and policy locations as the only sources of Git Bash. */
export function windowsInstallShell(deps: ShellAdapterDeps): ScriptShellResult | undefined {
  if ((deps.platform ?? process.platform) !== 'win32') return undefined;
  const shell = scriptShell({
    ...deps,
    env: {
      ...(deps.env ?? process.env),
      PATH: '',
      ELANOUS_GIT_BASH_PATH: undefined,
      [bundledGitPolicy().root]: undefined,
    },
  });
  if (!shell.found || !win32.isAbsolute(shell.path)
      || win32.basename(shell.path).toLowerCase() !== loadShellProfilesPolicy().gitBash.executable) {
    return { found: false, reason: 'needs-sh' };
  }
  return shell;
}

/** Windows uses the interactive profile. POSIX els historically launches the bare shell. */
export function elsShellCommand(deps: ShellAdapterDeps, mode: 'new' | 'side'): string[] {
  const platform = deps.platform ?? process.platform;
  if (platform === 'win32') {
    const shell = userShell(deps);
    return [shell.path, ...shell.args];
  }
  const configured = (deps.env ?? process.env).SHELL?.trim();
  if (configured) return [configured];
  const { profiles } = loadShellProfilesPolicy();
  const sh = profiles.sh.locations?.[0]?.path;
  if (!sh) throw new InvalidShellProfilesPolicy('profiles.sh.locations');
  return [mode === 'side' && platform === 'darwin' ? posix.join(posix.dirname(sh), profiles.zsh.executable) : sh];
}
