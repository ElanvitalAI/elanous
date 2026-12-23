import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import {
  loadRepairOwnerPolicy,
  readRepairLedger,
  repairKpi,
  repairLedgerPath,
  type RepairAttemptRow,
  type RepairLedgerRow,
  type RepairRereviewRow,
} from '../../../land-graph/review-reject-owner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      PATH: process.env.PATH ?? '',
      GIT_AUTHOR_NAME: 'sim',
      GIT_AUTHOR_EMAIL: 'sim@example.invalid',
      GIT_COMMITTER_NAME: 'sim',
      GIT_COMMITTER_EMAIL: 'sim@example.invalid',
    },
  });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-ELAN-RESULT-COUNT-KPI',
  title: 'Elan repaired PRs KPI counts distinct verified PRs and zero-commit body rotates to next body',
  async run(ctx) {
    // 1. Real repairKpi entry point (#49738): distinct PRs with pushed head + matching PASS receipt.
    const kpiRoot = join(ctx.universeRoot, `kpi-${ctx.engine}-s${ctx.seed}`);
    const at = '2026-12-21T12:00:00.000Z';
    const attempt = (pr: number, batch: string, result: RepairAttemptRow['result'] = 'pushed'): RepairAttemptRow => ({
      kind: 'attempt',
      at,
      pr,
      batch,
      head: 'before',
      newHead: `${batch}-after`,
      attempt: 1,
      host: null,
      wallclockMin: null,
      result,
      detail: 'synthetic repair outcome',
    });
    const pass = (a: RepairAttemptRow): RepairRereviewRow => ({
      kind: 'rereview',
      at,
      pr: a.pr,
      batch: a.batch,
      newHead: a.newHead!,
      verdict: 'PASS',
    });
    const a = attempt(1, 'a');
    const retry = attempt(1, 'retry');
    const b = attempt(2, 'b');
    const failed = attempt(3, 'failed', 'failed');
    const pending = attempt(4, 'pending');
    const wrongHead = attempt(5, 'wrong-head');
    const wrongPr = attempt(6, 'wrong-pr');
    const noHead = { ...attempt(7, 'no-head'), newHead: null };
    const unchanged = { ...attempt(8, 'unchanged'), newHead: 'before' };
    const rejected = attempt(9, 'rejected');
    const rows: RepairLedgerRow[] = [
      a, pass(a), a, pass(a), retry, pass(retry), b, pass(b),
      failed, pass(failed), pending,
      wrongHead, { ...pass(wrongHead), newHead: 'unrelated' },
      wrongPr, { ...pass(wrongPr), pr: 99 },
      noHead, unchanged, pass(unchanged),
      rejected, pass(rejected), { ...pass(rejected), verdict: 'FAIL' },
    ];

    const ledgerFile = repairLedgerPath(kpiRoot, loadRepairOwnerPolicy());
    mkdirSync(dirname(ledgerFile), { recursive: true });
    writeFileSync(ledgerFile, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const read = readRepairLedger(ledgerFile);
    const k = repairKpi(read);
    const empty = repairKpi([]);
    const later = repairKpi(read, '2026-12-21T13:00:00.000Z');
    if (
      k.repairedPrs !== 2 ||
      !k.line.startsWith('Elan repaired PRs 2 (pushed head with PASS)') ||
      empty.repairedPrs !== 0 ||
      later.repairedPrs !== 0 ||
      later.attempts !== 0
    ) {
      return simWorldFailure(
        JSON.stringify({ k, empty, later }),
        'verified-pr-count: expected 2 distinct verified repaired PRs',
      );
    }
    ctx.recorder.event('elan-result-count-kpi', { repairedPrs: k.repairedPrs, line: k.line });

    // 2. Real mission worker entry point: body A ends 1 turn with 0 commits -> body B leased -> 1 commit.
    const missionRoot = join(ctx.universeRoot, `mission-${ctx.engine}-s${ctx.seed}`);
    const work = join(missionRoot, 'work');
    mkdirSync(work, { recursive: true });
    git(work, 'init', '-q');
    writeFileSync(join(work, 'README.md'), '# repo\n');
    git(work, 'add', '.');
    git(work, 'commit', '-qm', 'base');

    const store = createMissionOutStore(missionRoot);
    const record = store.create({
      agent: 'codex',
      prompt: 'fix the bug and commit',
      cwd: work,
      outputPath: join(missionRoot, 'out.tmp'),
      targetOutputPath: join(missionRoot, 'out.md'),
    });
    const ran: string[] = [];
    await runMissionOutWorker(
      missionRoot,
      record.missionId,
      async (attemptRow) => {
        ran.push(attemptRow.agent);
        if (attemptRow.agent === 'codex') {
          return { code: 0, turns: 1 };
        }
        writeFileSync(join(work, 'fix.ts'), 'export const fixed = true;\n');
        git(work, 'add', '.');
        git(work, 'commit', '-qm', 'fix');
        writeFileSync(attemptRow.outputPath, 'committed fix');
        return { code: 0, turns: 1 };
      },
      { bodyOrder: (first) => [first, 'claude'] },
    );

    const finalRecord = store.read(record.missionId)!;
    const commits = Number(git(work, 'rev-list', '--count', 'HEAD').stdout.trim()) - 1;
    const tried = (finalRecord.tried ?? []).map(t => `${t.body}:${t.class}`);
    if (
      finalRecord.status !== 'completed' ||
      commits !== 1 ||
      JSON.stringify(ran) !== JSON.stringify(['codex', 'claude']) ||
      JSON.stringify(tried) !== JSON.stringify(['codex:no-progress', 'claude:completed'])
    ) {
      return simWorldFailure(
        JSON.stringify({ status: finalRecord.status, commits, ran, tried }),
        'zero-commit-rotation: expected codex no-progress to rotate to claude with 1 commit',
      );
    }
    ctx.recorder.event('mission-body-rotate', { ran, tried, commits });
    return { ok: true };
  },
}];
