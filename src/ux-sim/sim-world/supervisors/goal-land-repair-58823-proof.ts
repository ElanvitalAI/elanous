import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { reportMission, reportTests, testReportName } from '../../../land-graph/train/known-tests.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-LAND-REPAIR-58823-PROOF';
const note = '없음 — origin/main에서 별도 실패를 재현하지 않았고, 거부는 대상 PR 파일 집합에서 재현했습니다.';
const realTest = 'src/recorded.test.ts > the recorded check';
const brokenSource = 'src/broken.ts does not parse on main: "run" has already been declared';
const at = new Date('2026-12-25T23:52:14.807Z');

function state(root: string) {
  const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
  const ledger = readLedger({ dir });
  return {
    failures: failures(root),
    goals: Object.keys(ledger.goals),
  };
}

async function drain(root: string) {
  await knownTestTick(root, at);
  return state(root);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A no-test recovery note does not become a main failure, and removing the guard does',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'land-repair-58823-'));
    try {
      // C1 and U1 enter through the real mission/report doors and drain through the real LAND tick.
      reportMission(root, 'fc-202612251804-113305', at, `MAIN_FAIL: ${note}\nCHILD_RESULT ${id} pr=none`);
      reportTests(root, 'pregate:recorded', at, [note, realTest, brokenSource]);
      const kept = await drain(root);
      if (kept.failures.length !== 2 || kept.goals.length !== 2 ||
          JSON.stringify(kept.failures.map(row => row.line).sort()) !== JSON.stringify([brokenSource, realTest].sort())) {
        return simWorldFailure(JSON.stringify(kept), 'C1/U1: the note was opened or a real failing subject was dropped');
      }
      if (!testReportName(realTest) || !testReportName(brokenSource) || testReportName(note)) {
        return simWorldFailure('test-report name classification disagrees with the intake result', 'C1/U1: report classification is wrong');
      }

      // E1 removes only the product guard, then uses the same real report and LAND doors.
      const sourcePath = resolve(import.meta.dir, '../../../land-graph/train/known-tests.ts');
      const source = readFileSync(sourcePath, 'utf8');
      const guard = '.filter(testReportName)';
      if (!source.includes(guard)) return simWorldFailure('the expected guard is absent', 'E1: cannot take the repair out');
      const copy = join(root, 'known-tests-without-guard.ts');
      // The copy stands elsewhere: every import of it is written out from the place of the real file.
      writeFileSync(copy, source.replace(guard, '').replace(/(from |import\()'(\.{1,2}\/[^']+)'/g,
        (_whole, before: string, path: string) => `${before}'${Bun.resolveSync(path, dirname(sourcePath))}'`));
      const opened = await import(copy) as typeof import('../../../land-graph/train/known-tests.js');
      const redRoot = mkdtempSync(join(root, 'red-'));
      // A red asks for a repair once a second server has seen it.
      for (const host of ['server-one', 'server-two']) opened.reportMission(redRoot, 'fc-202612251804-113305', at, `MAIN_FAIL: ${note}\nCHILD_RESULT ${id} pr=none`, host);
      const red = await drain(redRoot);
      if (red.failures.length !== 1 || red.goals.length !== 1) {
        return simWorldFailure(JSON.stringify(red), 'E1: removing the guard did not reproduce the recorded failure');
      }
      ctx.recorder.event('land-repair-58823.proof', {
        noteIgnored: true,
        realSubjectsKept: 2,
        removedGuardFailures: red.failures.length,
      });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
