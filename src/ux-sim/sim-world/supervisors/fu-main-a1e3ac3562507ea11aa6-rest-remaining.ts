import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-A1E3AC3562507EA11AA6-REST-REMAINING';
const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-FLEET-SHIP-HQ-FAULT-PROOF.sim.test.ts';
const names = [
  'C17 · asked again after the PR was merged or closed: the PR that carried the commit is the answer, and no second one is opened',
  'C18 · somebody put more commits on the PR, and it still waits, was merged or was closed: that PR holds the work, and no second one is opened',
];

export function namedPasses(xmlText: string): boolean {
  try {
    if (XMLValidator.validate(xmlText) !== true) return false;
    const xml = new XMLParser({ ignoreAttributes: false, isArray: tag => tag === 'testsuite' || tag === 'testcase' }).parse(xmlText);
    const cases = xml.testsuites.testsuite.flatMap((suite: any) => suite.testcase ?? []);
    return names.every(name => {
      const matching = cases.filter((item: any) => item['@_name'] === name);
      const row = matching[0];
      return matching.length === 1 && row.skipped === undefined && row.failure === undefined && row.error === undefined && Number(row['@_assertions']) > 0;
    });
  } catch { return false; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Existing and advanced PRs hold their work without a duplicate',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'fu-a1e3-proof-'));
    try {
      const report = join(dir, 'report.xml');
      const run = spawnSync(process.execPath, ['test', testFile, '--reporter=junit', `--reporter-outfile=${report}`], {
        cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' },
      });
      const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      let passed = false;
      try { passed = namedPasses(readFileSync(report, 'utf8')); } catch { /* Missing reports are failures. */ }
      if (run.error || run.signal || run.status !== 0 || !passed || !/^\s*0 fail\s*$/m.test(output)) {
        return simWorldFailure(output.slice(-4000), `Fleet ship regression did not pass: ${run.error?.message ?? run.signal ?? run.status}`);
      }
      ctx.recorder.event('fleet-ship-regression', { existingPr: 'passed', advancedPr: 'passed' });
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
