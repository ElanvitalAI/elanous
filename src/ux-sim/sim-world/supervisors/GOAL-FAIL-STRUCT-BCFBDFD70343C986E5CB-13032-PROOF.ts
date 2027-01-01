import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { changedSince, securityResultRefusal } from '../../../worker/capsule-security-result.js';
import { exerciseLargeListing } from './goal-case-repair-bcfbdfd7-13032-1-proof.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function exercise(ctx: SimWorldScenarioContext, path: string, ship: boolean) {
  const root = join(ctx.universeRoot, `${ship ? 'ship' : 'pr'}-${path.startsWith('src/auth/') ? 'security' : 'ordinary'}`);
  const repo = join(root, 'repo'), snapshot = join(root, 'snapshot'), stateRoot = join(root, 'state');
  mkdirSync(join(repo, 'src/auth'), { recursive: true });
  mkdirSync(join(snapshot, 'src/auth'), { recursive: true });
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  for (const dir of [repo, snapshot]) {
    writeFileSync(join(dir, 'src/auth/login.ts'), 'before\n');
    writeFileSync(join(dir, 'ordinary.txt'), 'before\n');
  }
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  const remote = join(root, 'remote.git');
  git(repo, ['init', '-q', '--bare', remote]);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-qu', 'origin', 'main']);
  const previous = getTestStateRoot();
  setTestStateRoot(stateRoot);
  const keys = ['ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL', 'ELANOUS_TEST_FAKE_LLM_RESPONSE', 'ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES', 'ELANOUS_TEST_FAKE_LLM_SCRIPT', 'ELANOUS_UNIVERSE_HEAD_SHA'] as const;
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.ELANOUS_LLM_MODE = 'fake';
  process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: 'Update', name: 'Write', args: {} });
  process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'Updated.';
  delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES;
  delete process.env.ELANOUS_TEST_FAKE_LLM_SCRIPT;
  delete process.env.ELANOUS_UNIVERSE_HEAD_SHA;
  const store = new WorkerRegistryStore(':memory:');
  const pushes: string[] = [], prs: string[] = [];
  const host: ChildHarnessHost = {
    git(cwd, args) { if (args[0] === 'push') pushes.push(args.join(' ')); return git(cwd, args); },
    start() { throw Error('unexpected child harness'); }, rssBytes: () => null, prExists: () => true,
    openDraftPr(_cwd, pr) { prs.push(pr.head); return 'https://example.invalid/pull/1'; },
  };
  try {
    const policy = { env: 'SIM_SHIP', value: 'yes', from: 'graph', runtime: 'graph', branchPrefix: 'sim/' };
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => ({
      definition: { name: 'security-proof', tools: ['Write'], systemPrompt: 'Update the file.', omitInheritedContext: true },
      provider: testFakeLlmProvider,
      tools: [{ name: 'Write', description: 'Write file', parameters: { type: 'object', properties: {} } }],
      dispatchTool: async () => buildCliAgentTools(undefined, undefined, body.cwd, undefined, body.overlay).dispatch('Write', { file_path: path, content: 'after\n', overwrite: true }),
    }), host, { rulesGatePolicy: null, afterDone: null, spotCheckpointPolicy: null, shipToHqPolicy: policy, env: ship ? { SIM_SHIP: 'yes' } : {} },
    { acquireSnapshot: async () => ({ root: snapshot, release() {} }) });
    const fleet = createWorkerFleet({ store, drivers: [driver] });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'security-proof', repo }), universe: 'sim', stateRoot, configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: [{ id: 'security-proof', goal: `Update ${path}`, files: [path] }], kind: 'subagent',
      params: { repo, workdir, isolationTags: ['verb:make'], isolationLevel: 'L2a' }, owner: 'sim', fleet,
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    const envelope = result.envelopes[0];
    assert.ok(envelope, 'fleet must return an envelope');
    ctx.recorder.event('security-proof', { path, ship, state: envelope.state, summary: envelope.summary, pushes, prs });
    return { envelope, pushes, prs };
  } finally {
    store.close();
    setTestStateRoot(previous ?? null);
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-BCFBDFD70343C986E5CB-13032-PROOF',
  title: 'Security changes cannot leave an L2a capsule',
  async run(ctx) {
    for (const ship of [true, false]) {
      const denied = await exercise(ctx, 'src/auth/login.ts', ship);
      assert.equal(denied.envelope.state, 'failed');
      assert.match(denied.envelope.summary, /workspace-requires-child-harness: subagent result not exported, security files changed: auth:src\/auth\/login\.ts/);
      assert.equal(denied.envelope.summary.includes('CAPSULE_SHIP'), false);
      assert.deepEqual(denied.pushes, []);
      assert.deepEqual(denied.prs, []);
    }
    const ordinary = await exercise(ctx, 'ordinary.txt', true);
    assert.equal(ordinary.envelope.state, 'done');
    assert.match(ordinary.envelope.summary, /CAPSULE_SHIP/);
    assert.deepEqual(ordinary.pushes, []);
    assert.deepEqual(ordinary.prs, []);
    const publication = await exercise(ctx, 'ordinary.txt', false);
    assert.equal(publication.envelope.state, 'done');
    assert.equal(publication.pushes.length, 1);
    assert.equal(publication.prs.length, 1);
    await largeListingScenarios[0]!.run(ctx);
    return { ok: true };
  },
}];
const largeListingScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-BCFBDFD70343C986E5CB-13032-PROOF',
  title: 'The shipping security gate classifies a complete large Git listing',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'shipping-large-safe');
    mkdirSync(repo, { recursive: true });
    const git = (args: string[], input?: string) => execFileSync('git', args, {
      cwd: repo, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' },
    }).trim();
    git(['init', '-q']);
    git(['commit', '-q', '--allow-empty', '-m', 'base']);
    const base = git(['rev-parse', 'HEAD']);
    const blob = git(['hash-object', '-w', '--stdin'], 'contents');
    const paths = Array.from({ length: 9000 }, (_, i) => `src/example/${String(i).padStart(5, '0')}-${'x'.repeat(120)}.ts`);
    git(['update-index', '-z', '--index-info'], paths.map(path => `100644 ${blob}\t${path}\0`).join(''));
    git(['commit', '-q', '-m', 'safe changes']);
    assert.equal(securityResultRefusal(repo, base, 'HEAD', { commitOnly: true }), null, 'a large non-security change must not be refused');
    const listed = changedSince(repo, base, 'HEAD', true);
    assert.equal(listed.length, 9000);
    assert.equal(listed[0], `src/example/00000-${'x'.repeat(120)}.ts`);
    assert.equal(listed[8999], `src/example/08999-${'x'.repeat(120)}.ts`);
    // Also exercise the landed security classification, error cases and disabling mutation.
    exerciseLargeListing(ctx.universeRoot);
    ctx.recorder.event('shipping-security.large-listing', {
      paths: 9000,
      incompleteListing: 'refused',
      missingBase: 'refused',
      emptyDiff: 'accepted',
      disabledBufferFix: 'ENOBUFS',
    });
    return { ok: true };
  },
}];
