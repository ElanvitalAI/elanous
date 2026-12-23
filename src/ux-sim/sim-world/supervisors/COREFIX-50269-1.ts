// COREFIX-50269-1: when one input goal decomposes into multiple launchGoals, fleet-cli must enable residence hands threads.
// Real: registerFleetCommands -> fleet batch --kind subagent, fleetLaunchGoals, runFleetBatch, createSubagentCapsuleFleetDriver, createResidenceHands.
// Synthetic: decomposeIfReady boundary (expanding 1 goal into 2), fake-llm provider, slowHost git worktree add.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spyOn } from 'bun:test';
import { Command } from 'commander';
import { AgentRegistry } from '../../../agent/registry.js';
import { registerFleetCommands } from '../../../cli/fleet-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import * as fleetBatchMod from '../../../worker/fleet-batch.js';
import * as subagentCapsuleMod from '../../../worker/fleet-subagent-capsule.js';
import { createResidenceHands } from '../../../worker/residence-hands.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { options, slowHost, SLOW_MS } from '../fleet/subagent-no-stall-hands.js';
import type { SimWorldScenario } from '../types.js';

const GOAL_CONTRACT = {
  contract: 'goal-contract@1' as const,
  goal: 'COREFIX-50269-1',
  core: [{ id: 'C1', claim: 'decomposed subagent goals run off the event loop', security4: 'none' as const, proof: { kind: 'test' as const, ref: 'src/child.test.ts', status: 'exists' as const } }],
  sim: { device: 'supervisors', status: 'exists' as const },
  edges: [{ id: 'E1', case: 'single goal splits into two', expect: 'pinned', proof: { kind: 'test' as const, ref: 'src/child.test.ts', status: 'exists' as const } }],
  universe: [{ id: 'U1', universe: 'test', event: 'fleet batch --kind subagent', proof: { kind: 'synthetic' as const, ref: 'bun test src/child.test.ts', status: 'exists' as const } }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50269-1',
  title: 'fleet-cli chooses residence hands threads from launchGoals.length after decomposition',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const root = mkdtempSync(join(ctx.universeRoot, 'corefix-50269-1-'));
    const repo = join(root, 'repo');
    const stateDir = join(root, 'state');
    const configDir = join(root, 'config');
    mkdirSync(repo, { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(configDir, { recursive: true });

    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const origin = join(root, 'origin.git');
    execFileSync('git', ['init', '--bare', '-q', origin], { stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'part'), 'base\n');
    writeFileSync(join(repo, 'src', 'child.test.ts'), 'export {};\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    git('remote', 'add', 'origin', origin);
    git('push', '-q', '-u', 'origin', 'main');

    const goalsFile = join(root, 'goals.json');
    writeFileSync(goalsFile, JSON.stringify([{
      id: 'parent',
      goal: 'Split into two subagent goals',
      isolationTags: ['verb:make'],
      contract: GOAL_CONTRACT,
    }]));

    const prevState = getTestStateRoot();
    const prevEnvState = process.env.ELANOUS_STATE_DIR;
    const prevEnvConfig = process.env.ELANOUS_CONFIG_DIR;
    const prevSimUniverse = process.env.ELANOUS_SIM_UNIVERSE;
    const prevExitCode = process.exitCode;
    setTestStateRoot(stateDir);
    process.env.ELANOUS_STATE_DIR = stateDir;
    process.env.ELANOUS_CONFIG_DIR = configDir;
    process.env.ELANOUS_SIM_UNIVERSE = '1';
    setElanousConfigDir(configDir, 'programmatic');

    let observedShared: boolean | undefined;
    let longest = 0;
    let last = performance.now();
    let pulsing = true;
    let pulseTimer: ReturnType<typeof setTimeout> | undefined;
    const pulse = () => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      if (pulsing) pulseTimer = setTimeout(pulse, 5);
    };
    pulseTimer = setTimeout(pulse, 5);

    const decomposeSpy = spyOn(fleetBatchMod, 'decomposeIfReady').mockImplementation(async () => ({
      launch: Promise.resolve([
        { id: 'child-1', parent: 'parent', goal: 'Make child-1.', isolationTags: ['verb:make'], files: ['child-1'], contract: GOAL_CONTRACT },
        { id: 'child-2', parent: 'parent', goal: 'Make child-2.', isolationTags: ['verb:make'], files: ['child-2'], contract: GOAL_CONTRACT },
      ]),
      done: Promise.resolve({ handled: [], outcomes: [] }),
    }) as never);

    const driverSpy = spyOn(subagentCapsuleMod, 'liveSubagentCapsuleFleetDriver').mockImplementation(async (shared = false) => {
      observedShared = shared;
      const hands = shared ? createResidenceHands(2, new URL('../fleet/subagent-no-stall-hands.ts', import.meta.url)) : undefined;
      return subagentCapsuleMod.createSubagentCapsuleFleetDriver(
        new AgentRegistry(),
        () => ({ definition: { name: 'part', tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, provider: testFakeLlmProvider, tools: [] }),
        slowHost(),
        options,
        { read: () => undefined },
        hands,
      );
    });

    const origWrite = process.stdout.write.bind(process.stdout);
    let stdout = '';
    process.stdout.write = ((chunk: string | Uint8Array, encodingOrCb?: BufferEncoding | ((err?: Error | null) => void), cb?: (err?: Error | null) => void) => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
      done?.();
      return true;
    }) as typeof process.stdout.write;

    try {
      const program = new Command().exitOverride();
      registerFleetCommands(program, { hostname: 'synthetic', totalRamMb: 65536, freeRamMb: 65536, cpus: 32 });
      await program.parseAsync([
        'fleet', 'batch',
        '--goals-file', goalsFile,
        '--kind', 'subagent',
        '--repo', repo,
        '--local-only',
        '--json',
      ], { from: 'user' });

      const parsed = JSON.parse(stdout.trim()) as { envelopes?: Array<{ id: string; state: string }> };
      const states = parsed.envelopes?.map((e) => e.state) ?? [];
      const ok = observedShared === true && longest < SLOW_MS && states.length === 2 && states.every((s) => s !== 'refused');
      ctx.recorder.event('corefix.50269.1', { observedShared, longest: Math.round(longest), states });
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ observedShared, longest: Math.round(longest), states, slowMs: SLOW_MS }) };
    } finally {
      process.stdout.write = origWrite;
      pulsing = false;
      if (pulseTimer) clearTimeout(pulseTimer);
      driverSpy.mockRestore();
      decomposeSpy.mockRestore();
      process.exitCode = prevExitCode ?? 0;
      resetElanousConfigDir();
      setTestStateRoot(prevState ?? null);
      if (prevEnvState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevEnvState;
      if (prevEnvConfig === undefined) delete process.env.ELANOUS_CONFIG_DIR; else process.env.ELANOUS_CONFIG_DIR = prevEnvConfig;
      if (prevSimUniverse === undefined) delete process.env.ELANOUS_SIM_UNIVERSE; else process.env.ELANOUS_SIM_UNIVERSE = prevSimUniverse;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
