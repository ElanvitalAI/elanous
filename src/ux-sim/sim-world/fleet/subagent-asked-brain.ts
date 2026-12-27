// SUBAGENT-ASKED-BRAIN: goals of one batch ask for different subscriptions. Each body is handed the provider its goal asked for; a brain that
// provider cannot run is refused. Real: runFleetBatch, the subagent driver, the live body options, the runner's model rule, git worktrees.
// Synthetic: the model's words (a test universe answers every call itself, so the scene reads the provider and model handed to the runner).
import { addLocalOrigin } from './local-origin.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveBrain } from '../../../kit/brain-supply/live.js';
import { resolveAgentModel } from '../../../agent/runner.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver, liveCapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

const brain = (route: string) => { const b = resolveBrain(route); if (!b) throw new Error(`no route ${route}`); return b.model; };
const GROK = brain('grok'), TERRA = brain('terra');
const ASKED = {
  grok: { ELANOUS_LLM_MODEL: GROK, ELANOUS_LLM_PROVIDER: 'grok' },
  codex: { ELANOUS_LLM_MODEL: TERRA, ELANOUS_LLM_PROVIDER: 'openai-codex' },
  bare: { ELANOUS_LLM_MODEL: GROK },
  // The HQ relay names itself in the model reference, so no provider is pinned over it.
  relay: { ELANOUS_LLM_MODEL: 'hq:grok', ELANOUS_BRAIN_RELAY_URL: 'http://127.0.0.1:9/relay' },
  // The pin of a real host also names the provider of its fallback brain (12-22, aws9): the relay still thinks.
  pinned: { ELANOUS_LLM_MODEL: 'hq:agy', ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_BRAIN_RELAY_URL: 'http://127.0.0.1:9/relay' },
  wrong: { ELANOUS_LLM_MODEL: GROK, ELANOUS_LLM_PROVIDER: 'openai-codex' },
} as const;

export async function askedBrainScene(root: string, level: 'L0' | 'L2b') {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'part'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
  addLocalOrigin(repo, root);
  const base = git('rev-parse', 'HEAD').toString().trim();
  const calls = new Set<string>(), rounds = new Set<number | undefined>(), live = await liveCapsuleAgentOptions();
  const store = new WorkerRegistryStore(':memory:');
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => {
      const options = live(body), provider = options.provider?.name;
      // What the runner will do with these options, by its own rule: an incompatible model is dropped and the host's provider answers.
      const kept = resolveAgentModel(options.definition.model, provider ? { currentProviderName: () => provider } : { currentProviderName: () => 'openai-codex' }).model;
      rounds.add(options.maxTurns); calls.add(`${/GOAL-(\w+)/u.exec(body.goal)?.[1]} ${provider} ${kept}`); return options;
    }, { ...realChildHarnessHost, prExists: () => true },
      { env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined }, rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'asked', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: Object.entries(ASKED).map(([id, brainEnv]) => ({ id, goal: `GOAL-${id}: answer.`, isolationLevel: level, isolationTags: [level === 'L2b' ? 'verb:make' : 'kind:doc'], files: [id], brainEnv })),
      kind: 'subagent', params: { repo, workdir, base }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }, policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(5) });
    const wrong = result.envelopes.find(e => e.id === 'wrong')!;
    return { all: result.envelopes.map(e => `${e.id} ${e.state} ${e.summary}`.slice(0, 260)), calls: [...calls].sort(), rounds: [...rounds], wrong: `${wrong.state} ${wrong.summary}` };
  } finally { store.close(); setTestStateRoot(previous ?? null); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = (['L0', 'L2b'] as const).map(level => ({
  id: `SUBAGENT-ASKED-BRAIN-${level.toUpperCase()}`, title: `Each ${level} subagent of one batch thinks with the brain its goal asked for, or is refused`,
  async run(ctx) {
    const got = await askedBrainScene(ctx.universeRoot, level);
    const ok = got.calls.join() === `bare grok ${GROK},codex openai-codex ${TERRA},grok grok ${GROK},pinned undefined hq:agy,relay undefined hq:grok` && !got.wrong.startsWith('done') && got.wrong.includes('cannot run on openai-codex');
    // The policy's tool rounds, not the small chat budget of the model family.
    if (got.rounds.join() !== '200') return { ok: false as const, reason: 'a body did not get the policy tool rounds', diff: String(got.rounds) };
    return ok ? { ok: true as const } : { ok: false as const, reason: 'a goal ran on a brain it did not ask for', diff: JSON.stringify(got) };
  },
}));
