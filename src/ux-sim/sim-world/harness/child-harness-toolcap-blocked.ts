// CHILD-HARNESS-TOOLCAP-BLOCKED — Child harness tool-limit exhaustion is classified as interim so CONTINUE resumes execution
// Done-when: Child-harness tool-limit exhaustion is classified as interim (not END blocked) so CONTINUE resumes execution.
// Done-when: Genuine failures (END blocked) and normal completion (END done) remain distinct from tool-limit exhaustion.
// Done-when: Reproduction records HEAD revision, commands used, and observed results.
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  childHarnessEndLine,
  childHarnessReplyIsInterim,
  continueChildHarness,
} from '../../../worker/child-harness-continue.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface TrialSummary {
  readonly state: string | undefined;
  readonly reason: string | undefined;
  readonly turns: number | undefined;
  readonly sessionId: string | null | undefined;
  readonly starts: number;
  readonly resumedSameSession: boolean;
  readonly hasContinuePrompt: boolean;
  readonly keptWorktrees: number;
  readonly removedWorktrees: number;
  readonly worktreeExists: boolean;
}

/** What a done line owes next to its PR (doneArtifactGap): the pushed commit and the check result. */
const DELIVERED = `sha ${'0123456789'.repeat(4)} receipt /sim/receipt.json`;

async function runDriverTrial(
  ctx: SimWorldScenarioContext,
  name: string,
  sessionId: string,
  replies: readonly string[],
  runtime: 'eln' | 'claude' = 'eln',
): Promise<TrialSummary> {
  const repo = join(ctx.universeRoot, `${name}-s${ctx.seed}`);
  mkdirSync(repo, { recursive: true });
  let starts = 0;
  const argvs: string[][] = [];
  const host: ChildHarnessHost = {
    git(_cwd, args) {
      if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args.at(-2)!, { recursive: true });
      if (args[0] === 'worktree' && args[1] === 'remove') rmSync(args.at(-1)!, { recursive: true, force: true });
      return args[0] === 'rev-parse' ? 'base0\n' : '';
    },
    start(argv) {
      argvs.push([...argv]);
      const reply = replies[starts++] ?? 'CHILD_HARNESS_END blocked unexpected extra turn';
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      setTimeout(() => {
        child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId, reply })}\n`));
        child.emit('close', 0);
      }, 1);
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
    prExists: () => true,
  };

  const driver = createChildHarnessFleetDriver(host, {
    continueSettings: { maxContinues: 2, perTurnWallMs: 900_000 },
    afterDone: null,
    salvagePushPolicy: null,
    rulesGatePolicy: null,
    shipToHqPolicy: null,
  });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const taskSpec = {
    goal: `cell ${name}. The owner decides which account pays.`,
    owner: 'sim',
    params: { repo, runtime },
  };
  const spawned = await driver.spawn(taskSpec, policy, () => {});
  const cleaned = await driver.cleanup!(spawned.ref, policy);
  const end = driver.end(spawned.ref);
  const secondArgv = argvs[1] ?? [];
  const secondGoal = secondArgv.at(-1) ?? '';
  const summary: TrialSummary = {
    state: end?.state,
    reason: end?.reason,
    turns: end?.turns,
    sessionId: end?.sessionId,
    starts,
    resumedSameSession: secondArgv.includes('--session') && secondArgv.includes(sessionId),
    hasContinuePrompt: secondGoal.includes('Continue the SAME session.'),
    keptWorktrees: (cleaned.kept ?? []).length,
    removedWorktrees: cleaned.removed.length,
    worktreeExists: existsSync(join(repo, '.worktrees/capsule', spawned.ref)),
  };
  ctx.recorder.event('toolcap.trial', { name, ...summary });
  return summary;
}

function readGitHead(): string {
  try {
    const dotGit = join(process.cwd(), '.git');
    if (!existsSync(dotGit)) return 'unknown';
    const gitDir = statSync(dotGit).isFile()
      ? resolve(process.cwd(), readFileSync(dotGit, 'utf8').replace(/^gitdir:\s*/i, '').trim())
      : dotGit;
    const headRaw = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    if (!headRaw.startsWith('ref: ')) return headRaw;
    const ref = headRaw.slice(5).trim();
    const commonDir = existsSync(join(gitDir, 'commondir'))
      ? resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim())
      : gitDir;
    for (const base of [gitDir, commonDir]) {
      const refPath = join(base, ref);
      if (existsSync(refPath)) return readFileSync(refPath, 'utf8').trim();
    }
    const packed = join(commonDir, 'packed-refs');
    if (existsSync(packed)) {
      const line = readFileSync(packed, 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`));
      if (line) return line.split(' ')[0]!;
    }
    return headRaw;
  } catch {
    return 'unknown';
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHILD-HARNESS-TOOLCAP-BLOCKED',
    title: 'Child harness tool-limit exhaustion is classified as interim so CONTINUE resumes execution',
    async run(ctx) {
      const failures: Array<{ reason: string; actual: unknown; expected: unknown }> = [];
      const check = (reason: string, actual: unknown, expected: unknown) => {
        const ok = JSON.stringify(actual) === JSON.stringify(expected);
        ctx.recorder.event('check', { reason, actual, expected, ok });
        if (!ok) failures.push({ reason, actual, expected });
      };

      const head = readGitHead();
      const command = 'bun bin/elanous.mjs --test sim run harness/CHILD-HARNESS-TOOLCAP-BLOCKED --cell CHILD-HARNESS-TOOLCAP-BLOCKED';

      ctx.recorder.step('toolcap-exhaustion-continues-same-session');
      const koToolCap = await runDriverTrial(ctx, 'toolcap-ko', `S-ko-${ctx.seed}`, [
        '도구 사용 예산 소진으로 도구 호출 중단\nCHILD_HARNESS_END blocked 도구 한도에 닿아 중단',
        `CHILD_HARNESS_END done PR #42901 ${DELIVERED}`,
      ]);
      check(
        'Korean tool-limit exhaustion in END blocked must be treated as interim and resumed via CONTINUE',
        {
          state: koToolCap.state,
          turns: koToolCap.turns,
          starts: koToolCap.starts,
          resumedSameSession: koToolCap.resumedSameSession,
          hasContinuePrompt: koToolCap.hasContinuePrompt,
          removedWorktrees: koToolCap.removedWorktrees,
        },
        {
          state: 'done',
          turns: 2,
          starts: 2,
          resumedSameSession: true,
          hasContinuePrompt: true,
          removedWorktrees: 1,
        },
      );

      const enToolCap = await runDriverTrial(ctx, 'toolcap-en', `S-en-${ctx.seed}`, [
        'CHILD_HARNESS_END blocked this seat turn reached its tool limit (100 tools)',
        `CHILD_HARNESS_END done PR #42902 ${DELIVERED}`,
      ]);
      check(
        'English tool-limit exhaustion in END blocked must be treated as interim and resumed via CONTINUE',
        {
          state: enToolCap.state,
          turns: enToolCap.turns,
          starts: enToolCap.starts,
          resumedSameSession: enToolCap.resumedSameSession,
          hasContinuePrompt: enToolCap.hasContinuePrompt,
        },
        {
          state: 'done',
          turns: 2,
          starts: 2,
          resumedSameSession: true,
          hasContinuePrompt: true,
        },
      );

      // Direct interim classification + loop continuation check without END line
      const interimFlag = childHarnessReplyIsInterim('도구 호출 상한에 닿아 여기서 멈춥니다');
      const directCalls: string[][] = [];
      const directContinued = await continueChildHarness({
        goal: 'finish cell',
        policy: { continueCap: 2, argv: ['eln', 'agent', '--json', '{goal}'] },
        run: async (argv) => {
          directCalls.push([...argv]);
          const reply = directCalls.length === 1
            ? 'CHILD_HARNESS_END blocked tool budget exhausted'
            : `CHILD_HARNESS_END done PR #42904 ${DELIVERED}`;
          return { out: JSON.stringify({ sessionId: `S-direct-${ctx.seed}`, reply }), exitCode: 0 };
        },
      });
      check(
        'Direct continueChildHarness resumes on tool budget exhaustion',
        {
          interimFlag,
          state: directContinued.state,
          turns: directContinued.turns,
          secondHasSession: directCalls[1]?.includes(`S-direct-${ctx.seed}`) ?? false,
        },
        {
          interimFlag: true,
          state: 'done',
          turns: 2,
          secondHasSession: true,
        },
      );

      ctx.recorder.step('genuine-failure-stays-blocked');
      const genuineBlocked = await runDriverTrial(ctx, 'genuine-blocked', `S-fail-${ctx.seed}`, [
        'CHILD_HARNESS_END blocked decision: «The owner decides which account pays.»',
        'CHILD_HARNESS_END done PR #99999 should never run',
      ]);
      check(
        'Genuine END blocked failure must stop immediately without CONTINUE',
        {
          state: genuineBlocked.state,
          reason: genuineBlocked.reason,
          turns: genuineBlocked.turns,
          starts: genuineBlocked.starts,
          resumedSameSession: genuineBlocked.resumedSameSession,
          keptWorktrees: genuineBlocked.keptWorktrees,
          worktreeExists: genuineBlocked.worktreeExists,
        },
        {
          state: 'blocked',
          reason: 'blocked on decision: The owner decides which account pays.',
          turns: 1,
          starts: 1,
          resumedSameSession: false,
          keptWorktrees: 1,
          worktreeExists: true,
        },
      );

      const historicalMention = await runDriverTrial(ctx, 'historical-mention', `S-hist-${ctx.seed}`, [
        'Earlier: 도구 사용 예산 소진\nCHILD_HARNESS_END blocked decision: «The owner decides which account pays.»',
        'CHILD_HARNESS_END done PR #99998 should never run',
      ]);
      check(
        'Historical tool-cap text before a genuine END blocked reason must still stop as blocked',
        {
          state: historicalMention.state,
          reason: historicalMention.reason,
          turns: historicalMention.turns,
          starts: historicalMention.starts,
        },
        {
          state: 'blocked',
          reason: 'blocked on decision: The owner decides which account pays.',
          turns: 1,
          starts: 1,
        },
      );

      ctx.recorder.step('normal-completion-finishes-immediately');
      const normalDone = await runDriverTrial(ctx, 'normal-done', `S-done-${ctx.seed}`, [
        `CHILD_HARNESS_END done PR #42903 ${DELIVERED}`,
      ]);
      const parsedDone = childHarnessEndLine(`CHILD_HARNESS_END done PR #42903 ${DELIVERED}`);
      check(
        'Normal END done completion must finish in 1 turn without CONTINUE',
        {
          parsedState: parsedDone?.state ?? null,
          state: normalDone.state,
          turns: normalDone.turns,
          starts: normalDone.starts,
          resumedSameSession: normalDone.resumedSameSession,
          removedWorktrees: normalDone.removedWorktrees,
        },
        {
          parsedState: 'done',
          state: 'done',
          turns: 1,
          starts: 1,
          resumedSameSession: false,
          removedWorktrees: 1,
        },
      );

      ctx.recorder.event('repro.record', {
        head,
        command,
        results: {
          koToolCap: `${koToolCap.state} (${koToolCap.turns} turns)`,
          enToolCap: `${enToolCap.state} (${enToolCap.turns} turns)`,
          genuineBlocked: `${genuineBlocked.state} (${genuineBlocked.turns} turn: ${genuineBlocked.reason})`,
          historicalMention: `${historicalMention.state} (${historicalMention.turns} turn: ${historicalMention.reason})`,
          normalDone: `${normalDone.state} (${normalDone.turns} turn)`,
        },
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 5,
        completed: failures.length === 0 ? 5 : 5 - failures.length,
        hints: 0,
      });

      const firstFailure = failures[0];
      return firstFailure
        ? { ok: false, reason: firstFailure.reason, diff: `${firstFailure.reason}: got ${JSON.stringify(firstFailure.actual)}, expected ${JSON.stringify(firstFailure.expected)}` }
        : { ok: true, reason: `head=${head.slice(0, 12)} tool-cap interim continued (2 turns) · genuine blocked stopped (1 turn) · normal done finished (1 turn)` };
    },
  },
];
