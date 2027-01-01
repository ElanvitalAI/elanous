import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-AEB8AF780E00021D6D84-REST-REMAINING';
const names = [
  'a local els do with no allow list is denied for the OS principal and never sent',
  'a seatless local els do with no allow list is delivered and audited for the OS principal',
  '--from is only shown: seatless default permits independently of a rule for the --from name',
];

export function namedCasesPassed(xml: string): boolean {
  try {
    const report = new XMLParser({ ignoreAttributes: false, isArray: tag => tag === 'testsuite' || tag === 'testcase' }).parse(xml);
    const cases = report.testsuites.testsuite.flatMap((suite: any) => suite.testcase ?? []);
    return names.every(name => {
      const found = cases.filter((item: any) => item['@_name'] === name);
      return found.length === 1 && Number(found[0]['@_assertions']) > 0 && found[0].failure === undefined
        && found[0].error === undefined && found[0].skipped === undefined;
    });
  } catch { return false; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Local control denial and seatless recovery survive ambient seat state',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'els-recovery-proof-'));
    try {
      const report = join(dir, 'report.xml');
      const result = spawnSync(process.execPath, ['test', 'src/els/control-cli.test.ts', '--reporter=junit', `--reporter-outfile=${report}`], {
        cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
        env: { ...process.env, ELANOUS_SEAT: 'foreign-seat', SEAT: 'foreign-fallback', ELANOUS_WORKSPACES: 'foreign-workspace', FORCE_COLOR: '0' },
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      let valid = false;
      try { valid = namedCasesPassed(readFileSync(report, 'utf8')); } catch { /* A missing report is not a pass. */ }
      const passes = /^\s*(\d+) pass\s*$/m.exec(output);
      if (result.error || result.signal || result.status !== 0 || !valid || !passes || Number(passes[1]) < 3 || !/^\s*0 fail\s*$/m.test(output)) {
        return simWorldFailure(output.slice(-4000), `ELS control recovery failed: ${result.error?.message ?? result.signal ?? result.status}`);
      }
      ctx.recorder.event('els-control-recovery', { pass: Number(passes[1]), fail: 0, namedCases: names.length });
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
