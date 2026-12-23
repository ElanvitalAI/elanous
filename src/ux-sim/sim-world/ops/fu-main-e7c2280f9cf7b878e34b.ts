// FU-MAIN-E7C2280F9CF7B878E34B — RECOVERY failure 4AF7B08528A3297D2DB0-110: reproduce on main, keep the goal id pinned on re-placement
// Drives the real RECOVERY intake (reportMission → land test-reports, recordFailure → failure inbox) inside
// ctx.universeRoot. Expected values are literals computed outside the product (sha256 of ['test', id, id]).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TEST_ID = 'test/sim-fixture.test.ts > RECOVERY fixture > stays red on main';
const TICKET_HASH = 'C0BD71D9E5DC66A9F1A6';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-E7C2280F9CF7B878E34B',
    title: "RECOVERY failure 4AF7B08528A3297D2DB0-110: reproduce on main, keep the goal id pinned on re-placement",
    async run(ctx) {
      const { reportMission, inbox } = await import('../../../land-graph/train/known-tests.js');
      const { recordFailure, failures } = await import('../../../kit/failure-inbox/index.js');
      const root = ctx.universeRoot;
      const at = new Date('2026-12-22T00:00:00.000Z');
      const reports = () => existsSync(inbox(root)) ? readdirSync(inbox(root)).filter(f => f.endsWith('.json')) : [];

      // C1 (already green): a result with no MAIN_FAIL line raises nothing — closed with evidence, no new repair.
      reportMission(root, 'green-run', at, 'bun test x.test.ts\n 3 pass\n 0 fail');
      ctx.recorder.event('green-run', { reports: reports().length });
      if (reports().length !== 0) return simWorldFailure('green run raised a report', 'green run must not raise');

      // C1 (reproduced on main): the MAIN_FAIL line becomes exactly one land test report naming the test.
      reportMission(root, 'red-run', at, `MAIN_FAIL: ${TEST_ID}\nCHILD_RESULT X pr=none`);
      const files = reports();
      const tests = files.length === 1 ? JSON.parse(readFileSync(join(inbox(root), files[0]!), 'utf8')).tests : [];
      ctx.recorder.event('red-run', { reports: files.length, tests });
      if (files.length !== 1 || tests.length !== 1 || tests[0] !== TEST_ID)
        return simWorldFailure('MAIN_FAIL not reported', `reports=${files.length} tests=${JSON.stringify(tests)}`);

      // E1 (placed again after the first capsule failed): the RECOVERY ticket id stays pinned, count rises.
      const first = recordFailure(TEST_ID, { kind: 'test', ref: TEST_ID, by: 'RECOVERY' }, root, +at);
      const again = recordFailure(TEST_ID, { kind: 'test', ref: TEST_ID, by: 'RECOVERY' }, root, +at + 1);
      const rows = failures(root);
      ctx.recorder.event('re-placed', { first, again, rows: rows.length, count: rows[0]?.count });
      if (first !== TICKET_HASH + '-0' || again !== first || rows.length !== 1 || rows[0]!.count !== 2)
        return simWorldFailure('ticket not pinned', `first=${first} again=${again} rows=${rows.length}`);
      // The synthetic checks above say nothing about the original incident. HQ must
      // supply its inbox row/test name, a main run, and the re-placement receipt.
      ctx.recorder.event('original-ticket-evidence', {
        ticket: '4AF7B08528A3297D2DB0-110',
        status: 'unknown',
        missing: 'HQ original inbox row and test name, main test result, and re-placement ID',
      });
      return simWorldFailure('original ticket reproduction and re-placement are unverified', 'original ticket evidence missing');
    },
  },
];
