// A fresh spot goes through the production preparation entry. Only cloud and SSH are synthetic.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { ReadyResult } from '../../../kit/spot-ready/index.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { recoverMachines } from '../../../res-graphs/machine-recovery.js';
import { join } from 'node:path';
import { liveRealWork } from '../../../res-graphs/machine-prepare.js';
import { notePreparation, preparations, stuckKinds } from '../../../res-graphs/stuck-preparation.js';
import { editFactsPolicy, emptyFleet, nodePrepare, saveFleet, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  return r.stdout.trim();
};

export const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W2-REST-U1',
  title: 'A fresh spot retries thinking and completes its preparation',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = join(root, 'fresh-home'), seed = join(root, 'seed'), hq = join(root, 'hq.git');
    const repo = join(home, 'repo.git');
    mkdirSync(home, { recursive: true }); mkdirSync(seed, { recursive: true });
    git(seed, 'init', '-q', '-b', 'main');
    git(seed, 'config', 'user.name', 'sim'); git(seed, 'config', 'user.email', 'sim@localhost');
    writeFileSync(join(seed, 'source.txt'), 'synthetic source\n');
    git(seed, 'add', 'source.txt'); git(seed, 'commit', '-qm', 'seed');
    git(root, 'clone', '-q', '--bare', seed, hq);
    git(root, 'init', '-q', '--bare', '-b', 'master', repo);
    git(root, '--git-dir=' + repo, 'fetch', '-q', hq, 'refs/heads/main:refs/heads/main');
    git(root, '--git-dir=' + repo, 'config', 'user.name', 'fresh');
    git(root, '--git-dir=' + repo, 'config', 'user.email', 'fresh@localhost');
    const before = git(root, '--git-dir=' + hq, 'cat-file', '--batch-check', '--batch-all-objects').split('\n').filter(x => x.includes(' commit ')).length;
    let keyLeases = 0;
    const noKey = async () => { keyLeases++; return { ok: false, detail: 'unexpected key lease' }; };
    const relay = { hqUrl: () => ({ url: 'http://192.0.2.1:1234', why: 'synthetic' }),
      writeUrl: async () => ({ ok: true, detail: 'synthetic' }), renew: async () => ({ ok: true, detail: 'synthetic' }),
      status: async () => ({ ok: true, detail: 'synthetic' }) };
    const w = spotWorld(root, { lease: noKey, relay });
    try {
      const base = w.deps(), offer = base.policy.offers.find(o => o.market === 'spot')!, host = 'fresh-spot';
      let brainQueries = 0, thinkCalls = 0;
      const scripts: string[] = [];
      const work = liveRealWork({ hqRepo: () => hq, repoDir: '$HOME/repo.git', timeoutMs: 20_000, // 출처: existing commit proof GOAL-SPOT-STUCK-COMMIT-UNKNOWN-DD0E44-PROOF
        brain: () => ++brainQueries === 1 ? null : 'synthetic-brain',
        ssh: async (_, script) => {
          scripts.push(script);
          if (script.includes('eln brain relay try')) {
            thinkCalls++;
            return { status: 0, stdout: '{"ok":true}\n', stderr: '', startMs: 0, endMs: 0 };
          }
          const r = spawnSync('bash', ['-s'], { input: script, encoding: 'utf8', env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } });
          return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 };
        },
      });
      const d: SpotDeps = { ...base, policy: { ...base.policy, onboard: { ...base.policy.onboard, againS: 0 } }, tryWork: work };
      const at = d.now.toISOString();
      const proofs = join(w.root, 'spot-workers', d.policy.onboard.hand!.proofDir);
      mkdirSync(proofs, { recursive: true });
      writeFileSync(join(proofs, `${offer.imageFamily.replace(/[^A-Za-z0-9._-]/g, '-')}.json`), JSON.stringify({ imageFamily: offer.imageFamily, host: 'earlier', batch: 'prior', at, envelopes: [] }));
      w.cloud[host] = { state: 'running' };
      saveFleet(d, { ...emptyFleet(), workers: [{ ...offer, offerId: offer.id, host, instanceId: 'i-fresh', publicIp: null, tailnetIp: '100.64.0.9', hourlyUsd: offer.maxHourlyUsd, state: 'onboarding', launchedAt: at, stateAt: at }] });
      const stops = join(root, 'earlier-stops'); mkdirSync(stops, { recursive: true });
      for (const prior of ['earlier-1', 'earlier-2']) notePreparation(stops, { host: prior, kind: 'synthetic-image', prep: 'v1', at,
        exit: 'limited', gaveUp: [{ step: 'think', code: 'no-answer', why: 'relay timed out' }] });
      const stuck = stuckKinds(preparations(stops));
      if (stuck.length !== 1 || stuck[0]?.step !== 'think' || stuck[0]?.code !== 'no-answer') return simWorldFailure('earlier matching think failures were not detected');
      const result = await nodePrepare(d, 5);
      const worker = w.fleet().workers.find(x => x.host === host);
      const ready = w.events().filter(e => e.kind === 'spot-ready' && e.host === host).at(-1) as (ReadyResult & { exit: 'ready' | 'limited' | 'lost' | 'later' }) | undefined;
      const count = git(root, '--git-dir=' + hq, 'cat-file', '--batch-check', '--batch-all-objects').split('\n').filter(x => x.includes(' commit ')).length;
      const leftovers = git(root, '--git-dir=' + repo, 'for-each-ref', 'refs/elanous');
      ctx.recorder.event('fresh-recovery', { result, worker, ready, brainQueries, thinkCalls, count, before, leftovers });
      if (result.outcome !== 'ok' || worker?.state !== 'ready' || !worker.roles?.includes('hand') || ready?.exit !== 'ready') return simWorldFailure('fresh spot did not finish preparation', JSON.stringify({ result, worker, ready }));
      const repairedThink = ready.repaired?.find(r => r.step === 'think' && r.code === 'no-brain');
      if (brainQueries !== 2 || thinkCalls !== 1 || !repairedThink || ready.gaveUp?.length !== 0) return simWorldFailure('think did not recover and answer', JSON.stringify({ brainQueries, thinkCalls, ready }));
      const graphDir = join(w.root, 'graph-runs', 'spot-ready');
      const graphFiles = readdirSync(graphDir).filter(f => f.endsWith('.json'));
      if (graphFiles.length !== 1) return simWorldFailure('recovered spot-ready run missing or ambiguous');
      const graph = JSON.parse(readFileSync(join(graphDir, graphFiles[0]!), 'utf8')) as { nodes: Array<{ nodeId: string; output?: string }> };
      const thinking = graph.nodes.filter(n => n.nodeId === repairedThink.step).map(n => JSON.parse(n.output ?? '{}').outcome);
      ctx.recorder.event('think-retry', { outcomes: thinking });
      if (JSON.stringify(thinking) !== JSON.stringify(['repair', 'ok'])) return simWorldFailure('recovered think must retry then pass', JSON.stringify(thinking));
      notePreparation(stops, { host, kind: 'synthetic-image', prep: 'v1', at, exit: ready.exit, gaveUp: ready.gaveUp });
      if (stuckKinds(preparations(stops)).length !== 0) return simWorldFailure('a successful preparation did not clear the earlier stuck kind');
      if (count !== before + 1 || leftovers !== '') return simWorldFailure('existing commit proof regressed', JSON.stringify({ count, before, leftovers }));
      if (existsSync(join(home, '.npmrc')) || existsSync(join(home, '.git-credentials')) || existsSync(join(home, '.ssh'))) return simWorldFailure('fresh machine gained a login or key file');
      // A previous verify failure must be closed, not clean up the newly prepared live spot.
      const ledger = join(w.root, 'machine-lifecycle', 'ledger.jsonl');
      mkdirSync(join(w.root, 'machine-lifecycle'), { recursive: true });
      writeFileSync(ledger, JSON.stringify({ at, actor: 'GUARDIAN', old: 'old-spot', fresh: host, reason: 'verify', step: 'autopsy', outcome: 'ok', fault: 'verify' }) + '\n');
      const fact = { host, roles: worker.roles, hq: false, state: 'active', registryHealth: w.health[host], readiness: { verdict: 'ready', at, failed: [] } } as unknown as HostFact;
      const plan: { host: string; reason: string; failures: number; action: string }[] = [], failed: string[] = [];
      const pending = await recoverMachines(w.root, d, () => [fact], [], false, plan, failed);
      const again = await recoverMachines(w.root, d, () => [fact], [], false, plan, failed);
      const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      if (plan.length !== 0 || failed.length !== 0 || pending.has(host) || again.has(host) || rows.length !== 2 || rows[1]?.step !== 'live' || rows[1]?.fresh !== host || rows[1]?.fault !== '') return simWorldFailure('recovery did not close exactly once without cleanup', JSON.stringify({ plan, failed, rows }));
      // A failed, already joined replacement takes the real salvage and onboarding path.
      const recRoot = join(root, 'recovery'), policyFile = join(recRoot, 'facts.json');
      mkdirSync(recRoot, { recursive: true });
      const world = spotWorld(recRoot, {
        now: d.now, worldLedgerPath: resourceLedgerPath(recRoot), placedBatches: () => ({}),
        lease: noKey, relay,
      });
      try {
        const rd = world.deps(), recHost = 'rec-fresh';
        rd.deskJobs = () => []; rd.tryWork = work;
        rd.onboardSafety = { sourceTree: rd.onboardSafety!.sourceTree };
        rd.facts.register = (name, row) => editFactsPolicy(policyFile, rows => { rows[name] = row; });
        const ms = Date.now(), epoch = Math.floor(ms / 1000), { maxPatchLag, mirrorMaxMainAgeS } = loadReadinessContract();
        rd.readiness = { policyFile, tipEpoch: epoch, role: { hqVersion: '0.4.32', maxPatchLag, mirrorMaxMainAgeS, main: null },
          ssh: async () => ({ status: 0, startMs: ms, endMs: ms, stderr: '', stdout: [
            'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok',
            'gh=ok', 'codex=ok', 'eln_version=0.4.32', 'repo=/work', 'modules=/work', 'native=ok',
            'disk_free_kb=209715200', 'mem_total_kb=33554432', 'root_free_kb=209715200', 'data_disk=ok',
            'tailnet_name=ok', 'tailnet_addrs=192.0.2.1', 'remote_peer=ok', 'gate_mirror=ok', 'pty_spawn=ok',
            'gate_runtime=ok', 'work_tree=true', 'origin_url=https://example.invalid/sim.git', 'git_name=sim',
            'git_email=sim@example.invalid', 'gate_mirror_main=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            'gate_mirror_main_epoch=1000', 'gate_mirror_now=1001', 'epoch=' + epoch, 'head_epoch=' + epoch,
          ].join('\n') }) };
        const hosts = () => resourceFacts({ ledgerPath: rd.worldLedgerPath!, policyFile, fresh: true }).hosts;
        await setOpsValue({ key: 'machine-lifecycle.yaml#recovery_min', value: 1, by: 'GUARDIAN', why: 'Sim' }, { stateRoot: recRoot });
        const recOffer = rd.policy.replaceOffers.find(o => o.market === 'on-demand')!;
        const proofDir = join(rd.root, 'spot-workers', rd.policy.onboard.hand!.proofDir);
        mkdirSync(proofDir, { recursive: true });
        writeFileSync(join(proofDir, `${recOffer.imageFamily.replace(/[^A-Za-z0-9._-]/g, '-')}.json`), JSON.stringify({ imageFamily: recOffer.imageFamily, host: recHost, batch: 'prior', at, envelopes: [] }));
        saveFleet(rd, { ...emptyFleet(), workers: [{ ...recOffer, offerId: recOffer.id, host: recHost, instanceId: 'i-rec', publicIp: null,
          tailnetIp: '192.0.2.1', hourlyUsd: recOffer.maxHourlyUsd, state: 'failed', launchedAt: at, stateAt: at, roles: ['hand'] }] });
        mkdirSync(join(recRoot, 'machine-lifecycle'), { recursive: true });
        writeFileSync(join(recRoot, 'machine-lifecycle', 'ledger.jsonl'), JSON.stringify({ at, step: 'autopsy', fault: 'verify', old: 'original', fresh: recHost }) + '\n');
        const recPlan: typeof plan = [], recFailed: string[] = [], reasons: string[] = [], thinksBefore = thinkCalls;
        await recoverMachines(recRoot, rd, hosts, [], false, recPlan, recFailed, reasons);
        const recovered = world.fleet().workers.find(row => row.host === recHost);
        if (recPlan.length !== 1 || recPlan[0]?.action !== 'salvage' || recFailed.length !== 0 || recovered?.state !== 'ready' || thinkCalls !== thinksBefore + 1)
          return simWorldFailure('failed replacement was not salvaged through think', JSON.stringify({ recPlan, recFailed, recovered, reasons, thinkCalls, thinksBefore }));
        if (keyLeases !== 0 || scripts.some(s => /ssh-keygen|nc\s+-l|ufw\s+allow|iptables/.test(s)) || ['.claude', '.codex', '.gemini', '.ssh', '.config/gcloud', '.aws', '.elanous/auth.json'].some(p => existsSync(join(home, p))))
          return simWorldFailure('preparation or recovery created login/key state or ran a port command');
      } finally { world.restoreEnv(); }
      return { ok: true };
    } finally { w.restoreEnv(); }
  },
}];

import { simWorldScenarios as baseScenarios } from './spot-stuck-think-no-answer-dd0e44-rest-w2-rest-u1.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-61740-PROOF',
    title: 'PR #61740 repaired fresh spot preparation and recovery proof',
    async run(ctx) {
      return baseScenarios[0]!.run(ctx);
    },
  },
];
