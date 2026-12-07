import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildUserConfig, saveUserConfig } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';

export const scopeSceneId = 'CFG-DEFAULT-FINANCE-R2-1';

const repoRoot = resolve(import.meta.dir, '../../../..');
const keys = [
  ['dig.autoGoal.enabled', false, true],
  ['dig.autoGoal.maxPerDay', 2, 4],
  ['dig.autoGoal.maxTurns', 6, 8],
  ['dig.autoGoal.independentChecker', false, true],
  ['kg.extract.enabled', false, true],
  ['kg.anomalyDig.enabled', false, true],
  ['replay.autoGoal.enabled', false, true],
  ['replay.autoGoal.maxTurns', 3, 5],
  ['replay.autoGoal.tokenCap', 80000, 90000],
  ['replay.autoGoal.windowStartHour', 6, 8],
  ['replay.autoGoal.windowEndHour', 7, 9],
  ['relaxedGates', false, true],
] as const;

function readLeaf(finance: unknown, key: string): unknown {
  return key.split('.').reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], finance);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scopeSceneId,
  title: 'Audit finance defaults and establish implementation scope',
  async run(ctx) {
    const report = readFileSync(join(repoRoot, 'scripts/finance-defaults-scope.md'), 'utf8');
    const rows = [...report.matchAll(/^\| `([^`]+)` \| `(false|\d+)` \((boolean|number)\) \| (.+) \|$/gm)];
    if (rows.length !== keys.length) {
      return { ok: false, diff: `Expected ${keys.length} audited keys, found ${rows.length}` };
    }

    const configPath = join(ctx.universeRoot, 'finance-config.json');
    const defaults = buildUserConfig(configPath).finance;
    writeFileSync(configPath, '{}');
    const config = buildUserConfig(configPath);
    const parsedDefaults = config.finance;
    const preferred = buildUserConfig(configPath);
    preferred.finance = {
      ...preferred.finance,
      dig: { autoGoal: { enabled: true, maxPerDay: 4, maxTurns: 8, independentChecker: true } },
      kg: { extract: { enabled: true }, anomalyDig: { enabled: true } },
      replay: { autoGoal: { enabled: true, maxTurns: 5, tokenCap: 90000, windowStartHour: 8, windowEndHour: 9 } },
      relaxedGates: true,
    };
    // Exercise config persistence inside the simulation universe. No finance consumers are started.
    saveUserConfig(preferred, configPath);
    const persisted = buildUserConfig(configPath).finance;

    const readerPaths = new Set<string>();
    for (const [key, expectedDefault, expectedPreference] of keys) {
      const row = rows.find(item => item[1] === key);
      const readers = [...(row?.[4] ?? '').matchAll(/`(src\/[^\x60:]+):\d/g)].map(match => match[1]!);
      const defaultValue = readLeaf(defaults, key);
      const parsedDefault = readLeaf(parsedDefaults, key);
      const preference = readLeaf(persisted, key);
      ctx.recorder.event('finance-scope.key', { key, defaultValue, parsedDefault, preference, readers });
      if (defaultValue !== expectedDefault || parsedDefault !== expectedDefault ||
          row?.[2] !== String(expectedDefault) || row?.[3] !== typeof expectedDefault ||
          preference !== expectedPreference || readers.length === 0 ||
          readers.some(path => !existsSync(join(repoRoot, path)))) {
        return { ok: false, diff: `Finance audit or preference round-trip disagrees for finance.${key}` };
      }
      for (const reader of readers) readerPaths.add(reader);
    }

    const implementationPaths = [...report.matchAll(/^\d+\. `(src\/[^\x60]+)` — /gm)].map(match => match[1]!);
    const paths = new Set(implementationPaths);
    const focusedTests = ['test/dig-goal-armer.test.ts', 'src/dispatch/replay-goal-armer.test.ts'];
    const minimumFiles = paths.size + focusedTests.length;
    if (paths.size !== 10 || implementationPaths.length !== paths.size ||
        [...readerPaths, 'src/user-config.ts', 'src/user-config/types.ts', 'src/user-config/write.ts'].some(path => !paths.has(path)) ||
        [...paths, ...focusedTests].some(path => !existsSync(join(repoRoot, path))) ||
        !report.includes('All twelve leaves have a **real generic user preference writer**') ||
        !report.includes('candidate *file list* was not supplied') ||
        !report.includes(`at least ${minimumFiles} files`) ||
        !report.includes('approximately ten **does not fit**')) {
      return { ok: false, diff: 'Finance audit lacks writer, candidate-list, or implementation budget evidence' };
    }
    ctx.recorder.event('finance-scope.decision', {
      candidateList: 'unavailable',
      implementationPaths,
      focusedTests,
      minimumFiles,
      fitsApproximateTenFileLimit: false,
    });
    return { ok: true };
  },
}];
