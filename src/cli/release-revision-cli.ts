// RELEASE-GRAPH-REVISION-GUARD: CLI surface wired into `eln release revision …`
// Shares the exact resolver/guard/transfer primitives in `src/release-loop/graph-revision-guard.ts`.
import type { Command } from 'commander';
import {
  assertCutGraphRevisionGuard,
  recordGraphRevision,
  recoverPendingBranchTransfer,
  resolveGraphRevisionState,
  revisionLedgerPath,
  transferBranchOwner,
  type BranchTransferRefDeps,
} from '../release-loop/graph-revision-guard.js';

export interface ReleaseRevisionCliDeps {
  readonly refDeps?: BranchTransferRefDeps;
}

function writeOut(value: unknown, json?: boolean): void {
  if (json) process.stdout.write(`${JSON.stringify(value)}\n`);
  else console.log(JSON.stringify(value, null, 2));
}

export function registerReleaseRevisionCommands(release: Command, deps: ReleaseRevisionCliDeps = {}): void {
  const revision = release
    .command('revision')
    .description('릴리스 그래프 개정 사건 · (cutSha, graphRevision) 가드 · branch-owner-transfer 원장 (RELEASE-GRAPH-REVISION-GUARD)');

  revision
    .command('status')
    .description('활성 graph-revision · cutSha · branch owner 상태 조회')
    .requiredOption('--run-dir <dir>', '릴리스 런 디렉터리')
    .requiredOption('--run-id <id>', '릴리스 런 ID')
    .option('--cut-sha <sha>', '기대 cutSha')
    .option('--json', 'JSON 출력')
    .action((o: { runDir: string; runId: string; cutSha?: string; json?: boolean }) => {
      const path = revisionLedgerPath(o.runDir, o.runId);
      const state = resolveGraphRevisionState(path, {
        expectedRunId: o.runId,
        ...(o.cutSha ? { expectedCutSha: o.cutSha } : {}),
      });
      writeOut(state, o.json);
      if (!state.ok) process.exitCode = 1;
    });

  revision
    .command('record')
    .description('새 graph-revision 사건을 fsync 원장에 append')
    .requiredOption('--run-dir <dir>', '릴리스 런 디렉터리')
    .requiredOption('--run-id <id>', '릴리스 런 ID')
    .requiredOption('--version <v>', '릴리스 버전')
    .requiredOption('--cut-sha <sha>', '최초 컷 SHA')
    .requiredOption('--source-commit <sha>', '수리 커밋 SHA')
    .requiredOption('--graph-sha <sha>', '그래프 내용 digest')
    .requiredOption('--recipes-sha <sha>', '레시피 내용 digest')
    .requiredOption('--reason <text>', '개정 사유')
    .requiredOption('--approved-by <actor>', '승인자')
    .option('--parent-revision <id>', '직전 revisionId')
    .option('--changed-paths <csv>', '변경 경로 CSV', '')
    .option('--json', 'JSON 출력')
    .action((o: {
      runDir: string;
      runId: string;
      version: string;
      cutSha: string;
      sourceCommit: string;
      graphSha: string;
      recipesSha: string;
      reason: string;
      approvedBy: string;
      parentRevision?: string;
      changedPaths: string;
      json?: boolean;
    }) => {
      try {
        const path = revisionLedgerPath(o.runDir, o.runId);
        const event = recordGraphRevision(path, {
          runId: o.runId,
          version: o.version,
          cutSha: o.cutSha,
          parentRevision: o.parentRevision ?? null,
          sourceCommit: o.sourceCommit,
          graphSha: o.graphSha,
          recipesSha: o.recipesSha,
          changedPaths: o.changedPaths.split(',').map((s) => s.trim()).filter(Boolean),
          reason: o.reason,
          approvedBy: o.approvedBy,
        });
        writeOut({ ok: true, event }, o.json);
      } catch (err) {
        writeOut({ ok: false, error: err instanceof Error ? err.message : String(err) }, o.json);
        process.exitCode = 1;
      }
    });

  revision
    .command('guard')
    .description('(cutSha, graphRevision) 가드 일치 확인')
    .requiredOption('--run-dir <dir>', '릴리스 런 디렉터리')
    .requiredOption('--run-id <id>', '릴리스 런 ID')
    .requiredOption('--cut-sha <sha>', '기대 cutSha')
    .option('--revision-id <id>', '기대 revisionId')
    .option('--seq <n>', '기대 seq')
    .option('--json', 'JSON 출력')
    .action((o: { runDir: string; runId: string; cutSha: string; revisionId?: string; seq?: string; json?: boolean }) => {
      const path = revisionLedgerPath(o.runDir, o.runId);
      const state = resolveGraphRevisionState(path, { expectedRunId: o.runId, expectedCutSha: o.cutSha });
      const seqNum = o.seq !== undefined ? Number(o.seq) : 0;
      const result = assertCutGraphRevisionGuard(state, {
        cutSha: o.cutSha,
        graphRevision: o.revisionId ? { revisionId: o.revisionId, seq: seqNum } : null,
      });
      writeOut(result, o.json);
      if (!result.ok) process.exitCode = 1;
    });

  revision
    .command('transfer')
    .description('OP 승인 branch-owner-transfer 실행 (2단계 CAS)')
    .requiredOption('--run-dir <dir>', '릴리스 런 디렉터리')
    .requiredOption('--run-id <id>', '원장 런 ID')
    .requiredOption('--branch <name>', '릴리스 가지')
    .requiredOption('--from-run <id>', '실패한 이전 런 ID')
    .requiredOption('--to-run <id>', '인수할 새 런 ID')
    .requiredOption('--from-status <status>', '이전 런 상태(failed 만 허용)')
    .requiredOption('--cut-sha <sha>', '컷 SHA')
    .requiredOption('--revision-id <id>', '활성 revisionId')
    .requiredOption('--seq <n>', '활성 seq')
    .requiredOption('--old-tip <sha>', '기대 기존 tip')
    .requiredOption('--new-tip <sha>', '대상 새 tip')
    .requiredOption('--approved-by <actor>', '승인자(OP 필수)')
    .requiredOption('--reason <text>', '인수 사유')
    .option('--json', 'JSON 출력')
    .action((o: {
      runDir: string;
      runId: string;
      branch: string;
      fromRun: string;
      toRun: string;
      fromStatus: 'running' | 'completed' | 'failed' | 'aborted';
      cutSha: string;
      revisionId: string;
      seq: string;
      oldTip: string;
      newTip: string;
      approvedBy: string;
      reason: string;
      json?: boolean;
    }) => {
      if (!deps.refDeps) {
        writeOut({ ok: false, reason: 'refDeps required for atomic ref CAS transfer' }, o.json);
        process.exitCode = 1;
        return;
      }
      const path = revisionLedgerPath(o.runDir, o.runId);
      const result = transferBranchOwner(path, {
        branch: o.branch,
        fromRunId: o.fromRun,
        toRunId: o.toRun,
        fromRunStatus: o.fromStatus,
        cutSha: o.cutSha,
        graphRevision: { revisionId: o.revisionId, seq: Number(o.seq) },
        oldTip: o.oldTip,
        newTip: o.newTip,
        approvedBy: o.approvedBy,
        reason: o.reason,
      }, deps.refDeps);
      writeOut(result, o.json);
      if (!result.ok) process.exitCode = 1;
    });

  revision
    .command('recover')
    .description('미완료 prepared branch-owner-transfer 복구(committed/aborted/quarantined)')
    .requiredOption('--run-dir <dir>', '릴리스 런 디렉터리')
    .requiredOption('--run-id <id>', '원장 런 ID')
    .option('--json', 'JSON 출력')
    .action((o: { runDir: string; runId: string; json?: boolean }) => {
      if (!deps.refDeps) {
        writeOut({ ok: false, reason: 'refDeps required for recovery ref inspection' }, o.json);
        process.exitCode = 1;
        return;
      }
      const path = revisionLedgerPath(o.runDir, o.runId);
      const result = recoverPendingBranchTransfer(path, deps.refDeps);
      writeOut(result, o.json);
      if (!result.ok) process.exitCode = 1;
    });
}
