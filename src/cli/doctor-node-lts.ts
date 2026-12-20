// SUB-ONBOARDING-ZERO-FRICTION (대표 12-03 17:3x «doctor 에서 최신 node 26 즉 최신 LTS 를 깔게») — `elanous doctor` reads the newest Node.js
// LTS from the official index (never a number in code), compares the machine's `node`, and names a one-step official install.
// elanous's own brain path does not need Node (it runs on elanous's runtime); the tools around it do (vendor installers, MCP servers).
// The minimum and the index URL live in graphs/policies/subscription-sign-in.yaml (`node:`).
import { detectLocale } from '../expression/locale.js';
import { windowsInstallShell } from '../platform/win-cli-shell.js';
import type { ShellAdapterDeps } from '../platform/default-shell.js';
import { scriptInvocation } from '../plugin-hooks/shell-hook.js';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { debug } from '../debug/log.js';
import { loadSubscriptionSignInPolicy } from '../onboarding/subscription-sign-in.js';
import { detectDistroFamily, type DistroFamily } from './doctor-distro.js';

export interface NodeLtsCheck {
  /** `v24.11.0` · null = no `node` on PATH. */
  installed: string | null;
  /** The newest LTS from the official index · null = the index could not be read. */
  latestLts: { version: string; major: number; codename: string } | null;
  minimumMajor: number;
  /** below the newest LTS major (or below the minimum when the index is unreadable). */
  outdated: boolean;
  /** The official one-step install for this OS (shown, asked once, then run). Null = no known method here. */
  install: string | null;
}

export interface NodeLtsDeps {
  fetchIndex?: (url: string) => Promise<unknown>;
  nodeVersion?: () => string | null;
  platform?: NodeJS.Platform;
  distro?: () => DistroFamily;
  hasBrew?: () => boolean;
}

const major = (v: string): number => Number(/^v?(\d+)/.exec(v)?.[1] ?? NaN);

/** The first `lts` entry of nodejs.org/dist/index.json (the index is newest first). */
export function latestLtsFromIndex(index: unknown): NodeLtsCheck['latestLts'] {
  if (!Array.isArray(index)) return null;
  for (const row of index) {
    if (row && typeof row === 'object' && typeof (row as { version?: unknown }).version === 'string' && (row as { lts?: unknown }).lts) {
      const version = (row as { version: string }).version;
      const lts = (row as { lts: unknown }).lts;
      return { version, major: major(version), codename: typeof lts === 'string' ? lts : '' };
    }
  }
  return null;
}

/** The official install for a Node major: winget on Windows, NodeSource packages on Debian/Fedora-family Linux (WSL included),
 *  Homebrew or the official .pkg on macOS. */
export function nodeInstallCommand(nodeMajor: number, platform: NodeJS.Platform, distro: DistroFamily, hasBrew: boolean, version?: string, hasNode = false): string | null {
  if (platform === 'win32') {
    return hasNode
      ? 'winget upgrade --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements'
      : 'winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements';
  }
  if (platform === 'darwin') {
    // An older Homebrew node is upgraded in place (`brew install` would leave it as is).
    if (hasBrew) return hasNode ? 'brew upgrade node' : 'brew install node';
    return version ? `curl -fsSLo /tmp/node.pkg https://nodejs.org/dist/${version}/node-${version}.pkg && sudo installer -pkg /tmp/node.pkg -target /` : null;
  }
  if (distro === 'debian') return `curl -fsSL https://deb.nodesource.com/setup_${nodeMajor}.x | sudo -E bash - && sudo apt-get install -y nodejs`;
  if (distro === 'fedora' || distro === 'amzn2023') return `curl -fsSL https://rpm.nodesource.com/setup_${nodeMajor}.x | sudo bash - && sudo dnf install -y nodejs`;
  return null;
}

async function defaultFetchIndex(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(loadSubscriptionSignInPolicy().timeouts.status) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function defaultNodeVersion(): string | null {
  const r = spawnSync('node', ['--version'], { encoding: 'utf8', timeout: loadSubscriptionSignInPolicy().timeouts.status });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

function defaultDistro(): DistroFamily {
  let osRelease: string | null = null;
  try { osRelease = readFileSync('/etc/os-release', 'utf8'); } catch { /* not linux */ }
  return detectDistroFamily(process.platform, osRelease);
}

export async function checkNodeLts(deps: NodeLtsDeps = {}): Promise<NodeLtsCheck> {
  const policy = loadSubscriptionSignInPolicy();
  let latestLts: NodeLtsCheck['latestLts'] = null;
  try { latestLts = latestLtsFromIndex(await (deps.fetchIndex ?? defaultFetchIndex)(policy.node.indexUrl)); }
  catch (error) { debug.log('doctor.node-lts', 'index-unreadable', { message: (error as Error)?.message ?? String(error) }, { level: 'warn' }); }
  const installed = (deps.nodeVersion ?? defaultNodeVersion)();
  const want = latestLts?.major ?? policy.node.minimumMajor;
  const outdated = installed === null || !(major(installed) >= want);
  const platform = deps.platform ?? process.platform;
  const hasBrew = platform === 'darwin'
    ? (deps.hasBrew ?? (() => spawnSync('brew', ['--version'], { stdio: 'ignore' }).status === 0))()
    : false;
  const install = outdated ? nodeInstallCommand(want, platform, (deps.distro ?? defaultDistro)(), hasBrew, latestLts?.version, installed !== null) : null;
  return { installed, latestLts, minimumMajor: policy.node.minimumMajor, outdated, install };
}

/** English lines (product surface). */
export function formatNodeLts(c: NodeLtsCheck): string[] {
  const latest = c.latestLts ? `${c.latestLts.version}${c.latestLts.codename ? ` (${c.latestLts.codename})` : ''}` : `v${c.minimumMajor} or newer`;
  if (!c.outdated) return [`Node.js: ${c.installed} · up to date (latest LTS ${latest})`];
  const now = c.installed ? `${c.installed} — older than the latest LTS ${latest}` : `not installed — latest LTS is ${latest}`;
  const fix = c.install ? `install: ${c.install}  (or run \`elanous doctor --fix\`)` : 'install the LTS from https://nodejs.org';
  return [`Node.js: ${now} · needed by some tools (installers, MCP servers) · ${fix}`];
}

type InstallExit = number | null | { exit: 127; reason: 'needs-sh'; error: string };

/** The line after an install: done, or the failure with the command to run by hand. */
export function nodeInstallResultLine(command: string, code: InstallExit): string {
  if (code !== null && typeof code === 'object') return code.error;
  return code === 0 ? 'Node.js install finished — open a new terminal so it is on PATH.' : `Node.js install did not finish (exit ${code ?? 'none'}). Run it yourself: ${command}`;
}

/** Run the install attached to the terminal (it may ask for the admin password once). */
export function runNodeInstall(command: string, deps: ShellAdapterDeps & { spawn?: typeof spawn } = {}): Promise<InstallExit> {
  const windows = windowsInstallShell(deps);
  if (windows && !windows.found) {
    const error = detectLocale({ ...process.env, ...deps.env }) === 'ko'
      ? 'needs-sh: Git for Windows의 Git Bash가 필요합니다.'
      : 'needs-sh: Git Bash from Git for Windows is required.';
    return Promise.resolve({ exit: 127, reason: windows.reason, error });
  }
  const shell = windows ? { ...windows, args: [...windows.args, command] } : scriptInvocation(command, deps, 'bash');
  if (!shell.found) return Promise.resolve({ exit: 127, reason: shell.reason, error: shell.error });
  return new Promise((resolve) => {
    const child = (deps.spawn ?? spawn)(shell.path, shell.args, { stdio: 'inherit' });
    child.once('error', () => resolve(null));
    child.once('close', (code) => resolve(code));
  });
}
