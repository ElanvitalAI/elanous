import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { detectUncommittedWork } from '../../../self-implement/uncommitted-work.js';
import { seams } from '../../../self-implement/test-seams.js';
import { defaultSeams } from '../../../self-implement/seams.js';
import { getPty, onPtyEvent } from '../../../pty-shell/registry.js';
import { getCapturedEnv, setCapturedEnvForTesting } from '../../../shell-env-bootstrap.js';
import { realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';
import { repairWorld } from './FLEET-BATCH-PR-REPAIR-NO-COMMIT.js';

// Each boot owns its argv, config overrides and backend availability cache.
export function bootProof(home: string) {
  const root = join(home, '.elanous-test');
  const cwd = join(import.meta.dir, '../../../..');
  const log = join(home, 'calls.jsonl');
  const boot = (model: string, flags: string[] = [], env: Record<string, string> = {}) => {
    writeFileSync(log, '');
    const run = spawnElanousSync(['llm', '--json', 'MARK:stream', ...flags], {
      cwd, stateDir: root, encoding: 'utf8', timeout: 60_000,
      env: { HOME: home, ELANOUS_CONFIG_DIR: root, PATH: home, ACP_FIXTURE: join(cwd, 'test/fixtures/fake-acp-llm-server.ts'),
        FAKE_ACP_LLM_CALL_LOG: log, FAKE_ACP_LLM_ONESHOT: '1',
        ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
        ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_STATE_DIR: root, ELANOUS_LLM_MODEL: model, ...env } as unknown as NodeJS.ProcessEnv,
    });
    if (run.status !== 0) throw run.error ?? new Error(String(run.stdout) + run.stderr);
    const { provider, reply } = JSON.parse(String(run.stdout)) as { provider: string; reply: string };
    const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const prompts = calls.filter(call => call.method === 'session/prompt');
    return { provider, reply, requests: calls.length, fake: (String(run.stdout) + run.stderr).includes('test-fake-llm'),
      asked: prompts.length === 1 && prompts[0].params.prompt.some((block: { text?: string }) => block.text === 'MARK:stream') };
  };
  for (const profile of Object.values(ACP_LLM_BACKENDS)) {
    writeFileSync(join(home, profile.bin.command),
      `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\n[ "$1" = "-p" ] && exit 0\nexec "${process.execPath}" "$ACP_FIXTURE"\n`, { mode: 0o755 });
  }
  // Claude's bundled adapter and agy's vendor install path (macOS) take precedence over PATH. Pin both to the fixture.
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'config.json'), JSON.stringify({ acp: { binaryPaths: { claude: join(home, ACP_LLM_BACKENDS.claude.bin.command), agy: join(home, ACP_LLM_BACKENDS.agy.bin.command) } } }));
  // the fleet code rung's route (graphs/policies/supply-contracts.yaml ladder head) — read from the catalog, never a literal
  const model = `agy:${catalogRouteModelId('gemini-acp-medium')}`;
  return {
    agy: boot(model), claude: boot('claude:fixture'), unknown: boot('unknown:fixture'),
    test: boot(model, [`--test=${root}`]), testDir: boot(model, ['--test-state-dir', root]),
    sim: boot(model, undefined, { ELANOUS_SIM_UNIVERSE: '1' }),
    uxSim: boot(model, undefined, { ELANOUS_UX_SIM_RUN_ID: 'fixture' }),
    explicit: boot(model, ['--fake-llm']),
    forced: boot(model, undefined, { ELANOUS_TEST_FAKE_LLM: '1' }),
  };
}

// Observe the actual OS process created by the implement PTY transport. A clean
// login-shell snapshot ensures that the capsule env cannot arrive by accident.
export async function capsulePtyEnvProof(home: string) {
  const state = join(home, '.elanous-test');
  const bin = join(home, 'bin');
  const codex = join(home, 'codex');
  for (const dir of [state, bin, codex]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, ACP_LLM_BACKENDS.agy.bin.command), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(codex, 'auth.json'), JSON.stringify({ version: 1, providers: {
    'openai-codex:fixture': { authMode: 'chatgpt', accountUuid: 'fixture-account', tokens: {
      accessToken: 'fixture-access', refreshToken: '', refresh_token: '', expiresAt: Date.now() + 86_400_000,
    } },
  } }));
  const saved = process.env;
  const captured = { ...getCapturedEnv() };
  const path = `${bin}:${process.env.PATH ?? ''}`;
  const keys = ['ELANOUS_HARNESS_ENTRANCE', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE',
    'ELANOUS_LLM_MODEL', 'ELANOUS_LLM_PROVIDER', 'ELANOUS_BRAIN_RELAY_URL', 'ELANOUS_BRAIN_RELAY_FALLBACK_MODEL'];
  const results: Record<string, unknown> = {};
  try {
    for (const [name, model, provider] of [
      ['relay', 'hq:agy', 'auto'], ['acp', 'agy:fixture', 'auto'], ['codex', catalogRouteModelId('terra'), 'openai-codex'],
    ]) {
      process.env = { ...saved, HOME: home, PATH: path, NODE_ENV: 'production', ELANOUS_CONFIG_DIR: state,
        ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_STATE_DIR: state,
        ELANOUS_LLM_MODEL: model, ELANOUS_LLM_PROVIDER: provider,
        ELANOUS_BRAIN_RELAY_URL: 'http://127.0.0.1:1', ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: 'fixture:fallback',
        ...(name === 'codex' ? { ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1', ELANOUS_CODEX_ACCOUNT: 'fixture',
          ELANOUS_CODEX_ACCOUNT_HOME: codex, CODEX_HOME: codex } : {}) };
      for (const key of ['ELANOUS_SIM_UNIVERSE', 'ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM',
        ...(name === 'codex' ? [] : ['ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'CODEX_HOME', 'ELANOUS_CODEX_ACCOUNT'])]) delete process.env[key];
      setCapturedEnvForTesting({ HOME: home, PATH: path, NODE_ENV: 'production',
        ...(name === 'codex' ? { ELANOUS_CODEX_ACCOUNT: 'fixture', ELANOUS_CODEX_ACCOUNT_HOME: codex } : {}) });
      const expected: Record<string, string> = { ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
        ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_LLM_MODEL: model,
        ELANOUS_LLM_PROVIDER: provider, ELANOUS_BRAIN_RELAY_URL: 'http://127.0.0.1:1',
        ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: 'fixture:fallback' };
      let observed: Record<string, string> | undefined, pid = 0, starts = 0;
      const unsubscribe = onPtyEvent(event => {
        if (event.type !== 'spawned') return;
        const child = getPty(event.id);
        if (!child || child.kind !== 'self') return;
        starts++;
        pid = child.pid;
        try {
          observed = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean)
            .map(entry => { const at = entry.indexOf('='); return [entry.slice(0, at), entry.slice(at + 1)]; })
            .filter(([key]) => keys.includes(key!)));
        } finally {
          // Stop before the child can contact a real model. This observation is
          // about transport, not a claim that the child completed an LLM turn.
          child.kill();
        }
      });
      try {
        await defaultSeams({ configDir: state, stateDir: state, implementMaxWaitSec: 10 })
          .implement({ cwd: home, feature: 'Fixture implement goal', runId: `capsule-pty-${name}` });
      } finally { unsubscribe(); }
      results[name] = { pid, starts, observed };
      if (starts !== 1) throw new Error(`${name} expected one implement PTY, observed ${starts}`);
      for (const key of keys) if (observed?.[key] !== expected[key])
        throw new Error(`${name} child ${key}: expected ${JSON.stringify(expected[key])}, observed ${JSON.stringify(observed?.[key] ?? null)}`);
    }
    return results;
  } finally {
    process.env = saved;
    setCapturedEnvForTesting(captured);
  }
}

function copyProductFileWithOneChange(copyRoot: string, file: string, text: string): string {
  const shipped = resolve(import.meta.dir, '../../../..');
  mkdirSync(copyRoot, { recursive: true });
  for (const name of readdirSync(shipped)) if (name !== 'src') symlinkSync(join(shipped, name), join(copyRoot, name));
  let from = shipped;
  let to = copyRoot;
  const parts = file.split('/');
  for (const [index, part] of parts.entries()) {
    from = join(from, part);
    to = join(to, part);
    if (index < parts.length - 1) {
      mkdirSync(to, { recursive: true });
      for (const name of readdirSync(from)) if (name !== parts[index + 1]) symlinkSync(join(from, name), join(to, name));
    }
  }
  writeFileSync(to, text, { flag: 'wx' });
  return to;
}

// Counterfactual proof: run the shipped PTY entry from a one-file product copy
// with the brain handoff removed. The checkout itself is never mutated.
export async function capsulePtyCounterfactualProof(home: string) {
  const productFile = 'src/self-implement/seams.ts';
  const productPath = join(resolve(import.meta.dir, '../../../..'), productFile);
  const productSource = readFileSync(productPath, 'utf8');
  const anchor = "Object.assign(ptyChildEnv, brainEnv, { ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness' });";
  const mutated = "Object.assign(ptyChildEnv, { ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_LLM_MODEL: 'test-fake-llm', ELANOUS_LLM_PROVIDER: 'test-fake-llm' });";
  if (productSource.split(anchor).length !== 2)
    throw new Error(`counterfactual anchor expected once, observed ${productSource.split(anchor).length - 1}`);
  const copyRoot = join(home, 'product-copy');
  const copied = copyProductFileWithOneChange(copyRoot, productFile, productSource.replace(anchor, mutated));
  const state = join(home, '.elanous-test');
  mkdirSync(state, { recursive: true });
  const seamUrl = pathToFileURL(copied).href;
  const childScript = `
    const { onPtyEvent, getPty } = await import(${JSON.stringify(pathToFileURL(join(copyRoot, 'src/pty-shell/registry.ts')).href)});
    const { setCapturedEnvForTesting } = await import(${JSON.stringify(pathToFileURL(join(copyRoot, 'src/shell-env-bootstrap.ts')).href)});
    const { defaultSeams } = await import(${JSON.stringify(seamUrl)});
    setCapturedEnvForTesting({ HOME: ${JSON.stringify(home)}, PATH: ${JSON.stringify(process.env.PATH ?? '')}, NODE_ENV: 'production' });
    let observed;
    const keys = ['ELANOUS_HARNESS_ENTRANCE', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE',
      'ELANOUS_LLM_MODEL', 'ELANOUS_LLM_PROVIDER', 'ELANOUS_BRAIN_RELAY_URL', 'ELANOUS_BRAIN_RELAY_FALLBACK_MODEL'];
    const unsubscribe = onPtyEvent(event => {
      if (event.type !== 'spawned') return;
      const child = getPty(event.id);
      if (!child || child.kind !== 'self') return;
      observed = Object.fromEntries(require('node:fs').readFileSync('/proc/' + child.pid + '/environ', 'utf8').split('\\0').filter(Boolean)
        .map(entry => { const at = entry.indexOf('='); return [entry.slice(0, at), entry.slice(at + 1)]; })
        .filter(([key]) => keys.includes(key)));
      child.kill();
    });
    try { await defaultSeams({ configDir: ${JSON.stringify(state)}, stateDir: ${JSON.stringify(state)}, implementMaxWaitSec: 10 })
      .implement({ cwd: ${JSON.stringify(home)}, feature: 'Fixture implement goal', runId: 'capsule-pty-counterfactual' }); }
    finally { unsubscribe(); }
    console.log(JSON.stringify(observed ?? null));
  `;
  const child = spawnSync(process.execPath, ['-e', childScript], {
    cwd: copyRoot, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, HOME: home, PATH: process.env.PATH ?? '', NODE_ENV: 'production',
      ELANOUS_CONFIG_DIR: state, ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_STATE_DIR: state,
      ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_LLM_MODEL: 'hq:agy', ELANOUS_LLM_PROVIDER: 'auto',
      ELANOUS_BRAIN_RELAY_URL: 'http://127.0.0.1:1', ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: 'fixture:fallback' },
  });
  const output = `${child.stdout ?? ''}`.trim().split('\\n').at(-1) ?? '';
  let observed: Record<string, string> | null;
  try { observed = JSON.parse(output) as Record<string, string> | null; }
  catch { throw new Error(`counterfactual child returned invalid JSON: ${output}; stderr=${child.stderr ?? ''}`); }
  const expected = { ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_STATE_DIR: state,
    ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_LLM_MODEL: 'hq:agy', ELANOUS_LLM_PROVIDER: 'auto',
    ELANOUS_BRAIN_RELAY_URL: 'http://127.0.0.1:1', ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: 'fixture:fallback' };
  const mutationDetected = !observed || Object.entries(expected).some(([key, value]) => observed?.[key] !== value);
  if (!mutationDetected) throw new Error(`counterfactual did not turn red: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  if (readFileSync(productPath, 'utf8') !== productSource) throw new Error('counterfactual changed the checkout product file');
  return { expected, observed, mutationDetected };
}

export async function commitProof(root: string, fail: boolean) {
  const world = repairWorld(root, [1]);
  let status: unknown;
  let stage: string | undefined;
  let unchanged = false, rejected = false;
  const path = 'src/decide/recipe.test.ts';
  const fixed = 'export const fixed = true;\n', repair = 'export const repaired = true;\n';
  const end = await world.spawn(1, async (repo, head) => {
    mkdirSync(join(repo, 'src/decide'), { recursive: true });
    const git = (...args: string[]) => realChildHarnessHost.git(repo, args).trim();
    writeFileSync(join(repo, path), fixed);
    git('add', path);
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'round zero');
    const previous = git('rev-parse', 'HEAD');
    const result = await runSelfImplement({
      feature: `Implement ${path}`, completion: 'worktree-only', memory: false,
      writeGoalExecutionRecord: () => {}, writeGoalRunRecord: () => {},
      seams: seams({
        createWorktree: async () => ({ path: repo, branch: git('branch', '--show-current'), base: head, resolvedBase: head, invokedHead: head }),
        implement: async () => {
          writeFileSync(join(repo, 'repair.ts'), repair);
          writeFileSync(join(repo, path), fixed);
          const rewrite = detectUncommittedWork(repo);
          if (rewrite.status !== 'changes' || rewrite.trackedChanges.length || !rewrite.untrackedFiles.includes('repair.ts'))
            throw new Error(JSON.stringify({ rewrite }));
          // An identical rewrite alone is clean. Leave an intermediate edit staged,
          // then restore round zero in the worktree. The orchestrator's add clears the index.
          writeFileSync(join(repo, path), 'export const fixed = false;\n');
          if (!fail) {
            git('add', path);
            writeFileSync(join(repo, path), fixed);
          } else {
            // The capsule owns this checkout's hooks dir (#48306 pre-push guard) — the rejecting hook goes where git looks now.
            const hooks = git('rev-parse', '--path-format=absolute', '--git-path', 'hooks');
            mkdirSync(hooks, { recursive: true });
            writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho rejected >&2\nexit 1\n', { mode: 0o755 });
          }
          return { ok: true, summary: 'finished' };
        },
        changedFilesForGateRoute: () => [path], reviewScopeDiff: async () => '',
        writeRunLedger: entry => { if (entry.event === 'finished-child-commit') status = entry.data.status; },
      }),
    });
    unchanged = git('rev-parse', 'HEAD') === previous;
    stage = result.stage;
    rejected = result.detail?.includes('rejected') ?? false;
    return result;
  });
  const remote = world.remoteHead(1);
  const git = (...args: string[]) => realChildHarnessHost.git(join(root, 'repo'), args).trim();
  return { stage, status, unchanged, remoteUnchanged: remote === world.heads.get(1), rejected,
    state: end.state, last: end.last,
    reported: end.last.startsWith(`CHILD_RESULT LAND-REPAIR-1 pr=1 head=${remote.slice(0, 12)} `),
    delivered: world.has(remote, 'repair.ts')
      && git('show', `${remote}:repair.ts`) === repair.trim()
      && git('show', `${remote}:${path}`) === fixed.trim() };
}

export async function spawnProof(root: string) {
  const world = repairWorld(root, [1, 2, 3]);
  const refused = [];
  for (const [pr, state] of [[1, 'CLOSED'], [2, 'MERGED']] as const) {
    world.states.set(pr, state);
    try { await world.spawn(pr, 'repair'); }
    catch (e) { refused.push(e instanceof Error ? e.message : String(e)); }
  }
  const starts = world.starts;
  const end = await world.spawn(3, 'merged');
  return { refused, starts, launched: world.starts - starts,
    stopped: end.reason.includes('#3 is MERGED — not pushed') && world.remoteHead(3) === world.heads.get(3) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-REPAIR-NO-COMMIT-PROOF',
  title: 'Fleet repair preserves live ACP, skips empty commits and refuses closed targets',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'fleet-repair-'));
    try {
      const boot = bootProof(dir);
      ctx.recorder.event('fleet.boot', boot);
      const { agy, claude, ...isolated } = boot;
      if (!agy.asked || agy.fake || agy.provider !== 'acp:agy' || agy.reply !== 'one two three' || claude.provider !== 'acp:claude'
        || Object.values(isolated).some(route => route.provider !== 'test-fake-llm' || route.requests !== 0))
        throw new Error(JSON.stringify({ boot }));
      const capsulePty = await capsulePtyEnvProof(join(dir, 'capsule'));
      ctx.recorder.event('fleet.capsule-pty-env', capsulePty);
      const capsuleCounterfactual = await capsulePtyCounterfactualProof(join(dir, 'counterfactual'));
      ctx.recorder.event('fleet.capsule-pty-env-counterfactual', capsuleCounterfactual);
      const noop = await commitProof(join(dir, 'noop'), false);
      ctx.recorder.event('fleet.unchanged', noop);
      if (noop.stage !== 'worktree-completed' || noop.status !== 'unchanged' || !noop.unchanged || noop.state !== 'done' || !noop.reported || !noop.delivered)
        throw new Error(JSON.stringify({ noop }));
      const failure = await commitProof(join(dir, 'failure'), true);
      ctx.recorder.event('fleet.rejected', failure);
      if (failure.stage !== 'aborted' || failure.status !== 'commit-missing' || !failure.rejected || !failure.remoteUnchanged || failure.delivered)
        throw new Error(JSON.stringify({ failure }));
      const spawn = await spawnProof(join(dir, 'spawn'));
      ctx.recorder.event('fleet.spawn', spawn);
      if (spawn.starts !== 0 || spawn.launched !== 1 || !spawn.stopped
        || spawn.refused[0] !== 'repair target #1 is CLOSED — nothing to repair'
        || spawn.refused[1] !== 'repair target #2 is MERGED — nothing to repair') throw new Error(JSON.stringify({ spawn }));
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
