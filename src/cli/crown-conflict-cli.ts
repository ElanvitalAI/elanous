// Explicit, read-only lint: callers must provide the execution itself, not a directive allow-list.
import { join } from 'node:path';
import type { Command } from 'commander';
import { checkDirectiveObligations } from '../kit/restriction-policy/crown-obligation-lint.js';
import { lintCrownExecutionConflict, loadRestrictionSnapshot, type CrownExecutionCommand } from '../kit/restriction-policy/restrictions.js';

export function checkCrownExecution(command: CrownExecutionCommand, policyPath: string, now = new Date()) {
  try {
    const snapshot = loadRestrictionSnapshot(policyPath);
    return { policy: `sha256:${snapshot.version}`, ...lintCrownExecutionConflict(snapshot.restrictions, command, now) };
  } catch (error) {
    return { policy: 'unavailable', verdict: 'unknown' as const, evidence: [`policy read or lint failed: ${error instanceof Error ? error.message : String(error)}`] };
  }
}

export function registerCrownConflictLint(root: Command, out: Pick<Console, 'log'> = console, policyPath = join(import.meta.dir, '../../graphs/policies/judging.yaml'), fail: () => void = () => { process.exitCode = 1; }): void {
  root.command('crown-obligations-lint')
    .description('활성 대표 지시 카드의 명시적 실행 의무와 정책을 대조')
    .requiredOption('--state-root <path>', '대표 지시 카드 원장 루트')
    .action((options: { stateRoot: string }) => {
      const result = checkDirectiveObligations(options.stateRoot, policyPath);
      out.log(JSON.stringify(result));
      if (result.results.some((item) => item.verdict !== 'clear')) fail();
    });
  root.command('crown-execution-lint')
    .description('읽기 전용: 명시된 대표 실행 지시와 restriction 정책의 충돌 검사')
    .requiredOption('--source <ref>', '실제 실행 지시 출처')
    .requiredOption('--action <action>', '명시된 실행 행위')
    .option('--cell <id>', '명시된 대상 칸')
    .option('--hand <id>', '명시된 대상 손')
    .action((options: { source: string; action: string; cell?: string; hand?: string }) => {
      const result = checkCrownExecution(options, policyPath);
      out.log(JSON.stringify(result));
      if (result.verdict !== 'clear') fail();
    });
}
