import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';

export type GitSelectionSource = 'system' | 'bundled' | 'unavailable';

export interface GitSkippedCandidate {
  readonly path: string;
  readonly reason: 'apple-clt-shim';
}

export interface GitSelectionOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly appRoot?: string;
  readonly resourcesPath?: string;
  readonly execPath?: string;
  readonly bundledRoots?: readonly string[];
  readonly isExecutable?: (filePath: string) => boolean;
  readonly pathExists?: (filePath: string) => boolean;
  /** Explicit test/host override for whether Apple CLT or Xcode backs `/usr/bin/git`. */
  readonly appleCltReady?: boolean;
}

export type GitSelectionResult =
  | {
      readonly available: true;
      readonly source: 'system' | 'bundled';
      readonly executable: string;
      readonly platform: NodeJS.Platform;
      readonly skipped: readonly GitSkippedCandidate[];
      readonly reason: string;
    }
  | {
      readonly available: false;
      readonly source: 'unavailable';
      readonly executable: null;
      readonly platform: NodeJS.Platform;
      readonly skipped: readonly GitSkippedCandidate[];
      readonly reason: string;
    };

const WIN32_PATH_NAMES = ['git.exe', 'git.cmd', 'git.bat'] as const;
const POSIX_PATH_NAMES = ['git'] as const;

const WIN32_BUNDLED_RELATIVE_PATHS = [
  'mingit/cmd/git.exe',
  'mingit/mingw64/bin/git.exe',
  'mingit/bin/git.exe',
  'git/cmd/git.exe',
  'git/mingw64/bin/git.exe',
  'git/bin/git.exe',
  'cmd/git.exe',
  'mingw64/bin/git.exe',
  'bin/git.exe',
  'git.exe',
] as const;

const POSIX_BUNDLED_RELATIVE_PATHS = [
  'git/bin/git',
  'bin/git',
  'libexec/git-core/git',
  'git',
] as const;

const APPLE_DEVELOPER_GIT_MARKERS = [
  '/Library/Developer/CommandLineTools/usr/bin/git',
  '/Applications/Xcode.app/Contents/Developer/usr/bin/git',
] as const;

function pathApi(platform: NodeJS.Platform) {
  return platform === 'win32' ? win32 : posix;
}

function defaultIsExecutable(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    if (platform === 'win32') return true;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function splitPathEnv(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): string[] {
  const raw = env.PATH ?? (platform === 'win32' ? env.Path : undefined) ?? '';
  if (!raw) return [];
  const sep = platform === 'win32' ? ';' : ':';
  return raw
    .split(sep)
    .map((entry) => entry.trim().replace(/^"+|"+$/g, ''))
    .filter(Boolean);
}

function isAppleCltShimPath(candidate: string, platform: NodeJS.Platform): boolean {
  return platform === 'darwin' && posix.normalize(candidate) === '/usr/bin/git';
}

function hasAppleDeveloperGit(
  env: Readonly<Record<string, string | undefined>>,
  pathExists: (filePath: string) => boolean,
  explicit?: boolean,
): boolean {
  if (explicit !== undefined) return explicit;
  const developerDir = env.DEVELOPER_DIR?.trim();
  if (developerDir && pathExists(posix.join(developerDir, 'usr', 'bin', 'git'))) {
    return true;
  }
  return APPLE_DEVELOPER_GIT_MARKERS.some((marker) => pathExists(marker));
}

function bundledCandidates(options: GitSelectionOptions, platform: NodeJS.Platform): string[] {
  const api = pathApi(platform);
  const roots: string[] = [];

  for (const root of options.bundledRoots ?? []) {
    if (root) roots.push(root);
  }
  if (options.resourcesPath) {
    roots.push(options.resourcesPath);
    roots.push(api.join(options.resourcesPath, 'app.asar.unpacked'));
  }
  if (options.appRoot) {
    roots.push(api.join(options.appRoot, 'resources'));
    roots.push(options.appRoot);
  }
  if (options.execPath) {
    const execDir = api.dirname(options.execPath);
    roots.push(api.join(execDir, 'resources'));
    roots.push(execDir);
  }

  const relPaths = platform === 'win32' ? WIN32_BUNDLED_RELATIVE_PATHS : POSIX_BUNDLED_RELATIVE_PATHS;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    for (const rel of relPaths) {
      const candidate = api.normalize(api.join(root, ...rel.split('/')));
      const key = platform === 'win32' ? candidate.toLowerCase() : candidate;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(candidate);
    }
  }
  return out;
}

/**
 * Resolves the runtime Git executable purely from filesystem/environment facts:
 * system Git on `PATH` wins first, app-local bundled Git is the fallback, and
 * macOS `/usr/bin/git` is rejected when no Apple CLT/Xcode Git backs it.
 * Never mutates `PATH`, never requests privileges, never installs Git, and never executes Git.
 */
export function resolveGitExecutable(options: GitSelectionOptions = {}): GitSelectionResult {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const api = pathApi(platform);
  const pathExists = options.pathExists ?? existsSync;
  const isExecutable = options.isExecutable ?? ((p: string) => defaultIsExecutable(p, platform));
  const skipped: GitSkippedCandidate[] = [];

  const pathNames = platform === 'win32' ? WIN32_PATH_NAMES : POSIX_PATH_NAMES;
  for (const dir of splitPathEnv(env, platform)) {
    for (const name of pathNames) {
      const candidate = api.normalize(api.join(dir, name));
      if (isAppleCltShimPath(candidate, platform) && !hasAppleDeveloperGit(env, pathExists, options.appleCltReady)) {
        skipped.push({ path: candidate, reason: 'apple-clt-shim' });
        continue;
      }
      if (isExecutable(candidate)) {
        return {
          available: true,
          source: 'system',
          executable: candidate,
          platform,
          skipped,
          reason: `system git resolved on PATH: ${candidate}`,
        };
      }
    }
  }

  for (const candidate of bundledCandidates(options, platform)) {
    if (isExecutable(candidate)) {
      return {
        available: true,
        source: 'bundled',
        executable: candidate,
        platform,
        skipped,
        reason: `app-local bundled git selected: ${candidate}`,
      };
    }
  }

  return {
    available: false,
    source: 'unavailable',
    executable: null,
    platform,
    skipped,
    reason: skipped.some((s) => s.reason === 'apple-clt-shim')
      ? 'no system or app-local git available (skipped unbacked macOS Apple CLT shim)'
      : 'no system or app-local git available',
  };
}
