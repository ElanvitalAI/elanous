// YAML-PLUGIN-PACKAGE (0.4.9 P1 · 내부 문서 `YAML-SYSTEM` §4):
// Packages YAML definition units (loop agents, graphs, policies, roles, schedules, plus supporting
// code nodes, prompts, knowhow, and sim scenarios) into one portable marketplace plugin format
// (`elanous.package.yaml` <-> marketplace `plugin.json`) with runtime/kit semver compatibility checks,
// SHA-256 pin verification, policy-key conflict prevention, and atomic install/uninstall lifecycle.

import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const YAML_PACKAGE_FILENAME = 'elanous.package.yaml';

export interface YamlPackageRequires {
  readonly elanous: string;
  readonly kits: Readonly<Record<string, string>>;
  readonly nodeKinds: readonly string[];
  readonly actionKinds: readonly string[];
  readonly packages: readonly string[];
  readonly duties: readonly string[];
}

export interface YamlPackageProvides {
  readonly graphs: readonly string[];
  readonly agents: readonly string[];
  readonly policies: readonly string[];
  readonly roles: readonly string[];
  readonly schedules: readonly string[];
  readonly nodes: readonly string[];
  readonly prompts: readonly string[];
  readonly knowhow: readonly string[];
  readonly scenarios: readonly string[];
  readonly duties: readonly string[];
}

export interface YamlPackageTrust {
  readonly network: boolean;
  readonly shell: 'none' | 'closed-set' | 'open';
  readonly secrets: readonly string[];
}

export interface YamlPackageManifest {
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly requires: YamlPackageRequires;
  readonly provides: YamlPackageProvides;
  readonly pins: Readonly<Record<string, string>>;
  readonly trust: YamlPackageTrust;
  readonly packageDir: string;
  readonly policyKeys: readonly string[];
  readonly scheduleIds: readonly string[];
}

export interface InstalledYamlPackageRecord {
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly installedAt: string;
  readonly installDir: string;
  readonly requires: YamlPackageRequires;
  readonly provides: YamlPackageProvides;
  readonly policyKeys: readonly string[];
  readonly scheduleIds: readonly string[];
  readonly manifestSha256: string;
}

export interface InstalledYamlPackageLedger {
  readonly version: 1;
  readonly packages: Record<string, InstalledYamlPackageRecord>;
}

export interface MarketCatalogPackageEntry {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly sourceUrl: string;
  readonly manifestSha256: string;
  readonly requires: { readonly elanous: string; readonly kits: Readonly<Record<string, string>> };
  readonly unitKinds: readonly string[];
  readonly trust: YamlPackageTrust;
  readonly pricing: { readonly model: 'free' };
}

const PACKAGE_NAME_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[A-Za-z0-9.-]+)?$/;
const SHA256_PIN_RE = /^sha256:([0-9a-f]{64})$/;

type Dict = Record<string, unknown>;

function asObject(value: unknown, label: string): Dict {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Dict;
}

function asStringArray(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string' && item.trim().length !== 0)) {
    throw new Error(`${label} must be an array of non-empty strings`);
  }
  if (new Set(value).size !== value.length) {
    throw new Error(`${label} must not contain duplicates`);
  }
  return value.map((item) => item.trim());
}

function parseSemverTuple(raw: string): [number, number, number] | null {
  const m = SEMVER_RE.exec(raw.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function parsePartialTuple(raw: string): { major: number; minor?: number; patch?: number } | null {
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-[A-Za-z0-9.-]+)?$/.exec(raw.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    ...(m[2] !== undefined ? { minor: Number(m[2]) } : {}),
    ...(m[3] !== undefined ? { patch: Number(m[3]) } : {}),
  };
}

function compareSemver(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

/** Evaluates standard semver comparators (`>=`, `>`, `<=`, `<`, `^`, `~`, exact, and space-separated AND clauses). */
export function satisfiesSemverRange(actualVersion: string, rangeExpr: string): boolean {
  const actual = parseSemverTuple(actualVersion);
  if (!actual) return false;
  const clauses = rangeExpr.trim().split(/\s+/).filter(Boolean);
  if (clauses.length === 0) return false;

  for (const clause of clauses) {
    if (clause.startsWith('>=')) {
      const target = parsePartialTuple(clause.slice(2));
      if (!target) return false;
      if (compareSemver(actual, [target.major, target.minor ?? 0, target.patch ?? 0]) < 0) return false;
    } else if (clause.startsWith('<=')) {
      const target = parsePartialTuple(clause.slice(2));
      if (!target) return false;
      if (compareSemver(actual, [target.major, target.minor ?? Number.MAX_SAFE_INTEGER, target.patch ?? Number.MAX_SAFE_INTEGER]) > 0) return false;
    } else if (clause.startsWith('>')) {
      const target = parsePartialTuple(clause.slice(1));
      if (!target) return false;
      if (compareSemver(actual, [target.major, target.minor ?? 0, target.patch ?? 0]) <= 0) return false;
    } else if (clause.startsWith('<')) {
      const target = parsePartialTuple(clause.slice(1));
      if (!target) return false;
      if (compareSemver(actual, [target.major, target.minor ?? 0, target.patch ?? 0]) >= 0) return false;
    } else if (clause.startsWith('^')) {
      const target = parsePartialTuple(clause.slice(1));
      if (!target) return false;
      const lower: [number, number, number] = [target.major, target.minor ?? 0, target.patch ?? 0];
      const upper: [number, number, number] =
        target.major !== 0
          ? [target.major + 1, 0, 0]
          : target.minor !== undefined && target.minor !== 0
            ? [0, target.minor + 1, 0]
            : target.minor === undefined
              ? [1, 0, 0]
              : [0, 0, (target.patch ?? 0) + 1];
      if (compareSemver(actual, lower) < 0 || compareSemver(actual, upper) >= 0) return false;
    } else if (clause.startsWith('~')) {
      const target = parsePartialTuple(clause.slice(1));
      if (!target) return false;
      const lower: [number, number, number] = [target.major, target.minor ?? 0, target.patch ?? 0];
      const upper: [number, number, number] =
        target.minor === undefined ? [target.major + 1, 0, 0] : [target.major, target.minor + 1, 0];
      if (compareSemver(actual, lower) < 0 || compareSemver(actual, upper) >= 0) return false;
    } else {
      const clean = clause.startsWith('=') ? clause.slice(1) : clause;
      const target = parsePartialTuple(clean);
      if (!target) return false;
      if (actual[0] !== target.major) return false;
      if (target.minor !== undefined && actual[1] !== target.minor) return false;
      if (target.patch !== undefined && actual[2] !== target.patch) return false;
    }
  }
  return true;
}

function sha256Buffer(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

function resolvePackageAsset(root: string, assetPath: string): string {
  if (!assetPath || assetPath.includes('\0') || isAbsolute(assetPath) || assetPath.split(/[\\/]/).includes('..')) {
    throw new Error(`unsafe package asset path: ${assetPath}`);
  }
  const abs = resolve(root, assetPath);
  if (abs !== root && !abs.startsWith(`${root}${sep}`)) {
    throw new Error(`package asset escapes root: ${assetPath}`);
  }
  if (!existsSync(abs)) {
    throw new Error(`package asset not found: ${assetPath}`);
  }
  const realRoot = realpathSync(root);
  const realAsset = realpathSync(abs);
  const rel = relative(realRoot, realAsset);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`package asset symlink escapes root: ${assetPath}`);
  }
  return realAsset;
}

function flattenPolicyKeys(obj: unknown, prefix = '', out: string[] = []): string[] {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [key, val] of Object.entries(obj as Dict)) {
    if (prefix === '' && (key === 'version' || key === 'schema' || key === 'id' || key === 'description')) continue;
    const next = prefix ? `${prefix}.${key}` : key;
    if (val && typeof val === 'object' && !Array.isArray(val)) flattenPolicyKeys(val, next, out);
    else out.push(next);
  }
  return out;
}

function extractScheduleIds(scheduleYamlText: string, relPath: string): string[] {
  const doc = parseYaml(scheduleYamlText);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error(`schedule file ${relPath} must be a YAML object`);
  }
  const obj = doc as Dict;
  if (typeof obj.id === 'string' && obj.id.trim()) return [obj.id.trim()];
  if (Array.isArray(obj.schedules)) {
    return obj.schedules
      .map((row) => (row && typeof row === 'object' ? (row as Dict).id : undefined))
      .filter((id): id is string => typeof id === 'string' && id.trim().length !== 0)
      .map((id) => id.trim());
  }
  return [relPath.replace(/^\.\//, '')];
}

/**
 * Parses and strictly validates `elanous.package.yaml` in `packageDir`:
 * verifies schema, semver, asset containment & existence, SHA-256 pins, policy keys, and schedules.
 */
export function parseYamlPackageManifest(packageDir: string): YamlPackageManifest {
  const root = realpathSync(resolve(packageDir));
  const manifestPath = join(root, YAML_PACKAGE_FILENAME);
  if (!existsSync(manifestPath)) {
    throw new Error(`YAML package manifest not found: ${manifestPath}`);
  }
  const raw = asObject(parseYaml(readFileSync(manifestPath, 'utf8')), YAML_PACKAGE_FILENAME);
  const name = raw.name;
  const version = raw.version;
  const description = raw.description;
  if (typeof name !== 'string' || !PACKAGE_NAME_RE.test(name)) {
    throw new Error(`invalid package name: ${String(name)}`);
  }
  if (typeof version !== 'string' || !parseSemverTuple(version)) {
    throw new Error(`invalid package semver version: ${String(version)}`);
  }
  if (typeof description !== 'string' || !description.trim()) {
    throw new Error('package description must be non-empty');
  }

  const reqRaw = asObject(raw.requires ?? {}, 'requires');
  const elanousReq = reqRaw.elanous;
  if (typeof elanousReq !== 'string' || !elanousReq.trim()) {
    throw new Error('requires.elanous semver range is required');
  }
  const kitsRaw = reqRaw.kits === undefined ? {} : asObject(reqRaw.kits, 'requires.kits');
  const kits: Record<string, string> = {};
  for (const [kitId, range] of Object.entries(kitsRaw)) {
    if (!kitId.trim() || typeof range !== 'string' || !range.trim()) {
      throw new Error(`requires.kits.${kitId} must be a non-empty semver range`);
    }
    kits[kitId.trim()] = range.trim();
  }
  const requires: YamlPackageRequires = {
    elanous: elanousReq.trim(),
    kits,
    nodeKinds: asStringArray(reqRaw.nodeKinds, 'requires.nodeKinds'),
    actionKinds: asStringArray(reqRaw.actionKinds, 'requires.actionKinds'),
    packages: asStringArray(reqRaw.packages, 'requires.packages'),
    duties: asStringArray(reqRaw.duties, 'requires.duties'),
  };

  const provRaw = asObject(raw.provides ?? {}, 'provides');
  const provides: YamlPackageProvides = {
    graphs: asStringArray(provRaw.graphs, 'provides.graphs'),
    agents: asStringArray(provRaw.agents, 'provides.agents'),
    policies: asStringArray(provRaw.policies, 'provides.policies'),
    roles: asStringArray(provRaw.roles, 'provides.roles'),
    schedules: asStringArray(provRaw.schedules, 'provides.schedules'),
    nodes: asStringArray(provRaw.nodes, 'provides.nodes'),
    prompts: asStringArray(provRaw.prompts, 'provides.prompts'),
    knowhow: asStringArray(provRaw.knowhow, 'provides.knowhow'),
    scenarios: asStringArray(provRaw.scenarios, 'provides.scenarios'),
    duties: asStringArray(provRaw.duties, 'provides.duties'),
  };

  const unitAssetCount =
    provides.graphs.length + provides.agents.length + provides.policies.length + provides.roles.length + provides.schedules.length;
  if (unitAssetCount === 0) {
    throw new Error('package provides must declare at least one YAML unit (graphs, agents, policies, roles, or schedules)');
  }

  const allFileAssets = [
    ...provides.graphs,
    ...provides.agents,
    ...provides.policies,
    ...provides.roles,
    ...provides.schedules,
    ...provides.nodes,
    ...provides.prompts,
    ...provides.knowhow,
    ...provides.scenarios,
  ];
  for (const asset of allFileAssets) resolvePackageAsset(root, asset);

  const policyKeySet = new Set<string>();
  for (const pol of provides.policies) {
    const abs = resolvePackageAsset(root, pol);
    const parsed = parseYaml(readFileSync(abs, 'utf8'));
    for (const k of flattenPolicyKeys(parsed)) policyKeySet.add(k);
  }

  const scheduleIdSet = new Set<string>();
  for (const sched of provides.schedules) {
    const abs = resolvePackageAsset(root, sched);
    for (const sid of extractScheduleIds(readFileSync(abs, 'utf8'), sched)) scheduleIdSet.add(sid);
  }

  const pinsRaw = raw.pins === undefined ? {} : asObject(raw.pins, 'pins');
  const pins: Record<string, string> = {};
  for (const [relPath, expectedPin] of Object.entries(pinsRaw)) {
    if (typeof expectedPin !== 'string' || !SHA256_PIN_RE.test(expectedPin)) {
      throw new Error(`pins['${relPath}'] must match sha256:<64-hex>`);
    }
    const abs = resolvePackageAsset(root, relPath);
    const actualHex = sha256Buffer(readFileSync(abs));
    const expectedHex = SHA256_PIN_RE.exec(expectedPin)![1]!;
    if (actualHex !== expectedHex) {
      throw new Error(`pin sha256 mismatch for ${relPath}: expected ${expectedHex}, got ${actualHex}`);
    }
    pins[relPath] = expectedPin;
  }

  const trustRaw = raw.trust === undefined ? {} : asObject(raw.trust, 'trust');
  const shellVal = trustRaw.shell ?? 'closed-set';
  if (shellVal !== 'none' && shellVal !== 'closed-set' && shellVal !== 'open') {
    throw new Error(`trust.shell must be none | closed-set | open, got ${String(shellVal)}`);
  }
  const trust: YamlPackageTrust = {
    network: trustRaw.network === true,
    shell: shellVal,
    secrets: asStringArray(trustRaw.secrets, 'trust.secrets'),
  };

  return {
    name,
    version,
    description: description.trim(),
    requires,
    provides,
    pins,
    trust,
    packageDir: root,
    policyKeys: [...policyKeySet].sort(),
    scheduleIds: [...scheduleIdSet].sort(),
  };
}

/** Compiles a YAML package manifest into an Elanous marketplace-compatible `plugin.json` object. */
export function compileToMarketPluginJson(pkg: YamlPackageManifest): Record<string, unknown> {
  return {
    $schema: 'https://antigravity.google/schemas/v1/plugin.json',
    id: pkg.name,
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    extensions: {
      'ai.elanous': {
        yamlPackage: true,
        requires: pkg.requires,
        provides: pkg.provides,
        pins: pkg.pins,
        trust: pkg.trust,
        pricing: { model: 'free' },
        category: 'YAML Definitions',
      },
    },
  };
}

export function buildMarketCatalogEntry(pkg: YamlPackageManifest, sourceUrl: string): MarketCatalogPackageEntry {
  const manifestText = readFileSync(join(pkg.packageDir, YAML_PACKAGE_FILENAME), 'utf8');
  const unitKinds: string[] = [];
  if (pkg.provides.graphs.length !== 0) unitKinds.push('graph');
  if (pkg.provides.agents.length !== 0) unitKinds.push('agent');
  if (pkg.provides.policies.length !== 0) unitKinds.push('policy');
  if (pkg.provides.roles.length !== 0) unitKinds.push('role');
  if (pkg.provides.schedules.length !== 0) unitKinds.push('schedule');

  return {
    id: pkg.name,
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    sourceUrl,
    manifestSha256: sha256Buffer(manifestText),
    requires: { elanous: pkg.requires.elanous, kits: pkg.requires.kits },
    unitKinds,
    trust: pkg.trust,
    pricing: { model: 'free' },
  };
}

export function installedLedgerPath(universeRoot: string): string {
  return join(resolve(universeRoot), 'defs', 'installed.json');
}

export function installedPackageDir(universeRoot: string, packageName: string): string {
  return join(resolve(universeRoot), 'defs', 'packages', packageName);
}

function writeLedgerAtomic(filePath: string, ledger: InstalledYamlPackageLedger): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${randomBytes(8).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  try {
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw error;
  }
}

export function readInstalledLedger(universeRoot: string): InstalledYamlPackageLedger {
  const path = installedLedgerPath(universeRoot);
  if (!existsSync(path)) return { version: 1, packages: {} };
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<InstalledYamlPackageLedger>;
  if (parsed.version !== 1 || !parsed.packages || typeof parsed.packages !== 'object') {
    throw new Error(`corrupted installed package ledger: ${path}`);
  }
  return { version: 1, packages: { ...(parsed.packages as Record<string, InstalledYamlPackageRecord>) } };
}

export interface InstallYamlPackageOptions {
  readonly universeRoot: string;
  readonly runtimeVersion: string;
  readonly kits: Readonly<Record<string, string>>;
  readonly now?: () => Date;
}

export interface InstallYamlPackageResult {
  readonly ok: true;
  readonly installed: InstalledYamlPackageRecord;
  readonly marketPluginJson: Record<string, unknown>;
}

/**
 * Installs a validated YAML definition plugin package into `<universeRoot>/defs/`:
 * enforces runtime/kit semver compatibility, package dependency satisfaction, no duplicate package names,
 * and zero silent policy-key collisions across installed packages.
 */
export function installYamlPackage(packageDir: string, opts: InstallYamlPackageOptions): InstallYamlPackageResult {
  const pkg = parseYamlPackageManifest(packageDir);

  if (!satisfiesSemverRange(opts.runtimeVersion, pkg.requires.elanous)) {
    throw new Error(
      `incompatible elanous runtime version for '${pkg.name}': requires ${pkg.requires.elanous}, current runtime is ${opts.runtimeVersion}`,
    );
  }
  for (const [kitId, requiredRange] of Object.entries(pkg.requires.kits)) {
    const installedKitVer = opts.kits[kitId];
    if (!installedKitVer) {
      throw new Error(`missing required kit '${kitId}' (${requiredRange}) for package '${pkg.name}'`);
    }
    if (!satisfiesSemverRange(installedKitVer, requiredRange)) {
      throw new Error(
        `incompatible kit '${kitId}' for '${pkg.name}': requires ${requiredRange}, runtime provides ${installedKitVer}`,
      );
    }
  }

  const ledger = readInstalledLedger(opts.universeRoot);
  if (ledger.packages[pkg.name]) {
    throw new Error(`package '${pkg.name}' is already installed (version ${ledger.packages[pkg.name]!.version}); uninstall first`);
  }

  // Check declared package dependencies (e.g. "base-policies@^1").
  for (const depSpec of pkg.requires.packages) {
    const at = depSpec.lastIndexOf('@');
    const depName = at > 0 ? depSpec.slice(0, at) : depSpec;
    const depRange = at > 0 ? depSpec.slice(at + 1) : undefined;
    const found = ledger.packages[depName];
    if (!found) {
      throw new Error(`missing required dependency package '${depName}' for '${pkg.name}'`);
    }
    if (depRange && !satisfiesSemverRange(found.version, depRange)) {
      throw new Error(`dependency '${depName}' version ${found.version} does not satisfy ${depRange} for '${pkg.name}'`);
    }
  }

  // YAML-SYSTEM §4 overlap rule: refuse silent policy-key overwrite across installed packages.
  for (const existing of Object.values(ledger.packages)) {
    const existingSet = new Set(existing.policyKeys);
    const conflict = pkg.policyKeys.find((k) => existingSet.has(k));
    if (conflict) {
      throw new Error(`policy key conflict on '${conflict}': already owned by installed package '${existing.name}'`);
    }
  }

  const targetDir = installedPackageDir(opts.universeRoot, pkg.name);
  mkdirSync(dirname(targetDir), { recursive: true, mode: 0o700 });
  cpSync(pkg.packageDir, targetDir, { recursive: true });

  const marketPluginJson = compileToMarketPluginJson(pkg);
  writeFileSync(join(targetDir, 'plugin.json'), `${JSON.stringify(marketPluginJson, null, 2)}\n`, { mode: 0o600 });

  const manifestText = readFileSync(join(pkg.packageDir, YAML_PACKAGE_FILENAME), 'utf8');
  const record: InstalledYamlPackageRecord = {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    installedAt: (opts.now?.() ?? new Date()).toISOString(),
    installDir: targetDir,
    requires: pkg.requires,
    provides: pkg.provides,
    policyKeys: pkg.policyKeys,
    scheduleIds: pkg.scheduleIds,
    manifestSha256: sha256Buffer(manifestText),
  };

  ledger.packages[pkg.name] = record;
  writeLedgerAtomic(installedLedgerPath(opts.universeRoot), ledger);
  return { ok: true, installed: record, marketPluginJson };
}

export interface UninstallYamlPackageResult {
  readonly ok: true;
  readonly name: string;
  readonly version: string;
  readonly removedSchedules: readonly string[];
  readonly removedDir: string;
}

/**
 * Uninstalls a YAML definition package from `<universeRoot>/defs/`:
 * refuses removal if another installed package depends on it, retires its schedules,
 * removes its installed files, and updates the ledger atomically.
 */
export function uninstallYamlPackage(name: string, opts: { readonly universeRoot: string }): UninstallYamlPackageResult {
  const ledger = readInstalledLedger(opts.universeRoot);
  const existing = ledger.packages[name];
  if (!existing) {
    throw new Error(`package '${name}' is not installed`);
  }
  for (const other of Object.values(ledger.packages)) {
    if (other.name === name) continue;
    const depends = other.requires.packages.some((dep) => {
      const at = dep.lastIndexOf('@');
      const depName = at > 0 ? dep.slice(0, at) : dep;
      return depName === name;
    });
    if (depends) {
      throw new Error(`cannot uninstall '${name}': installed package '${other.name}' depends on it`);
    }
  }

  rmSync(existing.installDir, { recursive: true, force: true });
  delete ledger.packages[name];
  writeLedgerAtomic(installedLedgerPath(opts.universeRoot), ledger);

  return {
    ok: true,
    name: existing.name,
    version: existing.version,
    removedSchedules: existing.scheduleIds,
    removedDir: existing.installDir,
  };
}

export function listInstalledYamlPackages(universeRoot: string): readonly InstalledYamlPackageRecord[] {
  return Object.values(readInstalledLedger(universeRoot).packages).sort((a, b) => a.name.localeCompare(b.name));
}
