// kit/host-paths live port — this host's roots from the active config (`paths.*`) ⊕ env ⊕ $HOME. See ./index.ts for the contract.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDir } from '../../elanous-config-dir.js';
import {
  hostPathRoots, parseHostPathsConfig, portableHostPath, resolvePortablePath, sameHostPath, trainRepoPath,
  type HostPathRoots, type HostPathsConfig,
} from './index.js';

let memo: { key: string; roots: HostPathRoots; config: HostPathsConfig } | null = null;

function configOf(configDir: string): { config: HostPathsConfig; stamp: string } {
  const file = join(configDir, 'config.json');
  try {
    const st = statSync(file);
    const stamp = `${file}@${st.mtimeMs}:${st.size}`;
    if (memo && memo.key.startsWith(stamp + '|')) return { config: memo.config, stamp };
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { paths?: unknown };
    return { config: parseHostPathsConfig(raw?.paths), stamp };
  } catch { return { config: {}, stamp: `${file}@none` }; }
}

/** This host's roots + its `paths` config — memoized per (config file stamp · home · ELANOUS_HQ_ROOT). */
export function liveHostPaths(env: NodeJS.ProcessEnv = process.env): { roots: HostPathRoots; config: HostPathsConfig } {
  const home = env.HOME?.trim() || homedir();
  const configDir = getElanousConfigDir(env);
  const { config, stamp } = configOf(configDir);
  const key = `${stamp}|${home}|${configDir}|${env.ELANOUS_HQ_ROOT ?? ''}`;
  if (memo?.key === key) return { roots: memo.roots, config: memo.config };
  const roots = hostPathRoots({ home, configDir, config, env });
  memo = { key, roots, config };
  return { roots, config };
}

export function resetHostPathsMemoForTests(): void { memo = null; }

/** Read side on this host. */
export function resolvePortablePathLive(p: string, env: NodeJS.ProcessEnv = process.env): string {
  return resolvePortablePath(p, liveHostPaths(env).roots, { exists: existsSync });
}

/** Write side on this host — what a ledger / config stores. */
export function portableHostPathLive(p: string, env: NodeJS.ProcessEnv = process.env): string {
  return portableHostPath(p, liveHostPaths(env).roots);
}

export function sameHostPathLive(a: string | null | undefined, b: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  return sameHostPath(a, b, liveHostPaths(env).roots);
}

/** The land train checkout on this host (`LAND_TRAIN_REPO` ⊕ config `paths.trainRepo` ⊕ cwd). */
export function liveTrainRepo(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string {
  const { roots, config } = liveHostPaths(env);
  return trainRepoPath({ roots, config, env, fallback: cwd, exists: existsSync });
}
