import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { installPrefixOf } from '../version/stale-install.js';

export function currentTriggerRoot(root: string): string {
  const prefix = installPrefixOf(root);
  return prefix ? join(prefix, 'current', 'node_modules', 'elanous') : root;
}

/** Recover the package-relative graph path even after the old build has been pruned. */
export function installedTriggerPath(file: string): { root: string; relativeFile: string } | undefined {
  if (!isAbsolute(file)) return undefined;
  const parts = resolve(file).split(sep);
  for (let index = parts.indexOf('graphs'); index >= 0; index = parts.indexOf('graphs', index + 1)) {
    const packageRoot = parts.slice(0, index).join(sep);
    if (installPrefixOf(packageRoot)) {
      return { root: packageRoot, relativeFile: parts.slice(index).join(sep) };
    }
  }
  return undefined;
}

export function stableTriggerFile(file: string, root: string): string {
  const installed = installedTriggerPath(file);
  if (!installed) return file;
  const current = currentTriggerRoot(installed.root);
  return current === currentTriggerRoot(root) ? installed.relativeFile : join(current, installed.relativeFile);
}

export function pathWithin(root: string, file: string): boolean {
  const suffix = relative(root, file);
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix);
}
