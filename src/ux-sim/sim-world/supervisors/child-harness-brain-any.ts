// Synthetic host leases and provider failures; real implement entry and child CLI boot.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SpawnSyncOptions } from 'node:child_process';
import { loadLlmCatalog } from '../../../kit/resource-facts/llm-catalog.js';
import { issueBrainReceipt, loadSupplyContract } from '../../../kit/brain-supply/index.js';
import { resolveBrain, seedBrainEnv } from '../../../kit/brain-supply/live.js';
import { providerEnvKey } from '../../../llm/provider-credentials.js';
import { staticLeaseMetaPath, STATIC_LEASE_COPY_FORMAT } from '../../../secret/static-lease-consumer.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const core = 'GOAL-CHILD-HARNESS-BRAIN-ANY-PROOF';
const ids = [core, `${core}-QUOTA`, `${core}-LEASE-RENEWAL`];
function check(ok: unknown, why: string): asserts ok { if (!ok) throw Error(why); }
function apiBrains() {
  return loadLlmCatalog().models.flatMap(m => m.routes)
    // Grok's subscription credential and Codex OAuth have their own existing probes.
    .filter(r => r.channel === 'api' && r.provider !== 'grok' && r.provider !== 'openai-codex' && providerEnvKey(r.provider))
    .map(r => resolveBrain(r.name)!).filter(Boolean);
}
function lease(provider: string, expired = false) {
  const key = providerEnvKey(provider)!;
  const cacheName = key.toLowerCase();
  const home = process.env.HOME!;
  const { prodInstanceRoot } = require('../../../instance/resolve.js') as typeof import('../../../instance/resolve.js');
  const copyPath = join(home, '.cache', cacheName);
  const metaPath = staticLeaseMetaPath(prodInstanceRoot(home), cacheName);
  mkdirSync(dirname(copyPath), { recursive: true });
  mkdirSync(dirname(metaPath), { recursive: true });
  writeFileSync(copyPath, 'synthetic-host-lease', { mode: 0o600 });
  writeFileSync(metaPath, JSON.stringify({ format: STATIC_LEASE_COPY_FORMAT, leaseId: 'fixture-lease', kind: 'static',
    id: provider, cacheName, target: 'host:fixture', issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + (expired ? -60_000 : 600_000)).toISOString(), copyPath }), { mode: 0o600 });
}

async function childProbe() {
  const { applyCliUniverseFlags } = await import('../../../cli/universe-flags.js');
  const { keyFromCacheOrEnv } = await import('../../../config.js');
  applyCliUniverseFlags();
  check(process.env.ELANOUS_LLM_MODE !== 'fake', 'implement child was forced to test-fake-llm');
  const provider = process.env.ELANOUS_LLM_PROVIDER;
  check(provider && process.env.ELANOUS_LLM_MODEL, 'child lost provider/model');
  const key = providerEnvKey(provider)!;
  check(!process.env[key], 'secret leaked through child env');
  check(keyFromCacheOrEnv(key) === 'synthetic-host-lease', 'child did not consume host key lease');
  const { getUserConfig } = await import('../../../user-config.js');
  const config = getUserConfig();
  check(config.llm.provider === provider && config.llm.model === process.env.ELANOUS_LLM_MODEL,
    'effective config lost selected provider/model');
  console.log('BRAIN_READY');
}

async function scene(id: string) {
  const { debug } = await import('../../../debug/log.js');
  debug.setFileEnabled(false);
  const { setElanousConfigDir } = await import('../../../elanous-config-dir.js');
  const { _resetKeyCacheForTests } = await import('../../../config.js');
  const { capsuleProvenance } = await import('../../../worker/fleet-capsule-brain.js');
  const { defaultSeams } = await import('../../../self-implement/seams.js');
  const root = join(process.env.HOME!, 'body', '.elanous-test');
  mkdirSync(root, { recursive: true });
  setElanousConfigDir(root);
  Object.assign(process.env, { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit',
    ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness' });
  const brains = apiBrains();
  check(brains.length > 0, 'catalog has no API brains');
  let selected = brains;
  if (id.endsWith('-QUOTA')) {
    const all = loadLlmCatalog().models.flatMap(m => m.routes).map(r => resolveBrain(r.name)!).filter(Boolean);
    const api = brains.find(b => b.billing === 'subscription')!;
    const others = all.filter((b, i) => b.billing === 'subscription' && b.model !== api.model
      && all.findIndex(other => other.provider === b.provider && other.model === b.model) === i);
    const ladder = [others[0]!, api, others[1]!];
    check(ladder.length === 3, 'three catalog subscription brains required');
    const contract = loadSupplyContract();
    const result = await issueBrainReceipt({ who: 'fixture', what: id, shape: contract.defaultShape, how_many: 1,
      tierLadder: ladder.map(b => b.name) }, contract, {
      resolve: resolveBrain, seed: seedBrainEnv, now: Date.now,
      ping: async b => b.name === ladder[0]!.name ? { ok: false, toolCalls: 0, reason: 'quota exhausted' }
        : { ok: true, toolCalls: 1 },
    });
    check(result.ok, 'quota did not fall to next policy brain');
    check(result.receipt.brain.name === ladder[1]!.name && result.receipt.attempts.length === 2
      && result.receipt.attempts[0]!.reason === 'quota exhausted', 'receipt lost quota fallback');
    check(!JSON.stringify(result.receipt).includes('synthetic-host-lease'), 'receipt leaked key');
    selected = [result.receipt.brain];
  }
  if (id.endsWith('-LEASE-RENEWAL')) selected = [brains[0]!];
  for (const brain of selected) {
    Object.assign(process.env, seedBrainEnv(brain));
    _resetKeyCacheForTests();
    if (id.endsWith('-LEASE-RENEWAL')) {
      lease(brain.provider!, true);
      let expired = false;
      try { capsuleProvenance({ stage: 'implement', env: process.env, configDir: root, stateDir: root }); }
      catch (error) { expired = (error as { code?: string }).code === 'ELANOUS_STATIC_LEASE_EXPIRED'; }
      check(expired, 'expired lease was not refused');
      _resetKeyCacheForTests();
    }
    lease(brain.provider!);
    // Fake/sim never becomes live, even with a valid selected brain and host lease.
    check(!capsuleProvenance({ stage: 'boot', configDir: root, env: { ...process.env,
      ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_SIM_UNIVERSE: '1' } }), 'sim escaped isolation');
    let launches = 0;
    const seams = defaultSeams({ configDir: root, stateDir: root, ptyAvailable: () => false,
      spawnSync: ((_cmd: string, argv: string[], options: SpawnSyncOptions) => {
        const env = options.env!;
        check(env.ELANOUS_STATE_DIR_SOURCE === 'derived', `${brain.name}: implement lost provenance`);
        check(env.ELANOUS_LLM_PROVIDER === brain.provider && env.ELANOUS_LLM_MODEL === brain.model,
          `${brain.name}: implement lost brain`);
        // Preserve the actual implement environment and root; substitute only the child workload.
        const probe = Bun.spawnSync([process.execPath, import.meta.path, 'probe', '--config-dir', root], {
          env, cwd: options.cwd as string,
        });
        check(probe.exitCode === 0 && probe.stdout.toString().includes('BRAIN_READY'),
          `${brain.name}: child boot failed: ${probe.stderr.toString()}`);
        check(argv.includes('--implement'), 'wrong implementation entry');
        launches++;
        return { status: 0, stdout: 'GOAL-COMPLETE', stderr: '' };
      }) as unknown as NonNullable<Parameters<typeof defaultSeams>[0]>['spawnSync'],
    });
    await seams.implement({ cwd: dirname(root), feature: 'Synthetic brain propagation', runId: id });
    check(launches === 1, `${brain.name}: implementing child never launched`);
  }
}

export async function runBrainScene(id: string): Promise<SimWorldScenarioOutcome> {
  const home = mkdtempSync(join(tmpdir(), 'child-brain-any-'));
  try {
    const child = Bun.spawn([process.execPath, import.meta.path, id], {
      env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, NODE_ENV: 'production' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    check(exit === 0, out.trim() || err.trim() || 'scene process failed');
    return { ok: true };
  } catch (error) { return { ok: false, diff: String(error) }; }
  finally { rmSync(home, { recursive: true, force: true }); }
}
if (import.meta.main) {
  if (process.argv[2] === 'probe') await childProbe();
  else await scene(process.argv[2]!);
}
export const simWorldScenarios: readonly SimWorldScenario[] = ids.map(id => ({ id,
  title: id.endsWith('-QUOTA') ? 'Quota falls to the next policy brain and reaches the child'
    : id.endsWith('-LEASE-RENEWAL') ? 'An expired host lease is refused; renewal restores the child brain'
      : 'Catalog API brains reach the implementing child with host leases',
  run: () => runBrainScene(id),
}));
