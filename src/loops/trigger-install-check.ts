import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { parse } from 'yaml';
import { installPrefixOf } from '../version/stale-install.js';
import { installedTriggerPath, pathWithin } from './trigger-install-paths.js';
import { pinnedGraphPath, pinRoot } from './trigger-launch.js';
import { triggerRegistryPolicyPath, type TriggerRow } from './trigger-registry.js';

export interface InstallIssue {
  kind: 'trigger' | 'launchd' | 'install';
  id: string;
  path: string;
  reason: string;
}

interface LaunchdJob {
  Label: string;
  ProgramArguments?: string[];
  Program?: string;
}

export function launchdPathIssue(prefix: string, job: LaunchdJob, requiredSuffixes: readonly string[]): InstallIssue | undefined {
  const args = job.ProgramArguments ?? [];
  const current = join(prefix, 'current') + sep;
  const versions = join(prefix, 'versions') + sep;
  const pinned = [...args, job.Program ?? ''].find(arg => arg.includes(versions)
    || (arg.startsWith(sep) && !arg.startsWith(current) && realpathOrNull(arg)?.startsWith(versions)));
  if (pinned) return { kind: 'launchd', id: job.Label, path: pinned, reason: 'Program path is pinned to a version directory' };
  if (requiredSuffixes.some(suffix => job.Label === suffix || job.Label.endsWith('.' + suffix))
    && !args.some(arg => arg.includes(current))) {
    return { kind: 'launchd', id: job.Label, path: args.join(' '), reason: 'ProgramArguments must use the current install' };
  }
  return undefined;
}

function launchdIssues(root: string, prefix: string): InstallIssue[] {
  if (process.platform !== 'darwin') return [];
  // Read the installed policy so the build being verified owns the service inventory.
  const policy = parse(readFileSync(triggerRegistryPolicyPath(root), 'utf8')).install_verification;
  const directories = [
    ...policy.launchd_home_directories.map((directory: string) => join(homedir(), directory)),
    ...policy.launchd_system_directories,
  ] as string[];
  const issues: InstallIssue[] = [];
  for (const directory of directories) {
    let files: string[];
    try {
      files = readdirSync(directory).filter(file => file.endsWith('.plist'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        issues.push({ kind: 'launchd', id: directory, path: directory, reason: 'Unable to read service directory' });
      continue;
    }
    for (const file of files) {
      const path = join(directory, file);
      try {
        const json = execFileSync('plutil', ['-convert', 'json', '-o', '-', path], {
          encoding: 'utf8', timeout: policy.launchd_probe_timeout_ms, stdio: ['ignore', 'pipe', 'pipe'],
        });
        const job = JSON.parse(json) as LaunchdJob;
        const issue = launchdPathIssue(prefix, { ...job, Label: job.Label ?? file }, policy.launchd_current_required_suffixes);
        if (issue) issues.push({ ...issue, path });
      } catch {
        issues.push({ kind: 'launchd', id: file, path, reason: 'Unable to read service arguments' });
      }
    }
  }
  return issues;
}

/** Check the same file selection the detached runner will use. External graphs (e.g. plugins) retain their own roots. */
export function triggerPathIssues(root: string, rows: readonly TriggerRow[]): InstallIssue[] {
  return rows.flatMap<InstallIssue>(row => {
    if (row.stage === 'retired') return [];
    const path = pinnedGraphPath(root, row.file);
    const packageGraph = !isAbsolute(row.file) || pathWithin(root, path) || !!installedTriggerPath(row.file);
    try {
      const actual = realpathSync(path);
      if (!statSync(actual).isFile()) throw new Error('not a file');
      return packageGraph && !pathWithin(root, actual)
        ? [{ kind: 'trigger', id: row.graphId, path: actual, reason: 'Graph resolves outside the current install' }]
        : [];
    } catch {
      return [{ kind: 'trigger', id: row.graphId, path, reason: 'Graph file is unavailable' }];
    }
  });
}

function realpathOrNull(path: string): string | null {
  try { return realpathSync(path); } catch { return null; }
}

export function verifyTriggerInstall(root: string, rows: readonly TriggerRow[]): InstallIssue[] {
  const prefix = installPrefixOf(root);
  if (!prefix) return [];
  const pinned = pinRoot(root);
  if (!pinned || realpathOrNull(resolve(prefix, 'versions')) !== resolve(pinned, '../../..')) {
    return [{ kind: 'install', id: 'current', path: root, reason: 'Current install does not resolve to a version directory' }];
  }
  return [...triggerPathIssues(pinned, rows), ...launchdIssues(pinned, prefix)];
}
