// Exercise the actual public-export test entrance against a small tracked checkout.
// Changes: tests only — main's 52effade8a (#51816) already repairs the reported
// public-export failures by excluding checking scenes and tests whose tracked
// dependencies are excluded, including transitive dependencies. This scene proves
// both reported exclusions through the public-export test entrance.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from '../../../../scripts/public-export-test-run.js';
import { loadExportConfig, selectExportFiles } from '../../../../scripts/public-export.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const dir = 'src/ux-sim/sim-world/supervisors/';
const browser = `${dir}GOAL-BROWSER-START-TOKEN-KPI-PROOF.ts`;
const browserTest = `${dir}GOAL-BROWSER-START-TOKEN-KPI-PROOF.sim.test.ts`;
const repair = `${dir}GOAL-LAND-REPAIR-53582-PROOF.ts`;
const repairTest = `${dir}GOAL-LAND-REPAIR-53582-PROOF.sim.test.ts`;
const clean = 'src/clean.test.ts';
const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-53582-PROOF',
  title: 'Public export keeps tests and scene dependencies together',
  async run(ctx) {
    const config = loadExportConfig(root);
    const tracked = [browser, browserTest, repair, repairTest, clean];
    const sources = spawnSync('git', ['ls-files', '--error-unmatch', '--', ...tracked.slice(0, 4)], { maxBuffer: 256 * 1024 * 1024, cwd: root, encoding: 'utf8' });
    if (sources.status !== 0) return simWorldFailure(sources.error?.message ?? sources.stderr, 'Reported scene and test paths must be tracked');
    // The checkout's actual manifest and selector must exclude both reported paths.
    const actual = selectExportFiles(tracked.slice(0, 4), config, root);
    if (actual.includes(browserTest) || actual.includes(repairTest) || actual.includes(repair)) {
      return simWorldFailure(JSON.stringify(actual), 'Both reported tests and the dependent scene must stay out of the public export');
    }
    const fixture = join(ctx.universeRoot, 'export-fixture');
    const put = (path: string, text: string) => { mkdirSync(join(fixture, path, '..'), { recursive: true }); writeFileSync(join(fixture, path), text); };
    // Preserve the real manifest's decisions for the four relevant paths.
    const excluded = config.exclude;
    put('release/public-export.yaml', `include: ["src/**"]\nexclude: ${JSON.stringify(excluded)}\nreplace: {}\n`);
    put(browser, 'export const value = 1;\n');
    put(browserTest, "import { value } from './GOAL-BROWSER-START-TOKEN-KPI-PROOF.js'; import { test, expect } from 'bun:test'; test('browser', () => expect(value).toBe(1));\n");
    put(repair, "export { value } from './GOAL-BROWSER-START-TOKEN-KPI-PROOF.js';\n");
    put(repairTest, "import { value } from './GOAL-LAND-REPAIR-53582-PROOF.js'; import { test, expect } from 'bun:test'; test('repair', () => expect(value).toBe(1));\n");
    put(clean, "import { test, expect } from 'bun:test'; test('unrelated retained test', () => expect(2 + 2).toBe(4));\n");
    for (const args of [['init', '-q'], ['add', '-A']]) {
      const git = spawnSync('git', args, { cwd: fixture, encoding: 'utf8' });
      if (git.status !== 0) return simWorldFailure(git.stderr, 'fixture git setup succeeds');
    }
    const messages: string[] = [];
    const oldLog = console.log; const oldError = console.error;
    let code: number;
    try {
      console.log = (...parts: unknown[]) => messages.push(parts.join(' '));
      console.error = (...parts: unknown[]) => messages.push(parts.join(' '));
      code = run(['--json', browserTest, repairTest, clean], fixture);
    } finally { console.log = oldLog; console.error = oldError; }
    const line = messages.find(s => s.startsWith('{"exportOnly"'));
    const result = line ? JSON.parse(line) : null;
    ctx.recorder.event('public-export-test', { code, result });
    if (code !== 0 || !result || JSON.stringify(result.exportOnly) !== '[]' || JSON.stringify(result.preexisting) !== '[]'
      || JSON.stringify(result.notExported) !== JSON.stringify([browserTest, repairTest])
      || result.exportRan !== 1 || result.privateRan !== 1) {
      return simWorldFailure(JSON.stringify({ code, messages }), 'Both reported tests excluded and the unrelated retained test runs once through the public-export entrance');
    }
    return { ok: true };
  },
}];
