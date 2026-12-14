import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readDefinitionYaml } from '../definitions/yaml.js';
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
  if (!isAbsolute(file)) return file;
  for (const localRoot of new Set([resolve(root), resolve(currentTriggerRoot(root))])) {
    const suffix = relative(localRoot, file);
    if (suffix.startsWith('graphs' + sep)) return suffix;
  }
  const installed = installedTriggerPath(file);
  if (!installed) return file;
  const current = currentTriggerRoot(installed.root);
  return current === currentTriggerRoot(root) ? installed.relativeFile : join(current, installed.relativeFile);
}

/** Rebind a legacy path when its current counterpart declares the registered graph ID. */
export function recoverTriggerFile(file: string, root: string, graphId: string): string {
  const stable = stableTriggerFile(file, root);
  if (!isAbsolute(stable)) return stable;
  const parts = resolve(file).split(sep);
  for (let index = parts.indexOf('graphs'); index >= 0; index = parts.indexOf('graphs', index + 1)) {
    const suffix = parts.slice(index).join(sep);
    try {
      const { doc } = readDefinitionYaml(join(currentTriggerRoot(root), suffix));
      if (!doc.errors.length && doc.get('graph_id') === graphId) return suffix;
    } catch { /* A missing or unreadable candidate leaves the original path unresolved. */ }
  }
  return stable;
}

export function pathWithin(root: string, file: string): boolean {
  const suffix = relative(root, file);
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix);
}
