import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { livePaths, livePorts, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { editFactsPolicy, emptyFleet, loadSpotPolicy, nodeHand, nodeOnboard, retagFactsRow, saveFleet, syncSpotRowTags, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export async function replaySpotGateRam(universe: string) {
  // 12-13 fleet shapes, plus a measured host on each side of the 29 GiB admission boundary.
  const hosts = [
    { host: 'spot-c8g-16', type: 'c8g.2xlarge', ramGiB: 16 },
    { host: 'spot-short-28', type: 'r7g.2xlarge', ramGiB: 28 },
    { host: 'spot-floor-29', type: 'r7g.2xlarge', ramGiB: 29 },
    { host: 'spot-r7g-64', type: 'r7g.2xlarge', ramGiB: 64 },
  ];
  const world = spotWorld(universe, {
    lease: async () => ({ ok: true, detail: 'Fixture lease' }),
    readBatch: () => JSON.stringify({
      plan: { slots: { slots: 2 } },
      envelopes: [{ id: 'RAM-FLOOR-FIXTURE', state: 'done', summary: 'https://example.invalid/pull/777' }],
    }),
  });
  const stateRoot = join(universe, 'train-state');
  const tools = join(universe, 'tools');
  const bin = join(universe, 'bin');
  const policyFile = join(universe, 'world-policy.json');
  const ledgerPath = join(universe, 'world.jsonl');
  const env = {
    RESOURCE_FACTS_POLICY: policyFile, RESOURCE_FACTS_LEDGER: ledgerPath,
    PATH: `${bin}:${process.env.PATH}`,
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    const base = world.deps();
    const policy = loadSpotPolicy();
    const d = {
      ...base, policy, worldLedgerPath: ledgerPath,
      onboardSafety: { sourceTree: base.onboardSafety?.sourceTree },
      res: (step: string, host: string, tag: string) => step === 'detect'
        ? { status: 0, stdout: JSON.stringify({ os: 'linux-ubuntu', cpus: 8, ramGiB: hosts.find(row => row.host === host)?.ramGiB, container: 'docker', wsl: false }), stderr: '' }
        : base.res(step, host, tag),
      facts: {
        ...base.facts,
        register: (host: string, row: Record<string, unknown>) => editFactsPolicy(policyFile, rows => { rows[host] = row; }),
        retag: (host: string, tags: readonly string[], stripGate?: boolean) => retagFactsRow(policyFile, host, tags, stripGate),
      },
    };
    const workers = hosts.map(({ host, type }): SpotWorker => {
      const offer = policy.offers.find(row => row.type === type && row.market === 'spot')!;
      return { host, type, offerId: offer.id, provider: offer.provider, market: offer.market, region: offer.region, zone: offer.zone,
        instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0.2, state: 'onboarding',
        launchedAt: d.now.toISOString(), stateAt: d.now.toISOString() };
    });
    saveFleet(d, { ...emptyFleet(), workers });
    const onboard = await nodeOnboard(d);
    const roles = () => {
      const facts = resourceFacts({ fresh: true });
      return hosts.map(({ host }) => facts.hosts.find(row => row.host === host)?.roles);
    };
    const onboardRoles = roles();

    // Replay the old guardian rows, with gate on every ready Spot and RAM only in the onboarding ledger.
    saveFleet(d, { ...world.fleet(), workers: world.fleet().workers.map(({ ramGiB: _ram, ...row }) => row) });
    editFactsPolicy(policyFile, rows => {
      for (const { host } of hosts) rows[host] = { ...rows[host] as object, roles: ['gate', 'test'] };
    });
    syncSpotRowTags(d);
    const reconciledRoles = roles();
    const handProof = await nodeHand(d, 'hand-proof', 'spot-c8g-16', 'ram-floor-fixture');
    const c8gHandRoles = roles()[0];

    // The local device answers the remote command. The actual train dispatch chooses the host and writes train.jsonl.
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'zsh'), '#!/bin/sh\n[ "${1##*/}" = enqueue-tsc-preflight.sh ] && [ -n "$LAND_TSC_HOSTS" ]\n', { mode: 0o755 });
    const ledgerFile = join(stateRoot, 'land-graph', 'train.jsonl');
    const ports = livePorts(parseLandTrainPolicy(loadLandTrainPolicyFile()), { ...livePaths(), stateRoot, tools, ledgerFile });
    const shards = ports.shards!;
    const spotHosts = new Set(hosts.map(row => row.host));
    const pool = (await shards.pool()).filter(row => spotHosts.has(row.host));
    const results = await Promise.all(pool.map(async row => (await shards.run('tsc', row, 'test-merge', 'test-main', [])).verdict));
    const attempts = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { event: string; shard: string; host: string })
      .filter(row => row.event === 'train.shard-attempt' && row.shard === 'tsc').map(row => row.host).sort();
    return { onboard: onboard.outcome, onboardRoles, reconciledRoles, handProof: handProof.outcome, c8gHandRoles, results, attempts };
  } finally {
    world.restoreEnv();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

export const expectedSpotGateRam: Awaited<ReturnType<typeof replaySpotGateRam>> = {
  onboard: 'ok',
  onboardRoles: [['test'], ['test'], ['gate', 'test'], ['gate', 'test']],
  reconciledRoles: [['test'], ['test'], ['gate', 'test'], ['gate', 'test']],
  handProof: 'ok',
  c8gHandRoles: ['test', 'hand'],
  results: ['green', 'green'],
  attempts: ['spot-floor-29', 'spot-r7g-64'],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-GATE-RAM-FLOOR',
  title: 'Spot onboarding uses the TSC RAM floor plus headroom',
  async run(ctx) {
    const observed = await replaySpotGateRam(ctx.universeRoot);
    ctx.recorder.event('spot-gate-ram-floor', observed);
    return JSON.stringify(observed) === JSON.stringify(expectedSpotGateRam)
      ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expectedSpotGateRam)}, got ${JSON.stringify(observed)}` };
  },
}];
