// GOAL-ONE-49112-PROOF — empty tags array with gate role passes gate_role from sweep to pregate admission
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { liveWriteRows, sweepReadiness, type SweepDeps } from '../../../kit/host-readiness/live.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { eligibility, hostsFor } from '../../../kit/resource-facts/route.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makeHost(host: string, roles: HostFact['roles']): HostFact {
  return {
    host,
    roles,
    tags: [],
    paid: false,
    paidApproved: false,
    hq: false,
    health: 'healthy',
    priority: 1,
    ncpu: 16,
    memAvailGb: 32,
    note: null,
    source: 'ledger',
    state: 'active',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-49112-PROOF',
    title: 'empty tags array with gate role passes gate_role from sweep to pregate admission',
    async run(ctx) {
      const root = ctx.universeRoot;
      const previousState = process.env.ELANOUS_STATE_DIR;
      const previousLedger = process.env.RESOURCE_FACTS_LEDGER;
      try {
        mkdirSync(root, { recursive: true });
        process.env.ELANOUS_STATE_DIR = root;
        const ledger = (process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(root));
        const policy = loadReadinessPolicy();
        const contract = loadReadinessContract();
        let time = Date.parse('2026-12-23T06:00:00Z');
        const now = () => new Date(time);

        const gateHost = makeHost('gate-empty-tags', ['gate']);
        const nonGateHost = makeHost('hand-empty-tags', ['hand']);
        const hosts = [gateHost, nonGateHost];

        recordWorldEvents(
          hosts.map(h => ({
            event: 'world-actor' as const,
            at: now().toISOString(),
            by: 'GUARDIAN',
            actor: {
              id: `host:${h.host}`,
              kind: 'host' as const,
              mode: 'owner' as const,
              registered: true,
              host: h.host,
              meta: {
                roles: [...h.roles],
                tags: [],
                health: 'healthy',
                registryHealth: 'ready',
                registryState: 'active',
                ncpu: 16,
                memAvailGb: 32,
                diskFreeMb: 200_000,
                load1: 0,
                loadAt: now().toISOString(),
              },
            },
          })),
          ledger,
        );

        const repo = join(root, 'source', 'elanous-agent');
        const deps: SweepDeps = {
          hosts,
          policy,
          done: null,
          now,
          role: { hqVersion: '0.4.24', maxPatchLag: 0, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS },
          writeRows: rows => liveWriteRows(rows, ledger, now()),
          ssh: async () => {
            time += 1000;
            const stdout = Object.entries({
              os: 'Linux',
              arch: 'x86_64',
              bun: '1.4.2',
              node: 'v25.8.2',
              git: 'git version 2.43.0',
              remote_peer: 'ok',
              relay_session: 'ok',
              relay_status: 'ok',
              tailnet: 'ok',
              tailnet_name: 'ok',
              repo,
              modules: repo,
              native: 'ok',
              gate_mirror: 'ok',
              gate_mirror_main: 'a'.repeat(40),   // a mirror counts only with its main and how old that main is
              gate_mirror_main_epoch: String(time / 1000 - 10),
              gate_mirror_now: String(time / 1000),
              gate_runtime: 'ok',
              pty_spawn: 'ok',
              root_free_kb: '209715200',
              disk_free_kb: '209715200',
              mem_total_kb: '33554432',
              root_scratch: 'ok',
              data_disk: 'ok',
              epoch: String(time / 1000),
              brain_auth: 'ok',
              work_tree: 'true',
              origin_url: 'https://github.com/joosung80/elanous-agent.git',
              git_name: 'Synthetic',
              git_email: 'worker@example.invalid',
              eln_version: '0.4.24',
            })
              .map(([k, v]) => `${k}=${v}`)
              .join('\n');
            return { status: 0, stderr: '', stdout, startMs: time, endMs: time };
          },
        };

        const report = await sweepReadiness(deps);
        const gateSweep = report.results.find(r => r.host === gateHost.host);
        const nonGateSweep = report.results.find(r => r.host === nonGateHost.host);
        ctx.recorder.event('sweep', {
          gate: { outcome: gateSweep?.outcome, failed: gateSweep?.failed, passed: gateSweep?.passed },
          nonGate: { outcome: nonGateSweep?.outcome, failed: nonGateSweep?.failed },
        });

        if (!gateSweep || gateSweep.outcome !== 'ready' || !gateSweep.passed?.includes('gate_role')) {
          return simWorldFailure(
            `expected ${gateHost.host} ready with gate_role passed; got outcome=${gateSweep?.outcome} passed=${gateSweep?.passed?.join(',')}`,
            'gate host with empty tags failed gate_role in sweep',
          );
        }
        if (!nonGateSweep || nonGateSweep.passed?.includes('gate_role')) {
          return simWorldFailure(
            `expected ${nonGateHost.host} to omit gate_role from passed; got passed=${nonGateSweep?.passed?.join(',')}`,
            'non-gate host with empty tags unexpectedly passed gate_role in sweep',
          );
        }

        const facts = resourceFacts({ fresh: true });
        const ineligible: Array<{ host: string; why: string }> = [];
        const admitted = hostsFor('pregate', {
          facts,
          nowMs: now().getTime(),
          onIneligible: row => ineligible.push({ host: row.host, why: row.why }),
          probe: () => ({ host: gateHost.host, reachable: true, diskFreeMb: 200_000, load1: 0, ncpu: 16, memAvailGb: 32, measuredAt: now().toISOString() }) as never,
        });

        const gateFactResolved = facts.hosts.find(h => h.host === gateHost.host);
        const nonGateFactResolved = facts.hosts.find(h => h.host === nonGateHost.host);
        const gateElig = gateFactResolved ? eligibility(gateFactResolved, 'pregate', undefined, undefined, now().getTime()) : null;
        const nonGateElig = nonGateFactResolved ? eligibility(nonGateFactResolved, 'pregate', undefined, undefined, now().getTime()) : null;

        ctx.recorder.event('admission', { admitted, ineligible, gateElig: gateElig?.ok, nonGateElig: nonGateElig?.ok });

        if (!admitted.includes(gateHost.host) || !gateElig?.ok) {
          return simWorldFailure(
            `expected ${gateHost.host} admitted to pregate; admitted=${admitted.join(',')} why=${gateElig?.why}`,
            'gate host with empty tags rejected at pregate admission',
          );
        }
        if (admitted.includes(nonGateHost.host) || nonGateElig?.ok) {
          return simWorldFailure(
            `expected ${nonGateHost.host} rejected at pregate; admitted=${admitted.join(',')} why=${nonGateElig?.why}`,
            'non-gate host was admitted to pregate',
          );
        }

        return { ok: true };
      } finally {
        if (previousLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
        else process.env.RESOURCE_FACTS_LEDGER = previousLedger;
        if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = previousState;
      }
    },
  },
];
