import { statSync } from 'node:fs';
import { win32 } from 'node:path';
import { bundledGitPolicy, type PosixShellDeps } from './default-shell.js';

export type GitHost = Pick<PosixShellDeps, 'platform' | 'env' | 'existsSync'>;

/** Resolve only absolute PATH entries. Never search the project for git.exe. */
export function gitCommand(args: string[], host: GitHost = {}) {
  if ((host.platform ?? process.platform) !== 'win32') return { command: 'git', args };
  const policy = bundledGitPolicy();
  const env = host.env ?? process.env;
  const root = env[policy.root];
  const bundled = root && win32.isAbsolute(root) ? win32.join(root, policy.git_rel) : undefined;
  const exists = host.existsSync ?? ((path: string) => {
    try { return statSync(path).isFile(); } catch { return false; }
  });
  const path = env.PATH ?? Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';
  const system = path.split(win32.delimiter)
    .map(dir => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(dir => win32.isAbsolute(dir))
    .map(dir => win32.join(dir, win32.basename(policy.git_rel)))
    .find(file => file.toLowerCase() !== bundled?.toLowerCase() && exists(file));
  const fallback = bundled && exists(bundled) ? bundled : undefined;
  const command = policy.prefer_system_git ? system ?? fallback : fallback ?? system;
  if (!command) return null;
  // Leave line endings to Git's repository/user settings and native default when unset.
  return { command, args: ['-c', 'core.longpaths=true', ...args] };
}
