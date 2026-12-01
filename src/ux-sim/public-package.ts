// SIM-PUBLIC-PACKAGE (0.4.13 P1) — Public Elanous Sim package contract, internal-path
// reference ratchet, and isolated empty-machine staging/install verifier.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { scanPackInternalRefs } from '../market/pack-internal-refs.js';

export const PUBLIC_SIM_VERBS = ['init', 'run', 'watch', 'approve'] as const;
export type PublicSimVerb = (typeof PUBLIC_SIM_VERBS)[number];

export const PUBLIC_SIM_PACKAGE_DIR = join(resolve(import.meta.dir, '../..'), 'packages/elanous-sim');

export interface PublicPackageRefHit {
  readonly file: string;
  readonly line: number;
  readonly marker: string;
}

export interface PublicPackageRefScanResult {
  readonly ok: boolean;
  readonly scannedFiles: readonly string[];
  readonly hits: readonly PublicPackageRefHit[];
}

export interface PublicPackageContractResult {
  readonly ok: boolean;
  readonly issues: readonly string[];
  readonly packageName: string | null;
  readonly binEntry: string | null;
  readonly refScan: PublicPackageRefScanResult;
}

export interface StagedPublicPackage {
  readonly installRoot: string;
  readonly packageDir: string;
  readonly binPath: string;
  readonly fileCount: number;
}

// Dynamic token construction keeps internal-ref detection self-contained without introducing
// hardcoded private-infrastructure literals into production source.
function buildHqAssumptionPatterns(): ReadonlyArray<{ readonly marker: string; readonly pattern: RegExp }> {
  const hqDir = ['elanous', 'hq'].join('-');
  const seatState = ['seat', 'state'].join('-');
  const repoGit = ['repo', 'git'].join('.');
  const hostA = ['ms', 'hq'].join('');
  const hostB = ['mini', 'm5'].join('');
  const hostC = ['ms', 'b1'].join('');
  const macHome = ['', 'Users', ''].join('/');
  const linuxHome = ['', 'home', ''].join('/');
  return [
    { marker: 'hq-workspace-ref', pattern: new RegExp(hqDir, 'gi') },
    { marker: 'seat-state-ref', pattern: new RegExp(seatState, 'gi') },
    { marker: 'bare-repo-ref', pattern: new RegExp(`\\b${repoGit.replace('.', '\\.')}\\b`, 'gi') },
    { marker: 'internal-host-ref', pattern: new RegExp(`\\b(?:${hostA}|${hostB}|${hostC})\\b`, 'gi') },
    { marker: 'absolute-home-path', pattern: new RegExp(`(?:${macHome}|${linuxHome})[A-Za-z0-9._-]+`, 'g') },
  ];
}

function collectPackageFiles(rootDir: string, currentDir = rootDir, acc: string[] = []): string[] {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectPackageFiles(rootDir, full, acc);
    } else if (entry.isFile()) {
      acc.push(full);
    }
  }
  return acc.sort();
}

/** Ratchet scanner: rejects any internal docs, private PR, HQ workspace, host, or home-path reference inside packages/elanous-sim. */
export function scanPublicSimPackageInternalRefs(pkgDir = PUBLIC_SIM_PACKAGE_DIR): PublicPackageRefScanResult {
  if (!existsSync(pkgDir)) {
    return { ok: false, scannedFiles: [], hits: [{ file: pkgDir, line: 0, marker: 'missing-package-dir' }] };
  }
  const files = collectPackageFiles(pkgDir);
  const loaded = files.map((abs) => ({
    path: relative(pkgDir, abs),
    text: readFileSync(abs, 'utf8'),
  }));

  const hits: PublicPackageRefHit[] = [];
  for (const hit of scanPackInternalRefs(loaded)) {
    hits.push({ file: hit.file, line: hit.line, marker: hit.marker });
  }

  const hqPatterns = buildHqAssumptionPatterns();
  for (const file of loaded) {
    const lines = file.text.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      for (const { marker, pattern } of hqPatterns) {
        pattern.lastIndex = 0;
        if (pattern.test(line)) {
          hits.push({ file: file.path, line: i + 1, marker });
        }
      }
    }
  }

  return {
    ok: hits.length === 0,
    scannedFiles: loaded.map((f) => f.path),
    hits,
  };
}

/** Validate package.json metadata, 4-verb CLI presence, and zero internal references. */
export function verifyPublicSimPackageContract(pkgDir = PUBLIC_SIM_PACKAGE_DIR): PublicPackageContractResult {
  const issues: string[] = [];
  const pkgJsonPath = join(pkgDir, 'package.json');
  if (!existsSync(pkgJsonPath)) {
    return {
      ok: false,
      issues: ['missing-package-json'],
      packageName: null,
      binEntry: null,
      refScan: scanPublicSimPackageInternalRefs(pkgDir),
    };
  }

  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
    name?: unknown;
    type?: unknown;
    bin?: Record<string, string>;
    files?: unknown;
  };

  const packageName = typeof pkg.name === 'string' ? pkg.name : null;
  if (!packageName) issues.push('missing-package-name');
  if (pkg.type !== 'module') issues.push('package-type-must-be-module');

  const binEntry = pkg.bin?.['elanous-sim'] ?? null;
  if (!binEntry) {
    issues.push('missing-elanous-sim-bin');
  } else {
    const absBin = join(pkgDir, binEntry);
    if (!existsSync(absBin)) {
      issues.push('missing-bin-file');
    } else {
      const binSrc = readFileSync(absBin, 'utf8');
      for (const verb of PUBLIC_SIM_VERBS) {
        if (!binSrc.includes(`'${verb}'`)) issues.push(`bin-missing-verb:${verb}`);
      }
    }
  }

  if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
    issues.push('missing-files-allowlist');
  }

  const refScan = scanPublicSimPackageInternalRefs(pkgDir);
  if (!refScan.ok) {
    for (const hit of refScan.hits) {
      issues.push(`internal-ref:${hit.file}:${hit.line}:${hit.marker}`);
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    packageName,
    binEntry,
    refScan,
  };
}

/**
 * Stage only the published package.json `files` allowlist + package.json into an isolated
 * empty-machine directory outside the repository, simulating `bun add @elanous/sim` / `npm install`.
 */
export function stagePublicSimPackageInstall(installRoot: string, pkgDir = PUBLIC_SIM_PACKAGE_DIR): StagedPublicPackage {
  const pkgJsonPath = join(pkgDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
    name: string;
    bin: Record<string, string>;
    files: string[];
  };
  const packageDir = join(installRoot, 'node_modules', ...pkg.name.split('/'));
  mkdirSync(packageDir, { recursive: true });
  cpSync(pkgJsonPath, join(packageDir, 'package.json'));

  for (const rel of pkg.files) {
    const src = join(pkgDir, rel);
    const dst = join(packageDir, rel);
    if (!existsSync(src)) continue;
    if (statSync(src).isDirectory()) {
      cpSync(src, dst, { recursive: true });
    } else {
      mkdirSync(join(dst, '..'), { recursive: true });
      cpSync(src, dst);
    }
  }

  const binPath = join(packageDir, pkg.bin['elanous-sim']!);
  const fileCount = collectPackageFiles(packageDir).length;
  return { installRoot, packageDir, binPath, fileCount };
}
