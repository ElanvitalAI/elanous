// FU-MAIN-D0E17DC5BC1BCA31AEA6 — RECOVERY test failure E7FF9DE6D88FEAF402C1-102: reproduce on main, already green
// Reproduce-first evidence. The failure id is sha256(['test', testId, testId]) (failure-inbox recordFailure). The id
// resolves to one test on main (TEST below). The scene (1) proves that mapping through the REAL recordFailure in
// ctx.universeRoot and checks the ticket stays pinned when re-placed, (2) runs the REAL test on this checkout and requires
// it to pass, and (3) sends the green result through the REAL RECOVERY intake to confirm it raises no new land report.
// The red seen on the fleet host was "Cannot find package 'yaml'" (a worktree without node_modules), not a product defect.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FILE = 'src/ux-sim/sim-world/supervisors/GOAL-SPOT-FIRST-FLEET-AND-GATE-PROOF.sim.test.ts';
const NAME = '20 verified cells, local full → relay-bounded warm-up → spot before disposable on-demand';
const TEST = `${FILE} > ${NAME}`;
const TICKET_HASH = 'E7FF9DE6D88FEAF402C1'; // from the RECOVERY ticket; resolved to TEST by an offline hash scan
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-D0E17DC5BC1BCA31AEA6',
    title: "RECOVERY test failure E7FF9DE6D88FEAF402C1-102: reproduce on main, already green",
    async run(ctx) {
      const { recordFailure, failures } = await import('../../../kit/failure-inbox/index.js');
      const { reportMission, inbox } = await import('../../../land-graph/train/known-tests.js');
      const root = ctx.universeRoot;
      const at = new Date('2026-12-22T00:00:00.000Z');

      // Identity + E1: the real inbox mints this ticket for TEST, and re-placement keeps the same pinned id.
      const first = recordFailure(TEST, { kind: 'test', ref: TEST, by: 'RECOVERY' }, root, +at);
      const again = recordFailure(TEST, { kind: 'test', ref: TEST, by: 'RECOVERY' }, root, +at + 1);
      const rows = failures(root);
      ctx.recorder.event('ticket', { first, again, rows: rows.length, count: rows[0]?.count });
      if (first !== TICKET_HASH + '-0' || again !== first || rows.length !== 1 || rows[0]!.count !== 2)
        return simWorldFailure('ticket identity/pin mismatch', `first=${first} again=${again} rows=${rows.length}`);

      // C1: reproduce first, running the real test on this checkout.
      const r = spawnSync('bun', ['test', FILE, '-t', '20 verified cells'], { cwd: repo, encoding: 'utf8', timeout: 600_000 });
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      const passLine = out.includes(`(pass) ${NAME}`);
      const failCount = /\n\s*(\d+) fail/.exec(out)?.[1];
      ctx.recorder.event('reproduce', { status: r.status, passLine, failCount });
      if (r.status !== 0 || !passLine || failCount !== '0')
        return simWorldFailure('test is red on main', out.split('\n').slice(-15).join('\n'));

      // U1: harvesting the green result (no MAIN_FAIL line) raises no land test report, so there is no PR to repair.
      reportMission(root, 'FU-MAIN-D0E17DC5BC1BCA31AEA6', at, `bun test ${FILE}\n 1 pass\n 0 fail`);
      const reports = existsSync(inbox(root)) ? readdirSync(inbox(root)).filter(f => f.endsWith('.json')) : [];
      ctx.recorder.event('harvest', { reports: reports.length });
      if (reports.length !== 0) return simWorldFailure('green harvest raised a report', `reports=${reports.length}`);
      return { ok: true };
    },
  },
];
