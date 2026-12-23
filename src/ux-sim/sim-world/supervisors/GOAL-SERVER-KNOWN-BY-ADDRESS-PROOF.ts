// SERVER-KNOWN-BY-ADDRESS · test universe: the real readiness step, the real shell question and the real verdict. Only `tailscale` and the
// rest of the machine's answers are synthetic.
// S: 12-23 07:07 a rented server passed every check but `tailnet_name` and got no work. A machine switched off 31 days ago still held its
//    name, so the network called the new one «server-1».
// Q: does the address in the rental record decide, so that the right server passes under any name and another machine passes under none?
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { serverAddresses } from '../../../kit/host-readiness/server-address.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, readinessBlocks, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { permFact } from '../ops/host-readiness-sandbox.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'server', MINE = '100.64.0.55', OLD = '100.64.0.81';
type Node = { DNSName: string; TailscaleIPs?: string[]; Online?: boolean };
type Rented = { host: string; tailnetIp: string | null; endedAt?: string };
const node = (name: string, ...ips: string[]): Node => ({ DNSName: `${name}.sim.example.`, TailscaleIPs: ips, Online: true });

async function ask(root: string, self: Node, peers: Node[], rented: Rented[] | 'unreadable') {
  const bin = join(root, 'bin'), res = join(root, 'res');
  mkdirSync(bin, { recursive: true }); mkdirSync(join(res, 'spot-workers'), { recursive: true });
  writeFileSync(join(root, 'status.json'), JSON.stringify({ Self: self, Peer: Object.fromEntries(peers.map((p, i) => [`k${i}`, p])) }));
  writeFileSync(join(bin, 'tailscale'), `#!/bin/sh\ncat '${join(root, 'status.json')}'\n`); chmodSync(join(bin, 'tailscale'), 0o755); // not-policy: an executable
  writeFileSync(join(res, 'spot-workers/fleet.json'), rented === 'unreadable' ? '{' : JSON.stringify({ workers: rented }));
  const question = resourceProbes.find(p => p.includes('tailnet_name=ok'))!;
  const now = new Date(), epoch = String(Math.floor(now.getTime() / 1000)); // not-policy: ms to s
  let row: ReadinessRow | undefined;
  await sweepStep(root, {
    hosts: [permFact(HOST)], now: () => now, tipEpoch: Number(epoch), tabRoots: { root, seatRoot: root }, addresses: serverAddresses(res),
    ssh: async () => {
      const r = spawnSync('bash', ['-c', question], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
      const rest = { tailnet: 'ok', bun: '1.3.4', node: 'v26.0.0', git: 'git version 2.43.0', repo: '/work', modules: '/work', native: 'ok', work_tree: 'true',
        git_name: 'Sim', git_email: 'sim@example.invalid', disk_free_kb: '209715200', mem_total_kb: '33554432', root_free_kb: '209715200',
        data_disk: 'ok', gate_runtime: 'ok', gate_mirror: 'ok', pty_spawn: 'ok', remote_peer: 'ok', epoch, head_epoch: epoch };
      return { status: 0, stderr: '', startMs: now.getTime(), endMs: now.getTime(),
        stdout: Object.entries(rest).map(([k, v]) => `${k}=${v}`).join('\n') + '\n' + r.stdout };
    },
    writeRows: rows => { row = rows[0]!.row; return rows.length; },
  });
  // `tailnet_name` holds a machine once enough of its kind passed it (the live state on 12-23). One machine alone would only be told.
  const contract = { ...loadReadinessContract(), promoted: new Map([['host' as const, ['tailnet_name']]]) };
  return readinessBlocks(permFact(HOST, { readiness: row }), 'pregate', loadReadinessPolicy(), null, contract);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SERVER-KNOWN-BY-ADDRESS-PROOF', title: 'A rented server is known by its recorded address, never by a name another machine can hold',
  async run(ctx) {
    const renamed = node('server-1', MINE, 'fd7a::55'), off = { ...node(HOST, OLD), Online: false }, mine: Rented = { host: HOST, tailnetIp: MINE };
    const cases = {
      // C1 today: the old machine is off and holds the name; the server answers from the recorded address
      renamed: [renamed, [off], [mine]],
      // C2 an earlier rental under the same host name has ended: its address is not this server's
      earlierRentalEnded: [renamed, [off], [{ host: HOST, tailnetIp: OLD, endedAt: '2026-12-01T00:00:00Z' }, mine]],
      // E1 another machine with the right name and no rival, at another address
      sameNameOnly: [node(HOST, OLD), [], [mine]],
      // E2 the machine reports no address; E3 two live records disagree
      noAddress: [{ DNSName: 'server.sim.example.' }, [], [mine]],
      twoRecords: [renamed, [off], [mine, { host: HOST, tailnetIp: OLD }]],
      // E4 no recorded address (our own machines), or an unreadable record: the name check decides as before
      ownMachine: [node(HOST, MINE), [], []], ownMachineRenamed: [renamed, [off], []], unreadable: [renamed, [off], 'unreadable'],
    } satisfies Record<string, [Node, Node[], Rented[] | 'unreadable']>;
    try {
      const got: Record<string, string | null> = {};
      for (const [name, [self, peers, rented]] of Object.entries(cases)) got[name] = await ask(join(ctx.universeRoot, name), self, peers, rented);
      ctx.recorder.event('server.known', got);
      assert.deepEqual(Object.keys(got).filter(k => got[k] === null), ['renamed', 'earlierRentalEnded', 'ownMachine']);
      for (const k of Object.keys(got).filter(k => got[k] !== null)) assert.match(got[k]!, /tailnet_name not passed/, k);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
