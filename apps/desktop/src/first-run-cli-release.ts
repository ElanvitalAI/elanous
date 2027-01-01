// DESKTOP-CLI-SAME-RELEASE (12-10): the CLI the first-run installs is the app's own release.
// S: a 0.4.11-dev desktop app installed «Elanous v0.4.10» (the public latest) — that CLI has no `eln ai`, so the
//    «Connect your AI» list read `unknown command 'ai'`.
// A: pick the package by the app's version and channel: the package inside the app (offline) → the update feed's
//    channel when its pointer names the app's version → only then the latest public release, said honestly.
//    An installed CLI older than the app is raised to the app's release; a newer one is left alone (never lowered).
// No Electron import: every side effect is a dependency, so the choice runs under `bun test`.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import firstRunPolicyPack from '../../../graphs/policies/desktop-first-run.yaml';
import feedPolicyPack from '../../../graphs/policies/desktop-update-feed.yaml';
import { checksumFor, sha256Hex, type HttpGet } from './first-run-setup.js';

export interface CliReleasePolicy {
  readonly bundledDir: string;
  readonly packageName: string;
  readonly installerName: string;
  readonly checksumsName: string;
  /** Absolute https URL of the feed folder; `{channel}` is filled in. */
  readonly feedDir: string;
  readonly pointerUrl: string;
  readonly downloadTimeoutMs: number;
}

function field(o: Record<string, unknown>, key: string, where: string): string {
  const v = o[key];
  if (typeof v !== 'string' || !v.trim()) throw new Error(`desktop-first-run policy: ${where}.${key} must be a string`);
  return v;
}

/** cli_package (desktop-first-run.yaml) ⊕ public_feed_base (desktop-update-feed.yaml); throws on a missing value. */
export function parseCliReleasePolicy(firstRunRaw: unknown, feedRaw: unknown): CliReleasePolicy {
  const root = (firstRunRaw as { desktop_first_run?: Record<string, unknown> })?.desktop_first_run;
  const cli = root?.cli_package as Record<string, unknown> | undefined;
  const inst = root?.installer as Record<string, unknown> | undefined;
  if (!cli || !inst) throw new Error('desktop-first-run policy: cli_package missing');
  const base = field((feedRaw ?? {}) as Record<string, unknown>, 'public_feed_base', 'desktop-update-feed');
  const feedBase = new URL(base);
  if (feedBase.protocol !== 'https:') throw new Error('desktop-update-feed policy: public_feed_base must be https');
  const timeout = cli.download_timeout_ms;
  if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) throw new Error('desktop-first-run policy: cli_package.download_timeout_ms must be a number');
  return {
    bundledDir: field(cli, 'bundled_dir', 'cli_package'),
    packageName: field(cli, 'package_name', 'cli_package'),
    installerName: field(cli, 'installer_name', 'cli_package'),
    checksumsName: field(inst, 'checksums_name', 'installer'),
    feedDir: new URL(field(cli, 'feed_dir', 'cli_package'), feedBase).toString().replace(/%7Bchannel%7D/gi, '{channel}'),
    pointerUrl: new URL(field(cli, 'pointer_name', 'cli_package'), feedBase).toString(),
    downloadTimeoutMs: timeout,
  };
}

let cached: CliReleasePolicy | null = null;
export function cliReleasePolicy(): CliReleasePolicy {
  cached ??= parseCliReleasePolicy(firstRunPolicyPack, feedPolicyPack);
  return cached;
}

// ── versions ───────────────────────────────────────────────────────────────────────

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Semver order including prereleases (0.4.11-dev.0 > 0.4.10 · 0.4.11-dev.0 < 0.4.11); null when either is not a version. */
export function compareReleaseVersions(a: string, b: string): -1 | 0 | 1 | null {
  const ma = SEMVER.exec(a.trim());
  const mb = SEMVER.exec(b.trim());
  if (!ma || !mb) return null;
  for (let i = 1; i <= 3; i += 1) {
    const d = Number(ma[i]) - Number(mb[i]);
    if (d) return d > 0 ? 1 : -1;
  }
  const pa = ma[4];
  const pb = mb[4];
  if (!pa || !pb) return pa === pb ? 0 : pa ? -1 : 1;
  const xa = pa.split('.');
  const xb = pb.split('.');
  for (let i = 0; i < Math.max(xa.length, xb.length); i += 1) {
    const sa = xa[i];
    const sb = xb[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    if (sa === sb) continue;
    const na = /^\d+$/.test(sa) ? Number(sa) : null;
    const nb = /^\d+$/.test(sb) ? Number(sb) : null;
    if (na !== null && nb !== null) return na > nb ? 1 : -1;
    if (na !== null) return -1;
    if (nb !== null) return 1;
    return sa > sb ? 1 : -1;
  }
  return 0;
}

/** A prerelease app (0.4.11-dev.0) follows the feed's dev channel; a plain version follows stable. */
export function channelOfVersion(version: string): 'dev' | 'stable' {
  return SEMVER.exec(version.trim())?.[4] ? 'dev' : 'stable';
}

// ── source ─────────────────────────────────────────────────────────────────────────

/** The package shipped inside the app: paths and the version read from the package itself. */
export interface BundledCli { readonly installer: string; readonly tarball: string; readonly version: string | null }

export type CliSource =
  | { readonly kind: 'bundled'; readonly version: string; readonly installer: string; readonly tarball: string }
  | { readonly kind: 'feed'; readonly version: string; readonly channel: 'dev' | 'stable'; readonly installer: Uint8Array; readonly tarball: Uint8Array }
  /** No package of the app's release anywhere: the latest public release; `why` is one log line. */
  | { readonly kind: 'latest'; readonly why: string };

export interface CliReleaseDeps {
  /** This app's version (app.getVersion()). */
  readonly appVersion: string;
  /** The package inside the app, or null when this build carries none. */
  readonly bundled: () => BundledCli | null;
  /** The installed CLI's version (install.json), or null when unknown. */
  readonly installedVersion: () => string | null;
  /** Write a verified feed package somewhere private; returns its path. */
  readonly savePackage: (tarball: Uint8Array) => string;
  /** Snapshot the current CLI install before an in-place update so a failed restart can roll back. */
  readonly snapshot?: () => void;
  /** Restore the snapshotted CLI install when the updated daemon fails to answer. */
  readonly rollback?: () => Promise<boolean> | boolean;
  /** Default: cliReleasePolicy() (the bundled policy packs). */
  readonly policy?: CliReleasePolicy;
}

/** The app's own release: bundled → feed channel (pointer names this version, checksums match) → latest (with the reason). */
export async function pickCliSource(policy: CliReleasePolicy, deps: Pick<CliReleaseDeps, 'appVersion' | 'bundled'>, get: HttpGet): Promise<CliSource> {
  const bundled = deps.bundled();
  if (bundled && bundled.version && compareReleaseVersions(bundled.version, deps.appVersion) === 0) {
    return { kind: 'bundled', version: bundled.version, installer: bundled.installer, tarball: bundled.tarball };
  }
  const notBundled = bundled ? `the package inside the app is ${bundled.version ?? 'unreadable'}, not ${deps.appVersion}` : 'no package inside the app';
  const channel = channelOfVersion(deps.appVersion);
  const opts = { manualRedirect: false, timeoutMs: policy.downloadTimeoutMs };
  try {
    const pointer = await get(policy.pointerUrl, opts);
    if (pointer.status !== 200) return { kind: 'latest', why: `${notBundled}; update feed pointer HTTP ${pointer.status}` };
    const parsed = JSON.parse(new TextDecoder().decode(pointer.body)) as { channels?: Record<string, { version?: unknown }> };
    const named = parsed.channels?.[channel]?.version;
    if (typeof named !== 'string' || compareReleaseVersions(named, deps.appVersion) !== 0) {
      return { kind: 'latest', why: `${notBundled}; update feed ${channel} is ${typeof named === 'string' ? named : 'empty'}, not ${deps.appVersion}` };
    }
    const dir = policy.feedDir.replace('{channel}', channel);
    const [sums, installer, tarball] = await Promise.all([
      get(`${dir}${policy.checksumsName}`, opts), get(`${dir}${policy.installerName}`, opts), get(`${dir}${policy.packageName}`, opts),
    ]);
    if (sums.status !== 200 || installer.status !== 200 || tarball.status !== 200) {
      return { kind: 'latest', why: `${notBundled}; update feed ${channel} ${deps.appVersion} package not served (HTTP ${sums.status}/${installer.status}/${tarball.status})` };
    }
    const list = new TextDecoder().decode(sums.body);
    for (const [name, body] of [[policy.installerName, installer.body], [policy.packageName, tarball.body]] as const) {
      const expected = checksumFor(list, name);
      if (!expected || expected !== sha256Hex(body)) return { kind: 'latest', why: `${notBundled}; update feed ${name} failed its checksum — not used` };
    }
    return { kind: 'feed', version: deps.appVersion, channel, installer: installer.body, tarball: tarball.body };
  } catch (error) {
    return { kind: 'latest', why: `${notBundled}; update feed unreachable (${error instanceof Error ? error.message : String(error)})` };
  }
}

/** Should the installed CLI be raised to the app's release? Only when it is known and older (never lowered). */
export function needsCliUpgrade(installed: string | null, appVersion: string): boolean {
  return installed !== null && compareReleaseVersions(installed, appVersion) === -1;
}

/** The install step's line after the latest public release went in: honest when it is older than the app. */
export function latestInstalledLine(tag: string, appVersion: string | null): string {
  const version = tag.replace(/^v/, '');
  if (appVersion && compareReleaseVersions(version, appVersion) === -1) {
    return `Elanous ${tag} installed — older than this app (${appVersion}); some features may be missing until it updates`;
  }
  return `Elanous ${tag} installed`;
}

export const nodeHttpGet: HttpGet = async (url, { manualRedirect, timeoutMs }) => {
  const r = await fetch(url, { redirect: manualRedirect ? 'manual' : 'follow', signal: AbortSignal.timeout(timeoutMs) });
  const body = manualRedirect ? new Uint8Array() : new Uint8Array(await r.arrayBuffer());
  return { status: r.status, location: r.headers.get('location'), body };
};

export function saveInstallerScript(dir: string, script: Uint8Array): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const folder = mkdtempSync(join(dir, 'installer-'));
  const path = join(folder, 'install.sh');
  writeFileSync(path, script, { mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

/** The CLI package shipped inside the app (resources/<bundled_dir>/), with the version read from the package itself. */
export function bundledCli(resourcesDir: string, policy: CliReleasePolicy, exec: typeof execFileSync = execFileSync): BundledCli | null {
  const dir = join(resourcesDir, policy.bundledDir);
  const tarball = join(dir, policy.packageName);
  const installer = join(dir, policy.installerName);
  if (!existsSync(tarball) || !existsSync(installer)) return null;
  let version: string | null = null;
  try {
    // Windows: the system bsdtar (a GNU tar from Git/MSYS2 earlier on PATH reads «C:\…» as a remote host) · no console flash.
    // The folder goes in as cwd, never as an argument: tar.exe cannot open a Korean path on an English Windows (tar-place.ts).
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    const raw = exec(tar, ['-xzOf', policy.packageName, 'package/package.json'], { cwd: dir, encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    const v = (JSON.parse(raw) as { version?: unknown }).version;
    version = typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch { version = null; }
  return { installer, tarball, version };
}

/** A verified feed package, written somewhere private for `install.sh --source`. */
export function savePackageFile(dir: string, tarball: Uint8Array, name: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const folder = mkdtempSync(join(dir, 'package-'));
  const path = join(folder, name);
  writeFileSync(path, tarball, { mode: 0o600 });
  return path;
}
