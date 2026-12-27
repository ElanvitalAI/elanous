import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { Command } from 'commander';
import { applyCliUniverseFlags } from '../../../cli/universe-flags.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { installHarnessCliCommand } from '../../../harness/harness-cli-command.js';
import { buildDevCliSpec } from '../../../self-dev/dev-cli.js';
import { defaultSeams } from '../../../self-implement/seams.js';
import { runHeadlessGoalLoopPty } from '../../../self-implement/headless-elanous-driver.js';
import { streamLLM } from '../../../llm.js';
import type { LLMProvider } from '../../../llm/types.js';
import type { startPty } from '../../../pty-shell/registry.js';
import type { SimWorldScenario } from '../types.js';

type Launch = { argv: string[]; env: Record<string, string> };

async function ask(root: string, real: boolean, forceFake = false, named = true) {
  const checkout = join(root, 'checkout');
  const config = join(checkout, '.elanous-test');
  mkdirSync(config, { recursive: true });
  mkdirSync(join(checkout, 'test'), { recursive: true });
  const git = spawnSync('git', ['init', '--quiet', checkout], { encoding: 'utf8' });
  if (git.status !== 0) throw new Error(`Synthetic checkout could not initialize: ${git.stderr}`);
  const file = join(checkout, 'ask.md');
  writeFileSync(file, 'Use the selected implementation brain.');
  const saved = { argv: process.argv, env: process.env, exit: process.exitCode,
    config: getElanousConfigDirOverride(), source: getElanousConfigDirOverrideSource(), state: getTestStateRoot() };
  const launches: Launch[] = [];
  let calls = 0;
  let answer: string | undefined;
  let refused: string | undefined;
  let childMode: string | undefined;
  try {
    // This is the child's synthetic host, not the sim runner's credential-bearing environment.
    process.env = { PATH: saved.env.PATH, HOME: root, NODE_ENV: 'test',
      ...(forceFake ? { ELANOUS_TEST_FAKE_LLM: '1' } : {}) };
    process.exitCode = 0;
    resetElanousConfigDir();
    setTestStateRoot(null);
    process.argv = ['bun', 'elanous', `--test=${config}`, ...(real ? ['--real-llm'] : []),
      'harness', 'ask', file, '--substrate', 'local', '--no-queue', '--no-supervise',
      ...(named ? ['--child-llm-provider', 'openai', '--child-llm-model', 'gpt-5'] : [])];
    applyCliUniverseFlags();
    const program = new Command().exitOverride();
    installHarnessCliCommand(program, {
      registerSink: async () => {}, resolveSurface: async () => 'harness',
      launchGate: { readBudget: async () => ({ action: 'proceed', reasons: ['synthetic host capacity'] }), activeRuns: () => [] },
      ask: async (goalPath, opts) => {
        const spec = buildDevCliSpec({ file: goalPath }, { kind: 'self' }, {
          childLlmProvider: opts.childLlmProvider, childLlmModel: opts.childLlmModel,
        }, ['childLlmProvider', 'childLlmModel'], 'cli-harness-ask');
        const seams = defaultSeams({
          configDir: config, ptyAvailable: () => true,
          runHeadlessGoalLoopPty: options => runHeadlessGoalLoopPty({ ...options,
            relayBodyEnv: () => ({}), pollMs: 1,
            spawn: spawnOptions => {
              launches.push({ argv: [spawnOptions.cmd, ...(spawnOptions.args ?? [])], env: { ...spawnOptions.env } });
              // The OS/PTY is the fake device; argv and env are made by the shipped driver.
              const device: ReturnType<typeof startPty> = {
                id: 'self_brain_device', kind: 'self', cmd: spawnOptions.cmd, pid: 0,
                workdir: spawnOptions.workdir, startedAt: 0, lastActivityAt: 0,
                cols: 200, rows: 55, detach: false, lastWriteActor: null,
                accessMode: 'auto', transitionPolicy: 'open',
                setAccessMode: () => false, setTransitionPolicy: () => {}, setNickname: () => {},
                isAlive: () => false, exitCode: 0, exitSignal: undefined,
                onExit: callback => { queueMicrotask(callback); return { dispose: () => {} }; },
                write: () => {}, writeAll: async () => {}, resize: () => {}, kill: () => {},
                canWrite: () => false, bracketedPasteEnabled: () => false, appendOutput: () => {},
                snapshot: () => '', drainDelta: () => '', renderScreen: async () => '',
                renderScreenPng: async () => null,
              };
              return device;
            },
          }),
        });
        await seams.implement({ cwd: checkout, feature: 'Use the selected brain.',
          runId: 'run-ask-child-real-brain', ...(spec.self?.childLlm ? { childLlm: spec.self.childLlm } : {}) });
      },
    });
    const errors: string[] = [];
    const savedError = console.error;
    console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
    try { await program.parseAsync(process.argv); }
    catch (error) { refused = error instanceof Error ? error.message : String(error); }
    finally { console.error = savedError; }
    refused ??= errors.find(line => line.includes('harness ask asked for a real brain but this launch would answer with the fake brain'));
    const launch = launches[0];
    if (launch) {
      process.env = { HOME: root, PATH: saved.env.PATH, NODE_ENV: 'test', ...launch.env };
      process.argv = launch.argv;
      applyCliUniverseFlags();
      childMode = process.env.ELANOUS_LLM_MODE;
      const provider: LLMProvider = {
        name: process.env.ELANOUS_LLM_PROVIDER ?? 'unknown', defaultModel: 'gpt-5', available: () => true,
        chat: async function* (_messages, options) { calls += 1; yield `device:${provider.name}/${options?.model}`; },
      };
      answer = await streamLLM([{ role: 'user', content: 'Which brain answers?' }], () => {}, {
        provider, model: process.env.ELANOUS_LLM_MODEL,
      });
    }
    return { launches: launches.map(launch => ({ argv: launch.argv.slice(0, 3), env: {
      ELANOUS_LLM_PROVIDER: launch.env.ELANOUS_LLM_PROVIDER,
      ELANOUS_LLM_MODEL: launch.env.ELANOUS_LLM_MODEL,
      ELANOUS_LLM_MODE: launch.env.ELANOUS_LLM_MODE,
    } })), calls, answer, refused, childMode, exit: process.exitCode };
  } finally {
    process.argv = saved.argv;
    process.env = saved.env;
    process.exitCode = saved.exit;
    setTestStateRoot(saved.state ?? null);
    if (saved.config === undefined) resetElanousConfigDir();
    else setElanousConfigDir(saved.config, saved.source);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASK-CHILD-KEEPS-THE-REAL-BRAIN',
  title: 'harness ask keeps a named real brain for the implementing child',
  async run(ctx) {
    const real = await ask(join(ctx.universeRoot, 'real'), true);
    const fake = await ask(join(ctx.universeRoot, 'fake'), false);
    const refused = await ask(join(ctx.universeRoot, 'refused'), true, true);
    const unnamed = await ask(join(ctx.universeRoot, 'unnamed'), true, false, false);
    const checks = {
      unnamedRealUsesFake: unnamed.launches.length === 1 && unnamed.childMode === 'fake'
        && unnamed.calls === 0 && unnamed.answer === '[test-fake-llm] OK' && !unnamed.refused,
      namedChildAnswers: real.launches.length === 1 && real.childMode === 'real'
        && real.launches[0]?.env.ELANOUS_LLM_PROVIDER === 'openai'
        && real.launches[0]?.env.ELANOUS_LLM_MODEL === 'gpt-5'
        && real.calls === 1 && real.answer === 'device:openai/gpt-5' && !real.refused,
      defaultChildStaysFake: fake.launches.length === 1 && fake.childMode === 'fake'
        && fake.calls === 0 && fake.answer === '[test-fake-llm] OK' && !fake.refused,
      mismatchedBrainStopsBeforeRound: refused.launches.length === 0 && refused.calls === 0
        && refused.exit === 1 && refused.refused?.includes('harness ask asked for a real brain but this launch would answer with the fake brain') === true,
    };
    ctx.recorder.event('harness.ask.child-brain', { checks, real, fake, refused });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, reason: failed.join(', '), diff: JSON.stringify({ checks, real, fake, refused }) } : { ok: true };
  },
}];
