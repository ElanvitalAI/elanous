// SCENE-WRITE-SERVER-KNOWN-BY-ADDRESS — Rented server is known by its recorded address, never by a name another machine can hold.
// Exercises the shipped readiness entry (`sweepStep`, `liveServerAddresses`, `serverAddresses`, `readinessBlocks`, `resourceProbes`)
// with only `tailscale` status and `spot-workers/fleet.json` synthesized inside `ctx.universeRoot`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, readinessBlocks, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { liveServerAddresses, serverAddresses } from '../../../kit/host-readiness/server-address.js';
import { permFact } from '../ops/host-readiness-sandbox.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'server';
const RECORDED_IP = '100.64.0.55';
const OTHER_IP = '100.64.0.81';

type TailscaleNode = { DNSName: string; TailscaleIPs?: string[]; Online?: boolean };
type RentedRecord = { host: string; tailnetIp: string | null; endedAt?: string };

const tailscaleNode = (name: string, ...ips: string[]): TailscaleNode => ({
  DNSName: `${name}.sim.example.`,
  TailscaleIPs: ips,
  Online: true,
});

interface ProbeCaseResult {
  readonly blocked: string | null;
  readonly row: ReadinessRow & { readonly passed: NonNullable<ReadinessRow['passed']> };
}

function requirePassedRow(row: ReadinessRow | undefined): asserts row is ProbeCaseResult['row'] {
  if (!row || !Array.isArray(row.passed)) throw new Error('Readiness row or passed checks missing');
}

async function evaluateHostCase(
  root: string,
  self: TailscaleNode,
  peers: TailscaleNode[],
  rented: RentedRecord[] | 'unreadable',
  useLiveSeatEnv = false,
): Promise<ProbeCaseResult> {
  const binDir = join(root, 'bin');
  const resRoot = useLiveSeatEnv ? join(root, 'seat', 'RES', 'graph-state') : join(root, 'res');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(join(resRoot, 'spot-workers'), { recursive: true });
  writeFileSync(
    join(root, 'status.json'),
    JSON.stringify({ Self: self, Peer: Object.fromEntries(peers.map((p, i) => [`k${i}`, p])) }),
  );
  writeFileSync(join(binDir, 'tailscale'), `#!/bin/sh\ncat '${join(root, 'status.json')}'\n`);
  chmodSync(join(binDir, 'tailscale'), 0o755); // not-policy: executable permission for fake tailscale binary
  writeFileSync(
    join(resRoot, 'spot-workers', 'fleet.json'),
    rented === 'unreadable' ? '{' : JSON.stringify({ workers: rented }),
  );

  const question = resourceProbes.find((probe) => probe.includes('tailnet_name=ok'))!;
  const now = new Date();
  const epoch = String(Math.floor(now.getTime() / 1000)); // not-policy: ms to s
  let row: ReadinessRow | undefined;

  const prevSeatState = process.env.ELANOUS_SEAT_STATE;
  if (useLiveSeatEnv) {
    process.env.ELANOUS_SEAT_STATE = join(root, 'seat');
  }
  try {
    const addresses = useLiveSeatEnv ? liveServerAddresses() : serverAddresses(resRoot);
    await sweepStep(root, {
      hosts: [permFact(HOST)],
      now: () => now,
      tipEpoch: Number(epoch),
      tabRoots: { root, seatRoot: root },
      addresses,
      ssh: async () => {
        const res = spawnSync('bash', ['-c', question], {
          env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
          encoding: 'utf8',
        });
        const baseline = {
          tailnet: 'ok',
          bun: '1.3.4',
          node: 'v26.0.0',
          git: 'git version 2.43.0',
          repo: '/work',
          modules: '/work',
          native: 'ok',
          work_tree: 'true',
          git_name: 'Sim',
          git_email: 'sim@example.invalid',
          disk_free_kb: '209715200',
          mem_total_kb: '33554432',
          root_free_kb: '209715200',
          data_disk: 'ok',
          gate_runtime: 'ok',
          gate_mirror: 'ok',
          pty_spawn: 'ok',
          remote_peer: 'ok',
          epoch,
          head_epoch: epoch,
        };
        return {
          status: 0,
          stderr: '',
          startMs: now.getTime(),
          endMs: now.getTime(),
          stdout: `${Object.entries(baseline).map(([k, v]) => `${k}=${v}`).join('\n')}\n${res.stdout}`,
        };
      },
      writeRows: (rows) => {
        row = rows[0]!.row;
        return rows.length;
      },
    });
  } finally {
    if (useLiveSeatEnv) {
      if (prevSeatState === undefined) delete process.env.ELANOUS_SEAT_STATE;
      else process.env.ELANOUS_SEAT_STATE = prevSeatState;
    }
  }

  // `tailnet_name` blocks pregate once promoted (live 12-23 state).
  const contract = { ...loadReadinessContract(), promoted: new Map([['host' as const, ['tailnet_name']]]) };
  requirePassedRow(row);
  const blocked = readinessBlocks(permFact(HOST, { readiness: row }), 'pregate', loadReadinessPolicy(), null, contract);
  return { blocked, row };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SERVER-KNOWN-BY-ADDRESS',
    title: 'Rented server is known by its recorded address, never by a name another machine can hold',
    async run(ctx) {
      const startMs = Date.now();
      const renamed = tailscaleNode('server-1', RECORDED_IP, 'fd7a::55');
      const offlineHolder: TailscaleNode = { ...tailscaleNode(HOST, OTHER_IP), Online: false };
      const recorded: RentedRecord = { host: HOST, tailnetIp: RECORDED_IP };

      const cases: Record<string, { self: TailscaleNode; peers: TailscaleNode[]; rented: RentedRecord[] | 'unreadable'; useLiveSeatEnv?: boolean }> = {
        // C1 / E1 / U1: offline old device holds the name `server`; rented server has `server-1` and matches recorded address -> must pass
        renamedWithOfflineHolder: { self: renamed, peers: [offlineHolder], rented: [recorded], useLiveSeatEnv: true },
        // C1 / E1 / U1: another machine with the same name `server` and no rival, but different IP -> must fail
        sameNameDifferentAddress: { self: tailscaleNode(HOST, OTHER_IP), peers: [], rented: [recorded] },
        // Edge: ended earlier rental under the same host name does not block or collide with the active rental
        earlierRentalEnded: {
          self: renamed,
          peers: [offlineHolder],
          rented: [{ host: HOST, tailnetIp: OTHER_IP, endedAt: '2026-12-01T00:00:00Z' }, recorded],
        },
        // Edge: machine reports no TailscaleIPs -> cannot confirm recorded address -> must fail
        noAddress: { self: { DNSName: 'server.sim.example.' }, peers: [], rented: [recorded] },
        // Edge: two live rental records disagree on IP -> must fail
        twoRecordsDisagree: { self: renamed, peers: [offlineHolder], rented: [recorded, { host: HOST, tailnetIp: OTHER_IP }] },
        // Edge: own machine (no rental record) uses name check as before
        ownMachineNamed: { self: tailscaleNode(HOST, RECORDED_IP), peers: [], rented: [] },
        ownMachineRenamed: { self: renamed, peers: [offlineHolder], rented: [] },
        // Edge: unreadable fleet.json falls back to name check
        unreadableRecord: { self: renamed, peers: [offlineHolder], rented: 'unreadable' },
      };

      const prevSeatState = process.env.ELANOUS_SEAT_STATE;
      try {
        const results: Record<string, ProbeCaseResult> = {};
        for (const [name, spec] of Object.entries(cases)) {
          results[name] = await evaluateHostCase(
            join(ctx.universeRoot, name),
            spec.self,
            spec.peers,
            spec.rented,
            spec.useLiveSeatEnv ?? false,
          );
        }

        const verdictSummary = Object.fromEntries(
          Object.entries(results).map(([name, res]) => [name, res.blocked === null ? 'pass' : 'blocked']),
        );
        ctx.recorder.event('server.known', verdictSummary);

        // C1 + E1 + U1: only the rented server matching recorded address (and ended-prior / own-named) passes
        const passedCases = Object.keys(results).filter((name) => results[name]!.blocked === null);
        assert.deepEqual(passedCases, ['renamedWithOfflineHolder', 'earlierRentalEnded', 'ownMachineNamed']);

        // Core row C1 & U1 explicit checks
        assert.equal(results.renamedWithOfflineHolder!.blocked, null, 'C1: rented server matching recorded address must pass even when offline old device holds name');
        assert.ok(results.renamedWithOfflineHolder!.row?.passed.includes('tailnet_name'), 'C1: tailnet_name must be in row.passed');
        assert.ok(!results.renamedWithOfflineHolder!.row?.failed.includes('tailnet_name'), 'C1: tailnet_name must not be in row.failed');

        assert.match(results.sameNameDifferentAddress!.blocked ?? '', /tailnet_name not passed/, 'C1/U1: same-name device with different address must be blocked');
        assert.ok(!results.sameNameDifferentAddress!.row?.passed.includes('tailnet_name'), 'C1/U1: tailnet_name must not be in row.passed for wrong-address device');

        for (const blockedName of ['sameNameDifferentAddress', 'noAddress', 'twoRecordsDisagree', 'ownMachineRenamed', 'unreadableRecord']) {
          assert.match(results[blockedName]!.blocked ?? '', /tailnet_name not passed/, `${blockedName} must fail tailnet_name`);
        }

        const total = Object.keys(cases).length;
        ctx.recorder.event('simkit.metric', {
          tasks: total,
          completed: total,
          hints: 0,
          calls: total,
          costUsd: 0,
          timeMs: Date.now() - startMs,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
      } finally {
        if (prevSeatState === undefined) delete process.env.ELANOUS_SEAT_STATE;
        else process.env.ELANOUS_SEAT_STATE = prevSeatState;
      }
    },
  },
];
