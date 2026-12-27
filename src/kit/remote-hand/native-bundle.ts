/**
 * SPOT-TOOLS-PREBUILT — Builder and verifier for private prebuilt native-module bundles.
 *
 * Builds one `.tar.gz` per (nodeVersion, linux-arch, libc, bun.lock sha256) containing ONLY
 * the `build/` folders of `node-pty`, `keytar`, `utf-8-validate`, and `bufferutil`.
 * Excludes secrets and application source, records build host and command in a sidecar
 * manifest, and writes atomically so interrupted or concurrent builds leave no partial file.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { CLOUD_VM_POLICY_PATH } from './cloud-vm-ready.js';

export const DEFAULT_NATIVE_MODULES = ['node-pty', 'keytar', 'utf-8-validate', 'bufferutil'] as const;
export const DEFAULT_NATIVE_ARCHITECTURES = ['linux-arm64', 'linux-x64'] as const;

export interface NativeBundlePolicy {
  readonly modules: readonly string[];
  readonly architectures: readonly string[];
  readonly bucket: string;
  readonly signedUrlTtlSec: number;
}

export function loadNativeBundlePolicy(policyPath = CLOUD_VM_POLICY_PATH): NativeBundlePolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8'))?.native_bundle;
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid native_bundle policy');
  }
  const modules = Array.isArray(raw.modules) && raw.modules.length > 0 && raw.modules.every((m: unknown) => typeof m === 'string' && /^[a-z0-9-]+$/i.test(m))
    ? (raw.modules as string[])
    : [...DEFAULT_NATIVE_MODULES];
  const architectures = Array.isArray(raw.architectures) && raw.architectures.length > 0 && raw.architectures.every((a: unknown) => typeof a === 'string' && a.trim())
    ? (raw.architectures as string[])
    : [...DEFAULT_NATIVE_ARCHITECTURES];
  const bucket = typeof raw.bucket === 'string' && /^gs:\/\/[a-z0-9._-]+$/i.test(raw.bucket)
    ? raw.bucket
    : 'gs://elanous-spot-cells';
  const minTtl = typeof raw.min_signed_url_ttl_sec === 'number' && Number.isFinite(raw.min_signed_url_ttl_sec)
    ? Math.trunc(raw.min_signed_url_ttl_sec)
    : 60;
  const maxTtl = typeof raw.max_signed_url_ttl_sec === 'number' && Number.isFinite(raw.max_signed_url_ttl_sec)
    ? Math.trunc(raw.max_signed_url_ttl_sec)
    : 900;
  const rawTtl = typeof raw.signed_url_ttl_sec === 'number' && Number.isFinite(raw.signed_url_ttl_sec)
    ? Math.trunc(raw.signed_url_ttl_sec)
    : maxTtl;
  const signedUrlTtlSec = Math.max(minTtl, Math.min(maxTtl, rawTtl));
  return { modules, architectures, bucket, signedUrlTtlSec };
}

export interface NativeBundleKeyParts {
  readonly nodeVersion: string;
  readonly arch: string;
  readonly libc: string;
  readonly lockHash: string;
}

export function normalizeLinuxArch(arch: string): 'arm64' | 'x64' {
  const trimmed = arch.trim().toLowerCase();
  if (trimmed === 'arm64' || trimmed === 'aarch64' || trimmed === 'linux-arm64') return 'arm64';
  if (trimmed === 'x64' || trimmed === 'x86_64' || trimmed === 'amd64' || trimmed === 'linux-x64') return 'x64';
  throw new Error(`unsupported linux arch: ${arch}`);
}

export function nativeBundleKey(parts: NativeBundleKeyParts): string {
  const nodeVer = parts.nodeVersion.trim().replace(/^v/, '');
  if (!/^[0-9]+(?:\.[0-9]+){0,2}$/.test(nodeVer)) {
    throw new Error(`invalid nodeVersion: ${parts.nodeVersion}`);
  }
  const arch = normalizeLinuxArch(parts.arch);
  const libc = parts.libc.trim().toLowerCase();
  if (!/^(glibc|musl)$/.test(libc)) {
    throw new Error(`unsupported libc: ${parts.libc}`);
  }
  const lockHash = parts.lockHash.trim().toLowerCase();
  if (!/^[a-f0-9]{16,64}$/.test(lockHash)) {
    throw new Error(`invalid lockHash: ${parts.lockHash}`);
  }
  return `node-${nodeVer}-linux-${arch}-${libc}-${lockHash.slice(0, 16)}`;
}

export function sha256File(filePath: string): string {
  const buf = readFileSync(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

export function validateBundleEntries(
  entries: readonly string[],
  modules: readonly string[] = DEFAULT_NATIVE_MODULES,
): { readonly ok: true } | { readonly ok: false; readonly reason: string; readonly forbidden: readonly string[] } {
  const allowedSet = new Set(modules);
  const forbidden: string[] = [];
  const seenModules = new Set<string>();

  for (const rawEntry of entries) {
    const entry = rawEntry.replace(/^\.\//, '').replace(/\/+$/, '');
    if (!entry) continue;
    if (entry.startsWith('/') || entry.includes('\\') || entry.split('/').includes('..')) {
      forbidden.push(rawEntry);
      continue;
    }
    const parts = entry.split('/');
    if (parts[0] !== 'node_modules') {
      forbidden.push(rawEntry);
      continue;
    }
    if (parts.length === 1) continue;
    const mod = parts[1]!;
    if (!allowedSet.has(mod)) {
      forbidden.push(rawEntry);
      continue;
    }
    if (parts.length === 2) continue;
    if (parts[2] !== 'build') {
      forbidden.push(rawEntry);
      continue;
    }
    seenModules.add(mod);
  }

  if (forbidden.length > 0) {
    return { ok: false, reason: 'forbidden-bundle-entries', forbidden };
  }
  if (seenModules.size === 0) {
    return { ok: false, reason: 'empty-bundle', forbidden: [] };
  }
  return { ok: true };
}

export interface NativeBundleManifest {
  readonly key: string;
  readonly nodeVersion: string;
  readonly arch: 'arm64' | 'x64';
  readonly libc: string;
  readonly lockHash: string;
  readonly modules: readonly string[];
  readonly buildHost: string;
  readonly command: string;
  readonly builtAt: string;
  readonly sha256: string;
  readonly files: readonly string[];
}

export interface BuildNativeBundleInput {
  readonly repoRoot: string;
  readonly outDir: string;
  readonly nodeVersion: string;
  readonly arch: string;
  readonly libc: string;
  readonly buildHost: string;
  readonly command?: string;
  readonly modules?: readonly string[];
}

export interface BuildNativeBundleResult {
  readonly reused: boolean;
  readonly key: string;
  readonly bundlePath: string;
  readonly manifestPath: string;
  readonly sha256: string;
  readonly manifest: NativeBundleManifest;
}

function collectBuildFiles(repoRoot: string, modules: readonly string[]): string[] {
  const files: string[] = [];
  for (const mod of modules) {
    const buildDir = join(repoRoot, 'node_modules', mod, 'build');
    if (!existsSync(buildDir) || !statSync(buildDir).isDirectory()) {
      throw new Error(`missing build folder for module ${mod}: ${buildDir}`);
    }
    const walk = (relDir: string): void => {
      const absDir = join(repoRoot, relDir);
      for (const name of readdirSync(absDir).sort()) {
        const relPath = posix.join(relDir, name);
        const absPath = join(repoRoot, relPath);
        const st = statSync(absPath);
        if (st.isDirectory()) walk(relPath);
        else if (st.isFile()) files.push(relPath);
      }
    };
    walk(posix.join('node_modules', mod, 'build'));
  }
  return files;
}

export function buildNativeBundle(input: BuildNativeBundleInput): BuildNativeBundleResult {
  const modules = input.modules ?? DEFAULT_NATIVE_MODULES;
  const lockPath = join(input.repoRoot, 'bun.lock');
  if (!existsSync(lockPath)) {
    throw new Error(`missing bun.lock at ${lockPath}`);
  }
  const lockHash = sha256File(lockPath);
  const arch = normalizeLinuxArch(input.arch);
  const key = nativeBundleKey({ nodeVersion: input.nodeVersion, arch, libc: input.libc, lockHash });
  mkdirSync(input.outDir, { recursive: true });

  const bundlePath = join(input.outDir, `${key}.tar.gz`);
  const manifestPath = join(input.outDir, `${key}.manifest.json`);

  if (existsSync(bundlePath) && existsSync(manifestPath)) {
    try {
      const existing = JSON.parse(readFileSync(manifestPath, 'utf8')) as NativeBundleManifest;
      if (existing.key === key && sha256File(bundlePath) === existing.sha256) {
        return { reused: true, key, bundlePath, manifestPath, sha256: existing.sha256, manifest: existing };
      }
    } catch {
      // Corrupt or unreadable manifest triggers a clean rebuild.
    }
  }

  const files = collectBuildFiles(input.repoRoot, modules);
  const check = validateBundleEntries(files, modules);
  if (!check.ok) {
    throw new Error(`${check.reason}: ${check.forbidden.join(', ')}`);
  }

  const tmpBundle = join(input.outDir, `.${key}.tar.gz.tmp.${process.pid}.${Date.now()}`);
  const tmpManifest = join(input.outDir, `.${key}.manifest.json.tmp.${process.pid}.${Date.now()}`);
  const command = input.command ?? `bun install --frozen-lockfile && tar -czf ${key}.tar.gz`;

  try {
    const tarCreate = spawnSync('tar', ['-czf', tmpBundle, '-C', input.repoRoot, ...files], { encoding: 'utf8' });
    if (tarCreate.status !== 0) {
      throw new Error(`tar create failed: ${tarCreate.stderr || tarCreate.stdout}`);
    }
    const tarList = spawnSync('tar', ['-tzf', tmpBundle], { encoding: 'utf8' });
    if (tarList.status !== 0) {
      throw new Error(`tar list failed: ${tarList.stderr || tarList.stdout}`);
    }
    const archivedEntries = tarList.stdout.split(/\r?\n/).filter(Boolean);
    const archiveCheck = validateBundleEntries(archivedEntries, modules);
    if (!archiveCheck.ok) {
      throw new Error(`${archiveCheck.reason}: ${archiveCheck.forbidden.join(', ')}`);
    }

    const sha256 = sha256File(tmpBundle);
    const manifest: NativeBundleManifest = {
      key,
      nodeVersion: input.nodeVersion.trim().replace(/^v/, ''),
      arch,
      libc: input.libc.trim().toLowerCase(),
      lockHash,
      modules: [...modules],
      buildHost: input.buildHost,
      command,
      builtAt: new Date().toISOString(),
      sha256,
      files,
    };
    writeFileSync(tmpManifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    renameSync(tmpBundle, bundlePath);
    renameSync(tmpManifest, manifestPath);
    return { reused: false, key, bundlePath, manifestPath, sha256, manifest };
  } finally {
    rmSync(tmpBundle, { force: true });
    rmSync(tmpManifest, { force: true });
  }
}
