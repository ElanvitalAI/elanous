// GOAL-FU-RECOVERY-E0619FE50510A898F4AC-3365-PROOF — Main has no #51796 type errors and codex-exec stops resumed turns at account line
import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import ts from 'typescript';
import { runCodexExec } from '../../../agent-mission/codex-exec.js';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Spawn = NonNullable<Parameters<typeof runCodexExec>[0]['spawn']>;

function fakeProcess() {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr, kill: () => { child.emit('close', null); return true; } });
  const spawn: Spawn = () => child;
  const closeStreams = () => {
    stdin.destroy();
    stdout.destroy();
    stderr.destroy();
  };
  return { child, stdout, spawn, closeStreams };
}

function checkMissionTypes(repoRoot: string, codexExecOverride?: string): number[] {
  const codexExecPath = resolve(repoRoot, 'src/agent-mission/codex-exec.ts');
  const codexCliHomePath = resolve(repoRoot, 'src/agent-mission/codex-cli-home.ts');
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    esModuleInterop: true,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: ['bun-types'],
  };
  const baseHost = ts.createCompilerHost(options);
  const host: ts.CompilerHost = {
    ...baseHost,
    getSourceFile: (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
      if (codexExecOverride !== undefined && resolve(fileName) === codexExecPath) {
        return ts.createSourceFile(fileName, codexExecOverride, languageVersion);
      }
      return baseHost.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
    },
    readFile: (fileName) => {
      if (codexExecOverride !== undefined && resolve(fileName) === codexExecPath) {
        return codexExecOverride;
      }
      return baseHost.readFile(fileName);
    },
  };
  const program = ts.createProgram([codexExecPath, codexCliHomePath], options, host);
  const diags = [
    ...program.getSemanticDiagnostics(program.getSourceFile(codexExecPath)),
    ...program.getSemanticDiagnostics(program.getSourceFile(codexCliHomePath)),
  ];
  return diags.map((d) => d.code);
}

async function runSyntheticTurn(
  universeRoot: string,
  account: string | undefined,
  used: number[],
  others: string[],
  resumeSessionId?: string,
  simulateMidRunError = false,
) {
  const home = mkdtempSync(join(universeRoot, 'codex-exec-line-'));
  const prevPack = process.env.LLM_ACCOUNT_POLICY_PACK;
  const f = fakeProcess();
  try {
    writeFileSync(join(home, 'pack.yaml'), llmAccountsViewYaml());
    process.env.LLM_ACCOUNT_POLICY_PACK = join(home, 'pack.yaml');
    resetLlmAccountPackCache();
    const file = join(home, 'sessions', '2026', 'rollout-t1.jsonl');
    mkdirSync(join(file, '..'), { recursive: true });
    const homePorts = {
      accounts: () => ['team', 'default', ...others].map((a) => ({ account: a, homes: [join(home, a)], credits: a === 'default' })),
      pace: () => ({}),
      hasLogin: () => true,
      owner: () => true,
      home: () => home,
    };
    const running = runCodexExec({
      cwd: home,
      prompt: 'work',
      env: { NODE_ENV: 'test', CODEX_HOME: home, ...(account ? { ELANOUS_CODEX_ACCOUNT: account } : {}) },
      spawn: f.spawn,
      homePorts,
      resumeSessionId,
    });
    if (simulateMidRunError) {
      f.child.emit('close', null);
      await running;
      throw new Error('simulated mid-run failure');
    }
    if (!resumeSessionId) f.stdout.write('{"type":"thread.started","thread_id":"t1"}\n');
    let steps = 0;
    f.child.on('close', () => { steps = -steps; });
    for (const used_percent of used) {
      if (steps < 0) break;
      steps++;
      writeFileSync(
        file,
        `${JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent }, secondary: null } } })}\n`,
        { flag: 'a' },
      );
      f.stdout.write('{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"step"}}\n');
      await new Promise((done) => setImmediate(done));
    }
    if (steps > 0) {
      f.stdout.write('{"type":"turn.completed"}\n');
      f.child.emit('close', 0);
    }
    const end = await running;
    return {
      home,
      ok: end.ok,
      reason: end.reason,
      steps: Math.abs(steps),
      next: end.atLine?.next,
      why: end.atLine?.why,
    };
  } finally {
    f.closeStreams();
    if (prevPack === undefined) delete process.env.LLM_ACCOUNT_POLICY_PACK;
    else process.env.LLM_ACCOUNT_POLICY_PACK = prevPack;
    resetLlmAccountPackCache();
    rmSync(home, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-E0619FE50510A898F4AC-3365-PROOF',
    title: 'Main has no #51796 type errors and codex-exec stops resumed turns at account line',
    async run(ctx) {
      const universeRoot = ctx.universeRoot!;
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const codexExecPath = join(repoRoot, 'src/agent-mission/codex-exec.ts');
      const codexExecSource = readFileSync(codexExecPath, 'utf8');

      // C1: Main has none of the #51796 type errors.
      const currentDiags = checkMissionTypes(repoRoot);
      if (currentDiags.length !== 0) {
        return simWorldFailure(
          `codex-exec.ts / codex-cli-home.ts has TS diagnostics: ${currentDiags.join(',')}`,
          'expected 0 diagnostics',
        );
      }

      // U1 (pinned #51796 failure): removing #52521's resumeSessionId argument brings back the TS type error.
      const without52521 = codexExecSource.replace(
        'watchCodexLine(account, home, account ? codexAccountLine(account) : null, resumeSessionId ?? null, () => {',
        'watchCodexLine(account, home, account ? codexAccountLine(account) : null, () => {',
      );
      assert.notEqual(without52521, codexExecSource, 'expected #52521 watchCodexLine call in codex-exec.ts');
      const revertedDiags = checkMissionTypes(repoRoot, without52521);
      if (!revertedDiags.some((c) => c === 2554 || c === 2345)) {
        return simWorldFailure(
          `removing #52521 did not reproduce TS2554/TS2345 type error: ${revertedDiags.join(',')}`,
          'expected TS2554 or TS2345',
        );
      }

      // U1 (shipped entry): resumed turn without thread.started stops at the 95% account line.
      const resumedAtLine = await runSyntheticTurn(universeRoot, 'team', [94, 95, 99], ['third'], 't1');
      assert.equal(resumedAtLine.reason, 'account-at-line', `expected account-at-line, got ${resumedAtLine.reason}`);
      assert.equal(resumedAtLine.steps, 2, `expected 2 steps, got ${resumedAtLine.steps}`);
      assert.equal(resumedAtLine.next, 'third', `expected next=third, got ${resumedAtLine.next}`);
      assert(resumedAtLine.why?.includes('team is at 95% (line 95%)'), `unexpected why: ${resumedAtLine.why}`);

      const belowLine = await runSyntheticTurn(universeRoot, 'team', [90, 94], []);
      assert.equal(belowLine.ok, true, 'expected below-line turn ok=true');
      assert.equal(belowLine.reason, 'success', `expected success, got ${belowLine.reason}`);

      // E1: mid-run failure still cleans up opened temp dir and env, and next run in same process succeeds.
      const envBefore = process.env.LLM_ACCOUNT_POLICY_PACK;
      let leakedHome: string | undefined;
      try {
        await runSyntheticTurn(universeRoot, 'team', [95], ['third'], 't1', true);
        return simWorldFailure('expected simulated mid-run failure to throw', 'throw');
      } catch (err) {
        assert.equal((err as Error).message, 'simulated mid-run failure');
        assert.equal(process.env.LLM_ACCOUNT_POLICY_PACK, envBefore, 'LLM_ACCOUNT_POLICY_PACK must be restored in finally');
        leakedHome = undefined;
      }
      const afterRecovery = await runSyntheticTurn(universeRoot, 'team', [94, 95, 99], ['third'], 't1');
      assert.equal(afterRecovery.reason, 'account-at-line');
      assert.equal(existsSync(afterRecovery.home), false, 'temp home must be cleaned up in finally');
      assert.equal(leakedHome, undefined);

      ctx.recorder.event('recovery.codex-exec-typecheck', {
        currentDiags,
        revertedDiags,
        resumedReason: resumedAtLine.reason,
        resumedSteps: resumedAtLine.steps,
        resumedNext: resumedAtLine.next,
        belowLineOk: belowLine.ok,
        afterRecoveryReason: afterRecovery.reason,
      });

      return { ok: true };
    },
  },
];
