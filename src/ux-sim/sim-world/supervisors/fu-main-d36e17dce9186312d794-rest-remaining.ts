import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { loadMockScenarioCatalogFromRoot } from '../../mock-scenario-catalog.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-D36E17DCE9186312D794-REST-REMAINING';
const testFile = 'src/ux-sim/device-ledger-coverage.test.ts';
const testName = 'every device-shaped file under src/ux-sim is in the device ledger';

const PRIOR_DELIVERED_EXCLUSIONS = [
  'src/ux-sim/sim-world/supervisors/GOAL-SPOT-GATE-ENV-PARITY-PROOF.ts',
  'src/ux-sim/sim-world/supervisors/GREEN-WAKE-THROUGH-THE-REAL-TUI.ts',
  'src/ux-sim/sim-world/supervisors/IDLE-SEAT-WAKES-AFTER-RESTART-AND-MAIL.ts',
] as const;

const NEW_EXCLUSION = 'src/ux-sim/sim-world/desktop/launch-story-chat-handoff.ts';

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
  title: 'Device ledger coverage remains green while preserving prior FU-MAIN-D36E17DCE9186312D794 exclusions',
  async run(ctx) {
    const repoRoot = resolve(import.meta.dir, '../../../..');
    const catalog = loadMockScenarioCatalogFromRoot(repoRoot);
    const excluded = new Set(catalog.candidateAudit.sourceExclusions.map(entry => entry.path));
    for (const prior of PRIOR_DELIVERED_EXCLUSIONS) {
      if (!excluded.has(prior)) {
        return simWorldFailure(`Missing prior exclusion: ${prior}`, `Prior FU-MAIN-D36E17DCE9186312D794 exclusion missing: ${prior}`);
      }
    }
    if (!excluded.has(NEW_EXCLUSION)) {
      return simWorldFailure(`Missing new exclusion: ${NEW_EXCLUSION}`, `New exclusion missing: ${NEW_EXCLUSION}`);
    }

    const dir = mkdtempSync(join(tmpdir(), 'fu-d36e17d-proof-'));
    try {
      const report = join(dir, 'report.xml');
      const run = spawnSync(process.execPath, ['test', testFile, '-t', testName, '--reporter=junit', `--reporter-outfile=${report}`], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' },
      });
      const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      let passed = false;
      try { passed = namedPass(readFileSync(report, 'utf8')); } catch { /* Missing reports are failures. */ }
      if (run.error || run.signal || run.status !== 0 || !passed || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
        return simWorldFailure(output.slice(-4000), `Device ledger coverage did not pass: ${run.error?.message ?? run.signal ?? run.status}`);
      }
      ctx.recorder.event('device-ledger-coverage-proof', {
        test: testName,
        pass: 1,
        fail: 0,
        priorExclusions: PRIOR_DELIVERED_EXCLUSIONS.length,
        sourceRows: catalog.candidateAudit.sourceRows,
      });
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
