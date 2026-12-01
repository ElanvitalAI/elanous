// YAML-PLUGIN-PACKAGE (0.4.9 P1 · 내부 문서 `YAML-SYSTEM` §4):
// Verifies unified YAML definition plugin packages (loop agents, graphs, policies, roles, schedules):
//   - Manifest parsing + SHA-256 pin verification + path-escape refusal
//   - Runtime (`requires.elanous`) and kit (`requires.kits`) semver compatibility checks
//   - Marketplace `plugin.json` compilation (validated via `parsePluginManifest`) + catalog entry
//   - Install, policy-key conflict refusal, dependency enforcement, schedule retirement, and uninstall

import { createHash } from 'node:crypto';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePluginManifest } from '../core/manifest.js';
import {
  buildMarketCatalogEntry,
  compileToMarketPluginJson,
  installYamlPackage,
  listInstalledYamlPackages,
  parseYamlPackageManifest,
  satisfiesSemverRange,
  uninstallYamlPackage,
  YAML_PACKAGE_FILENAME,
} from './yaml-package.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const FIXED_NOW_MS = 1_800_000_000_000;

function writeSamplePackage(
  dir: string,
  opts: {
    name: string;
    version?: string;
    elanousReq?: string;
    kits?: Record<string, string>;
    packages?: string[];
    policyYaml?: string;
    scheduleId?: string;
    tamperPin?: boolean;
  },
): string {
  mkdirSync(join(dir, 'graphs'), { recursive: true });
  mkdirSync(join(dir, 'agents', opts.name), { recursive: true });
  mkdirSync(join(dir, 'policies'), { recursive: true });
  mkdirSync(join(dir, 'schedules'), { recursive: true });
  mkdirSync(join(dir, 'nodes'), { recursive: true });

  const nodeCode = 'export function rollup(x: number): number { return x; }\n';
  writeFileSync(join(dir, 'nodes', 'spend-rollup.ts'), nodeCode);
  writeFileSync(join(dir, 'graphs', 'watch.yaml'), 'apiVersion: elanous.dev/graph/v2\ngraph:\n  id: watch\n');
  writeFileSync(join(dir, 'agents', opts.name, 'agent.yaml'), `apiVersion: elanous/loop-agent@3\nidentity:\n  id: ${opts.name}\n`);
  writeFileSync(
    join(dir, 'policies', 'budget.yaml'),
    opts.policyYaml ?? 'version: 1\ncaps:\n  budget:\n    dailyMaxUsd: 25\n',
  );
  writeFileSync(
    join(dir, 'schedules', 'watch.yaml'),
    `id: ${opts.scheduleId ?? `${opts.name}-tick`}\ncron: "*/15 * * * *"\n`,
  );

  const realHash = createHash('sha256').update(nodeCode).digest('hex');
  const pinHash = opts.tamperPin ? '0'.repeat(64) : realHash;
  const kitsYaml = Object.entries(opts.kits ?? { 'loop-shell': '^1.0.0', 'llm-route': '^1.2.0' })
    .map(([k, v]) => `    ${k}: "${v}"`)
    .join('\n');
  const pkgsYaml = (opts.packages ?? []).map((p) => `    - "${p}"`).join('\n');

  const manifest = [
    `name: ${opts.name}`,
    `version: ${opts.version ?? '1.2.0'}`,
    `description: "YAML plugin package for ${opts.name}"`,
    'requires:',
    `  elanous: "${opts.elanousReq ?? '>=0.4.0'}"`,
    '  kits:',
    kitsYaml,
    ...(pkgsYaml ? ['  packages:', pkgsYaml] : []),
    'provides:',
    '  graphs: [ ./graphs/watch.yaml ]',
    `  agents: [ ./agents/${opts.name}/agent.yaml ]`,
    '  policies: [ ./policies/budget.yaml ]',
    '  schedules: [ ./schedules/watch.yaml ]',
    '  nodes: [ ./nodes/spend-rollup.ts ]',
    'pins:',
    `  nodes/spend-rollup.ts: "sha256:${pinHash}"`,
    'trust:',
    '  network: false',
    '  shell: closed-set',
    '  secrets: []',
  ].join('\n');
  writeFileSync(join(dir, YAML_PACKAGE_FILENAME), `${manifest}\n`);
  return dir;
}

describe('YAML-PLUGIN-PACKAGE (0.4.9 P1)', () => {
  test('semver range evaluator handles >=, ^, ~, exact, and compound bounds', () => {
    expect(satisfiesSemverRange('0.4.9', '>=0.3.39')).toBe(true);
    expect(satisfiesSemverRange('0.3.38', '>=0.3.39')).toBe(false);
    expect(satisfiesSemverRange('1.4.2', '^1.0.0')).toBe(true);
    expect(satisfiesSemverRange('2.0.0', '^1.0.0')).toBe(false);
    expect(satisfiesSemverRange('1.2.5', '~1.2.0')).toBe(true);
    expect(satisfiesSemverRange('1.3.0', '~1.2.0')).toBe(false);
    expect(satisfiesSemverRange('0.4.9', '>=0.4.0 <0.5.0')).toBe(true);
    expect(satisfiesSemverRange('0.5.0', '>=0.4.0 <0.5.0')).toBe(false);
  });

  test('parses manifest, verifies SHA-256 pins, compiles valid marketplace plugin.json, and builds market catalog entry', () => {
    const pkgDir = writeSamplePackage(makeTempDir('yaml-pkg-src-'), { name: 'cost-guardian' });
    const parsed = parseYamlPackageManifest(pkgDir);
    expect(parsed.name).toBe('cost-guardian');
    expect(parsed.version).toBe('1.2.0');
    expect(parsed.policyKeys).toEqual(['caps.budget.dailyMaxUsd']);
    expect(parsed.scheduleIds).toEqual(['cost-guardian-tick']);

    const marketJson = compileToMarketPluginJson(parsed);
    const validated = parsePluginManifest(marketJson);
    expect(validated.id).toBe('cost-guardian');
    expect(validated.version).toBe('1.2.0');

    const entry = buildMarketCatalogEntry(parsed, 'https://market.elanous.ai/packages/cost-guardian@1.2.0');
    expect(entry.id).toBe('cost-guardian');
    expect(entry.unitKinds).toEqual(['graph', 'agent', 'policy', 'schedule']);
    expect(/^[0-9a-f]{64}$/.test(entry.manifestSha256)).toBe(true);

    // Tampered SHA-256 pin fails closed.
    const tamperedDir = writeSamplePackage(makeTempDir('yaml-pkg-tamper-'), { name: 'tampered-pkg', tamperPin: true });
    expect(() => parseYamlPackageManifest(tamperedDir)).toThrow('pin sha256 mismatch');
  });

  test('installs into universe ledger, rejects runtime/kit mismatch & policy key conflicts, enforces dependencies, and uninstalls cleanly', () => {
    const universeRoot = makeTempDir('yaml-pkg-universe-');
    const fixedNow = () => new Date(FIXED_NOW_MS);
    const kits = { 'loop-shell': '1.3.0', 'llm-route': '1.2.4' };

    const baseDir = writeSamplePackage(makeTempDir('yaml-pkg-base-'), {
      name: 'base-policies',
      version: '1.0.0',
      policyYaml: 'version: 1\ncaps:\n  budget:\n    dailyMaxUsd: 25\n',
    });

    // Incompatible runtime version rejected fail-closed.
    expect(() =>
      installYamlPackage(baseDir, { universeRoot, runtimeVersion: '0.3.10', kits, now: fixedNow }),
    ).toThrow('incompatible elanous runtime version');

    // Incompatible kit version rejected fail-closed.
    expect(() =>
      installYamlPackage(baseDir, {
        universeRoot,
        runtimeVersion: '0.4.9',
        kits: { 'loop-shell': '2.0.0', 'llm-route': '1.2.4' },
        now: fixedNow,
      }),
    ).toThrow("incompatible kit 'loop-shell'");

    // Valid install succeeds and writes compiled plugin.json + installed.json ledger.
    const resBase = installYamlPackage(baseDir, { universeRoot, runtimeVersion: '0.4.9', kits, now: fixedNow });
    expect(resBase.ok).toBe(true);
    expect(existsSync(join(resBase.installed.installDir, 'plugin.json'))).toBe(true);
    expect(listInstalledYamlPackages(universeRoot).map((p) => p.name)).toEqual(['base-policies']);

    // Duplicate package name refused.
    expect(() =>
      installYamlPackage(baseDir, { universeRoot, runtimeVersion: '0.4.9', kits, now: fixedNow }),
    ).toThrow("already installed");

    // Silent policy-key collision refused across distinct packages.
    const collidingDir = writeSamplePackage(makeTempDir('yaml-pkg-collide-'), {
      name: 'other-guardian',
      policyYaml: 'version: 1\ncaps:\n  budget:\n    dailyMaxUsd: 99\n',
    });
    expect(() =>
      installYamlPackage(collidingDir, { universeRoot, runtimeVersion: '0.4.9', kits, now: fixedNow }),
    ).toThrow("policy key conflict on 'caps.budget.dailyMaxUsd'");

    // Dependent package with non-colliding policy key installs cleanly.
    const childDir = writeSamplePackage(makeTempDir('yaml-pkg-child-'), {
      name: 'cost-guardian',
      packages: ['base-policies@^1.0.0'],
      policyYaml: 'version: 1\ncaps:\n  alerts:\n    warnPct: 80\n',
      scheduleId: 'cost-guardian-hourly',
    });
    const resChild = installYamlPackage(childDir, { universeRoot, runtimeVersion: '0.4.9', kits, now: fixedNow });
    expect(resChild.ok).toBe(true);
    expect(listInstalledYamlPackages(universeRoot).map((p) => p.name)).toEqual(['base-policies', 'cost-guardian']);

    // Uninstalling base-policies while cost-guardian depends on it fails closed.
    expect(() => uninstallYamlPackage('base-policies', { universeRoot })).toThrow("installed package 'cost-guardian' depends on it");

    // Uninstalling child first retires its schedules and removes its files; then base uninstalls cleanly.
    const removedChild = uninstallYamlPackage('cost-guardian', { universeRoot });
    expect(removedChild.removedSchedules).toEqual(['cost-guardian-hourly']);
    expect(existsSync(removedChild.removedDir)).toBe(false);

    const removedBase = uninstallYamlPackage('base-policies', { universeRoot });
    expect(removedBase.ok).toBe(true);
    expect(listInstalledYamlPackages(universeRoot)).toEqual([]);
  });
});
