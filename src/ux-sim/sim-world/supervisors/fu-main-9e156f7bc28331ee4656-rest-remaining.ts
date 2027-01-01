import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-9E156F7BC28331EE4656-REST-REMAINING';
const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-C947683FDB33344D4E27-PROOF.sim.test.ts';
const testName = 'the readiness recovery proof runs through SimKit';

export function namedPass(xmlText: string): boolean {
  try {
    const xml = new XMLParser({ ignoreAttributes: false, isArray: tag => tag === 'testsuite' || tag === 'testcase' }).parse(xmlText);
    const cases = xml.testsuites.testsuite.flatMap((suite: any) => suite.testcase ?? []);
    const matching = cases.filter((item: any) => item['@_name'] === testName);
    return matching.length === 1 && matching[0].skipped === undefined && matching[0].failure === undefined
      && matching[0].error === undefined && Number(matching[0]['@_assertions']) > 0;
  } catch { return false; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Readiness recovery remains green through SimKit',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'fu-9e156-proof-'));
    try {
      const report = join(dir, 'report.xml');
      const run = spawnSync(process.execPath, ['test', testFile, '-t', testName, '--reporter=junit', `--reporter-outfile=${report}`], {
        cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' },
      });
      const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      let passed = false;
      try { passed = namedPass(readFileSync(report, 'utf8')); } catch { /* Missing reports are failures. */ }
      if (run.error || run.signal || run.status !== 0 || !passed || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
        return simWorldFailure(output.slice(-4000), `Readiness proof did not pass: ${run.error?.message ?? run.signal ?? run.status}`);
      }
      ctx.recorder.event('readiness-recovery-proof', { test: testName, pass: 1, fail: 0 });
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
