import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { appendAct, liveHostViews, loadWorldRowsPolicy, readActs } from '../../../kit/res-organs/world-rows-live.js';
import { worldRows } from '../../../kit/res-organs/world-rows.js';
import { calm } from '../../../kit/res-organs/world-scenes.js';
import { eligibility, hostsFor, resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { loadSpotPolicy, runSpotNode, saveFleet, emptyFleet, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PASSED_ALL = [
  'base', 'gate_runtime', 'root_disk', 'data_disk', 'tailnet_name', 'unheld',
  'gate_role', 'gate_mirror', 'pty_spawn', 'impl_role', 'worker_identity',
  'work_tree', 'git_identity', 'eln_version', 'gh', 'codex', 'relay_status',
];

function probeOut(lines: Record<string, string>): string {
  return Object.entries(lines).map(([k, v]) => `${k}=${v}`).join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-SPOT-ONBOARD-HONEST-PROOF',
  title: 'Onboard ok:false withholds hand placement until retry ok:true; missing codex on non-relay withholds hand role',
  async run(ctx) {
    const root = mkdtempSync('/tmp/spot-onboard-honest-');
    const ledger = join(root, 'events.jsonl');
    const nowMs = Date.now();
    const at = new Date(nowMs - 60_000).toISOString();
    const spotHost = 'spot-honest-1';

    recordWorldEvents([{
      event: 'world-actor',
      at,
      by: 'loop:guardian',
      actor: {
        id: `host:${spotHost}`,
        kind: 'host',
        mode: 'owner',
        registered: true,
        host: spotHost,
        owner: 'RES',
        meta: {
          roles: ['gate', 'test', 'hand'],
          tags: ['billing:spot'],
          preemptible: true,
          paid: true,
          paidApproved: true,
          registryHealth: 'ready',
          registryHealthAt: at,
          registryHealthRevision: 1,
        },
      },
    }], ledger);

    liveWriteRows([{
      host: spotHost,
      row: { at, verdict: 'ready', failed: [], passed: PASSED_ALL, probeHealthRevision: 1 },
    }], ledger, new Date(nowMs));

    const oldEnv = {
      ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
      RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER,
      RESOURCE_FACTS_POLICY: process.env.RESOURCE_FACTS_POLICY,
    };

    try {
      process.env.ELANOUS_STATE_DIR = root;
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      process.env.RESOURCE_FACTS_POLICY = join(root, 'no-policy.json');
      resetResourceFactsCache();

      // 1. Inject guardian spot-onboard failure receipt (ok:false)
      appendAct(root, {
        at: new Date(nowMs - 30_000).toISOString(),
        action: 'spot-onboard',
        target: spotHost,
        ok: false,
        line: '[door] #1 agent-mission mirror',
        via: 'auto',
      });

      const factsBefore = resourceFacts({ ledgerPath: ledger, policyFile: join(root, 'no-policy.json'), fresh: true });
      const spotFact = factsBefore.hosts.find(h => h.host === spotHost);
      if (!spotFact) return simWorldFailure('Missing spotHost in resourceFacts', JSON.stringify({ hosts: factsBefore.hosts.map(h => h.host), warnings: factsBefore.warnings, ledger }));

      const handBefore = hostsFor('hand-placement', { facts: factsBefore, capacity: null, nowMs });
      const eligHandBefore = eligibility(spotFact, 'hand-placement', undefined, undefined, nowMs);
      const eligTaBefore = eligibility(spotFact, 'ta-launch', undefined, undefined, nowMs);
      const viewsBefore = liveHostViews(root, null, nowMs);
      const viewBefore = viewsBefore.find(h => h.host === spotHost);
      const rowsBefore = worldRows({ ...calm(), nowMs, hosts: viewsBefore }, loadWorldRowsPolicy());

      if (handBefore.includes(spotHost) || eligHandBefore.ok || eligTaBefore.ok) {
        return simWorldFailure('spot-onboard ok:false was still placed as hand', JSON.stringify({
          handBefore,
          eligHandBefore: eligHandBefore.why,
          eligTaBefore: eligTaBefore.why,
        }));
      }
      if (viewBefore?.onboard?.ok !== false) {
        return simWorldFailure('liveHostViews did not reflect spot-onboard ok:false', JSON.stringify({ viewBefore, handBefore, eligHandBefore: eligHandBefore.why, eligTaBefore: eligTaBefore.why }));
      }
      if (!rowsBefore.choices.some(c => c.action === 'spot-onboard' && c.target === spotHost)) {
        return simWorldFailure('worldRows did not offer spot-onboard retry choice', JSON.stringify(rowsBefore.choices));
      }

      // 2. Retry succeeds and appends ok:true row to guardian ledger
      appendAct(root, {
        at: new Date(nowMs).toISOString(),
        action: 'spot-onboard',
        target: spotHost,
        ok: true,
        line: '[door] ready',
        via: 'auto',
      });

      const handAfter = hostsFor('hand-placement', { facts: resourceFacts({ ledgerPath: ledger, fresh: true }), capacity: null, nowMs });
      const viewAfter = liveHostViews(root, null, nowMs).find(h => h.host === spotHost);
      const onboardActs = readActs(root).acts.filter(a => a.action === 'spot-onboard' && a.target === spotHost);
      if (!handAfter.includes(spotHost) || viewAfter?.onboard?.ok !== true || onboardActs.length !== 2) {
        return simWorldFailure('spot-onboard retry ok:true did not restore hand placement', JSON.stringify({
          handAfter,
          viewAfter,
          onboardActs,
        }));
      }

      // 3. E1: mirror ok, heartbeat ok, codex binary missing on non-relay worker -> hand role withheld
      const spotRoot = join(root, 'spot-e1');
      const e1Ledger = join(spotRoot, 'events.jsonl');
      mkdirSync(dirname(e1Ledger), { recursive: true });
      const policy = loadSpotPolicy();
      const onDemand = policy.offers.find(o => o.market === 'on-demand')!;
      const permHost = 'spot-perm-no-codex';
      const proofDir = join(spotRoot, 'spot-workers', policy.onboard.hand!.proofDir);
      mkdirSync(proofDir, { recursive: true });
      writeFileSync(join(proofDir, `${onDemand.imageFamily.replace(/[^a-z0-9._-]+/giu, '_')}.json`), JSON.stringify({
        imageFamily: onDemand.imageFamily,
        passedAt: at,
        host: permHost,
        batchId: 'b1',
        prs: [1],
      }));
      const worker: SpotWorker = {
        host: permHost,
        provider: onDemand.provider,
        market: onDemand.market,
        offerId: onDemand.id,
        region: onDemand.region,
        zone: onDemand.zone,
        type: onDemand.type,
        hourlyUsd: onDemand.maxHourlyUsd,
        publicIp: '10.0.0.1',
        tailnetIp: '100.64.0.1',
        state: 'onboarding',
        stateAt: at,
        launchedAt: at,
        instanceId: 'i-perm-1',
      };
      saveFleet({ root: spotRoot, now: new Date(nowMs) }, { ...emptyFleet(), workers: [worker] });

      const registeredHosts = new Map<string, { roles: string[]; tags?: string[] }>();
      const e1Deps = {
        root: spotRoot,
        worldLedgerPath: e1Ledger,
        policy,
        now: new Date(nowMs),
        onboard: () => ({
          outcome: 'registered' as const,
          host: permHost,
          detection: { os: 'linux-ubuntu', cpus: 8, ramGiB: 16, container: 'none' as const, wsl: false },
          receipt: { ready: true as const, board: true as const, pregatePool: true as const, catalog: true as const },
          steps: [{ step: 'smoke' as const, rc: 0 as const, tail: 'ok' }],
        }),
        lease: async () => ({ ok: true, detail: 'leased' }),
        relay: async () => ({ status: 0, stdout: JSON.stringify({ ok: true }), stderr: '' }),
        facts: {
          register: (host: string, info: { roles: string[]; tags?: string[]; preemptible?: boolean }) => {
            registeredHosts.set(host, { roles: info.roles, tags: info.tags });
            recordWorldEvents([{
              event: 'world-actor',
              at,
              by: 'loop:spot-workers',
              actor: {
                id: `host:${host}`,
                kind: 'host',
                mode: 'owner',
                registered: true,
                host,
                owner: 'RES',
                meta: {
                  roles: info.roles,
                  tags: info.tags ?? [],
                  preemptible: info.preemptible ?? false,
                  registryHealth: 'ready',
                  registryHealthAt: at,
                  registryHealthRevision: 1,
                },
              },
            }], e1Ledger);
          },
          retire: () => {},
        },
        readiness: {
          policyFile: join(spotRoot, 'no-policy.json'),
          tipEpoch: 1,
          role: { hqVersion: '1.0.0', maxPatchLag: 0 },
          ssh: () => ({
            status: 0,
            startMs: nowMs,
            endMs: nowMs,
            stderr: '',
            stdout: probeOut({
              node: 'v26.0.0',
              tailnet: 'ok',
              bun: '1',
              git: 'git',
              repo: '/r',
              native: 'ok',
              modules: '/r',
              epoch: String(Math.floor(nowMs / 1000)),
              root_free_kb: '209715200',
              data_disk: 'ok',
              remote_peer: 'ok',
              tailnet_name: 'ok',
              gate_mirror: 'ok',
              pty_spawn: 'ok',
              disk_free_kb: '209715200',
              mem_total_kb: '33554432',
              work_tree: 'true',
              git_name: 'w',
              git_email: 'w@x',
              gh: 'ok',
              codex: 'missing',
              eln_version: '1.0.0',
            }),
          }),
        },
      } as unknown as SpotDeps;

      await runSpotNode('onboard', e1Deps);
      const reg = registeredHosts.get(permHost);
      if (!reg || reg.roles.includes('hand')) {
        return simWorldFailure('codex missing on non-relay worker did not withhold hand role', JSON.stringify({ reg }));
      }

      ctx.recorder.event('spot-onboard-honest', {
        handBefore,
        handAfter,
        onboardActs: onboardActs.length,
        permRoles: reg.roles,
      });
      return { ok: true };
    } finally {
      for (const [k, v] of Object.entries(oldEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      resetResourceFactsCache();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
