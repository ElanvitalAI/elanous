// Trust checks for the desktop app's update feed and installer: the signed pointer, the installer digest and its
// Authenticode signer. `eln desktop update` and the office rollout run them from a CLI install, which does not carry the
// desktop app's source, so they live here and the app re-exports them.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { canonicalJson, repairPolicy, verifyDetached } from '../../apps/desktop/src/doctor-remedy.js';
import { spawnWindowsPowerShell } from './win-powershell-child.cjs';

export type FeedFetch = (url: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>;

export type FeedTrustedKeys = ReadonlyArray<{ kid: string; spki: string }>;

export function verifiedFeedPointer(raw: any, keys: FeedTrustedKeys = repairPolicy().trustedKeys) {
  const { signature, ...unsigned } = raw ?? {};
  const key = keys.find(k => k.kid === raw?.kid);
  if (raw?.v !== 1 || !key || typeof signature !== 'string' ||
      !verifyDetached(Buffer.from(canonicalJson(unsigned)), Buffer.from(signature, 'base64'), [key.spki]))
    throw Error('Untrusted update feed pointer');
  return raw;
}

const semverRe = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/u;

export interface ArtifactDigests {
  readonly size: number;
  readonly sha256Hex: string;
  readonly sha512Base64: string;
}

export interface SignatureVerificationResult {
  readonly valid: boolean;
  readonly publisher?: string;
  readonly timestamped?: boolean;
  readonly reason?: string;
}

export interface ElectronUpdaterFeedFile {
  readonly url: string;
  readonly sha512: string;
  readonly size: number;
}

export interface ElectronUpdaterFeed {
  readonly version: string;
  readonly files: readonly ElectronUpdaterFeedFile[];
  readonly path: string;
  readonly sha512: string;
  readonly releaseDate: string;
}

// Stream large installers off the Electron main thread's synchronous read path.
export async function verifyFeedArtifact(file: string, sha512: string, size?: number): Promise<boolean> {
  const digest = createHash('sha512');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    digest.update(chunk);
    bytes += chunk.length;
  }
  return digest.digest('base64') === sha512 && (size === undefined || bytes === size);
}

/** Compute real file size, uppercase SHA-256 hex (for winget), and base64 SHA-512 (for electron-updater). */
export function computeArtifactDigests(filePath: string): ArtifactDigests {
  const buf = readFileSync(filePath);
  const size = statSync(filePath).size;
  return {
    size,
    sha256Hex: createHash('sha256').update(buf).digest('hex').toUpperCase(),
    sha512Base64: createHash('sha512').update(buf).digest('base64'),
  };
}

/** Parse electron-updater `latest.yml` deterministically. Returns null on invalid or incomplete feed. */
export function parseElectronUpdaterFeed(yamlText: string): ElectronUpdaterFeed | null {
  const version = /^version:\s*['"]?([^\s'"]+)['"]?\s*$/mu.exec(yamlText)?.[1]?.trim();
  const path = /^path:\s*['"]?([^\s'"]+)['"]?\s*$/mu.exec(yamlText)?.[1]?.trim();
  const sha512 = /^sha512:\s*['"]?([^\s'"]+)['"]?\s*$/mu.exec(yamlText)?.[1]?.trim();
  const sizeRaw = /^\s+size:\s*(\d+)\s*$/mu.exec(yamlText)?.[1];
  const releaseDate = /^releaseDate:\s*['"]?([^'"\n]+)['"]?\s*$/mu.exec(yamlText)?.[1]?.trim() ?? '';
  const size = sizeRaw ? Number.parseInt(sizeRaw, 10) : NaN;
  if (!version || !semverRe.test(version) || !path || !sha512 || !Number.isInteger(size) || size <= 0) {
    return null;
  }
  return {
    version,
    files: [{ url: path, sha512, size }],
    path,
    sha512,
    releaseDate,
  };
}

export async function authenticode(file: string): Promise<SignatureVerificationResult> {
  if (!process.env.SystemRoot) throw new Error('SystemRoot unavailable');
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await spawnWindowsPowerShell((exe, args, env) =>
    promisify(execFile)(exe, args, { windowsHide: true, env }), [
    '-NoProfile', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [Text.Encoding]::UTF8
      $s = Get-AuthenticodeSignature -LiteralPath $env:UPDATE_INSTALLER
      $name = if ($s.SignerCertificate) { $s.SignerCertificate.GetNameInfo('SimpleName', $false) }
      @{ valid = ($s.Status -eq 'Valid'); timestamped = [bool]$s.TimeStamperCertificate; publisher = $name; reason = [string]$s.Status } | ConvertTo-Json -Compress
    `,
  ], { ...process.env, UPDATE_INSTALLER: file }, shell);
  return JSON.parse(stdout.trim()) as SignatureVerificationResult;
}
