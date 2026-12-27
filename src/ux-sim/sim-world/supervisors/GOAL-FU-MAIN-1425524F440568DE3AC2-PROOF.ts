// FU-MAIN-1425524F440568DE3AC2 — the recorded line is a worker's note, not a test. The real intake must not open a repair for it,
// and must still open one for a test file and for a file main cannot parse. Taking the name check out brings the recorded failure back.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { reportMission, reportTests, testReportName } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOTE = 'main에서 별도 테스트 실패는 재현되지 않음; 제한된 TypeScript 명령은 호스트 OOM으로 종료되어 반복하지 않음.';
const TEST = 'src/sample.test.ts > returns the sum';
const BROKEN = 'src/broken.ts does not parse on main: "run" has already been declared (brought by #3)';
const RECORDED = '52014BFCCCF57EED28ED-0';

async function intake(root: string, names: readonly string[], mission: string): Promise<{ failures: string[]; goals: string[] }> {
  const at = new Date('2026-12-25T19:36:18.626Z');
  reportMission(root, 'fc-202612251937-113560', at, mission);
  reportTests(root, 'pregate:probe', at, names.filter(Boolean));
  await knownTestTick(root, at);
  const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
  return { failures: failures(root).map(row => row.id), goals: Object.keys(readLedger({ dir }).goals) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-1425524F440568DE3AC2-PROOF',
  title: 'A note that a type check ran out of memory is not opened as a failing test',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'note-'));
    try {
      // C1: the recorded note, from a mission line and from a gate list, opens no failure and no goal.
      const noted = await intake(root, [NOTE], `looked\nMAIN_FAIL: ${NOTE}\nCHILD_RESULT X pr=none`);
      if (noted.failures.length !== 0 || noted.goals.length !== 0) {
        return simWorldFailure(JSON.stringify(noted), 'C1: the recorded note opened a repair');
      }
      // U1: a real test and a file main cannot parse still open their own repairs.
      const kept = await intake(join(root, 'kept'), [TEST, BROKEN], `MAIN_FAIL: ${TEST}\n- also fails on main: ${BROKEN}`);
      if (kept.failures.length !== 2 || kept.goals.length !== 2 || kept.failures.includes(RECORDED)) {
        return simWorldFailure(JSON.stringify(kept), 'U1: a real test or an unparsed file was dropped');
      }
      // E1: without the name check the same note is the recorded failure again.
      const sourcePath = join(import.meta.dir, '../../../land-graph/train/known-tests.ts');
      const source = readFileSync(sourcePath, 'utf8');
      const guard = '.filter(testReportName)';
      if (!source.includes(guard) || !testReportName(TEST) || !testReportName(BROKEN) || testReportName(NOTE)) {
        return simWorldFailure('the name check is not where this scene reads it', 'E1: cannot take the repair out');
      }
      const copy = join(root, 'known-tests-without-check.ts');
      writeFileSync(copy, source.replace(guard, '').replace("from '../../kit/homeostasis/ledger.js'", "from '" + join(import.meta.dir, '../../../kit/homeostasis/ledger.js') + "'"));
      const opened = await import(copy) as typeof import('../../../land-graph/train/known-tests.js');
      const bare = mkdtempSync(join(root, 'bare-'));
      opened.reportTests(bare, 'pregate:probe', new Date('2026-12-25T19:36:18.626Z'), [NOTE]);
      await knownTestTick(bare, new Date('2026-12-25T19:36:18.626Z'));
      const back = failures(bare).map(row => row.id);
      if (!back.includes(RECORDED)) return simWorldFailure(JSON.stringify(back), 'E1: taking the check out did not bring the recorded failure back');
      ctx.recorder.event('note-not-a-test', { noted: noted.failures.length, kept: kept.failures.length, takenOut: back });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
