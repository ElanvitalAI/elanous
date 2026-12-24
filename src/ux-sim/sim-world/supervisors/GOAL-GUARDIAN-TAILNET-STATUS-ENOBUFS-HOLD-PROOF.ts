import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { factGet } from '../../../kit/resource-facts/get.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { hqNetworkStatePath } from '../../../kit/resource-facts/availability.js';
import { spawnTailnetStatus, tailnetStatusBufferLimit } from '../../../kit/tailnet-status.js';
import { probeHost } from '../../../guardian-agent/hosts.js';
import { hqNetworkDegraded, interpretTailnetStatus, readTailnetStatus, tailnetPresence } from '../../../kit/resource-facts/availability.js';
import { checkHqNetwork } from '../../../kit/resource-facts/availability-pulse.js';
import { netBlipWorld, TEST_POOL } from '../machine-infra/availability-net-blip.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-TAILNET-STATUS-ENOBUFS-HOLD-PROOF',
  title: 'Large tailnet snapshots keep the guardian pulse running through local probe errors',
  async run(ctx) {
    // The runner's TMPDIR may live under the operational ~/.elanous root, where the test ledger guard rightly refuses writes.
    const scratch = mkdtempSync('/tmp/sim-tailnet-proof-');
    try {
    const errors: Record<string, unknown>[] = [];
    const world = netBlipWorld(scratch, (event, data) => {
      ctx.recorder.event(event, data);
      if (event === 'hq-network-probe-error') errors.push(data);
    });
    const cli = (source: string, timeout?: number) =>
      spawnTailnetStatus({ binary: process.execPath, args: ['-e', source], timeout });
    // Each contract row has an isolated incident and independently drives the shipped status and pulse paths.
    for (const row of ['C1', 'E1', 'U1'] as const) {
      const root = join(scratch, row);
      const incident = netBlipWorld(root);
      incident.pulse(0, TEST_POOL);
      const result = cli(`const a=JSON.stringify({BackendState:'Running',Peer:{minih:{HostName:'minih',Online:true}},padding:''});process.stdout.write(a.slice(0,-2)+'x'.repeat(1050834-Buffer.byteLength(a))+a.slice(-2))`);
      const selfFailure = checkHqNetwork('https://github.com', interpretTailnetStatus(result).probeError, () => ({ status: 0 }));
      if (result.bytes !== 1_050_834 || selfFailure !== null) {
        const message = `${row}: expected 1050834 bytes and selfFailure null, observed ${result.bytes} bytes and selfFailure ${typeof selfFailure === 'object' && selfFailure !== null ? selfFailure.reason : String(selfFailure)}`;
        return { ok: false, reason: message, diff: message };
      }
      incident.pulse(1, [], null, { hosts: [...TEST_POOL, 'minih'], checkHq: () => selfFailure });
      let since: unknown;
      try { since = JSON.parse(readFileSync(hqNetworkStatePath(root), 'utf8')).since; }
      catch (error) { const message = `${row}: expected hq-network since null, observed unreadable state ${String(error)}`; return { ok: false, reason: message, diff: message }; }
      if (since !== null || hqNetworkDegraded(root)) {
        const message = `${row}: expected hq-network since null and hold false, observed since ${JSON.stringify(since)} and hold ${hqNetworkDegraded(root)}`;
        return { ok: false, reason: message, diff: message };
      }
      const now = new Date('2026-12-07T05:16:00Z');
      const actors = foldWorld(readResourceLedger(join(root, 'events.jsonl')), now).actors;
      const policy = { hosts: Object.fromEntries([...TEST_POOL, 'minih'].map(host => [host, { roles: ['gate' as const] }])) };
      const facts = resolveFacts({ actors, policy, now });
      const pool = factGet(facts, 'hosts.pregate', incident.probe) as string[];
      if (!pool.includes('minih')) {
        const message = `${row}: expected minih pregate eligible, observed ${JSON.stringify(pool)}`;
        return { ok: false, reason: message, diff: message };
      }
      ctx.recorder.event('row-incident-proof', { row, bytes: result.bytes, selfFailure, since, pool });
    }
    const large = cli(`console.log(JSON.stringify({BackendState:'Running',Peer:{p:{HostName:'x'.repeat(1100000),Online:true}}}))`);
    const malformed = cli("process.stdout.write('{')");
    const hung = cli('setInterval(() => {}, 1000)', 100);
    const missing = spawnTailnetStatus({ binary: join(scratch, 'missing-cli') });
    const overflow = cli(`process.stdout.write(Buffer.alloc(${tailnetStatusBufferLimit() + 1}, 120))`);
    const observed = {
      code: (overflow.error as NodeJS.ErrnoException | undefined)?.code,
      status: overflow.status,
      stdoutBytes: Buffer.byteLength(overflow.stdout),
    };
    ctx.recorder.event('tailnet-status-overflow', observed);
    if (observed.code !== 'ENOBUFS' || observed.status !== null || observed.stdoutBytes !== 0)
      return { ok: false, reason: 'Oversized CLI output was not rejected cleanly', diff: JSON.stringify(observed) };
    const pulse = (minute: number, result: Parameters<typeof interpretTailnetStatus>[0], http = 0, down = false) => {
      world.pulse(minute, down ? TEST_POOL : [], null, {
        diskFreeMb: 50_000 + minute,
        checkHq: url => checkHqNetwork(url, interpretTailnetStatus(result).probeError, () => ({ status: http })),
      });
    };
    const held = () => hqNetworkDegraded(scratch);
    const disk = () => world.facts().hosts.find(h => h.host === TEST_POOL[0])?.diskFreeMb;
    const snapshot = () => JSON.stringify({ held: held(), disk: disk(), events: world.events, bytes: large.bytes });
    pulse(0, large);
    if (large.bytes < 1_100_000 || world.events.length || held() || disk() !== 50_000)
      return { ok: false, reason: 'Large valid snapshot failed to refresh host facts cleanly', diff: snapshot() };
    pulse(1, malformed);
    pulse(2, hung);
    pulse(3, missing);
    pulse(4, overflow);
    if (held() || disk() !== 50_004 || errors[0]?.bytes !== 1 || errors[3]?.bytes !== overflow.bytes ||
        errors.map(e => e.reason).join() !== 'invalid JSON,ETIMEDOUT,ENOENT,ENOBUFS')
      return { ok: false, reason: 'Probe errors lost diagnostics or stopped writes', diff: JSON.stringify(errors) };
    pulse(5, large, 0, true);
    if (!held()) return { ok: false, reason: 'Unreachable hosts did not open the incident', diff: snapshot() };
    pulse(6, large, 7);
    pulse(7, malformed);
    if (!held() || disk() !== 50_004) return { ok: false, reason: 'Malformed status cleared an existing hold', diff: snapshot() };
    pulse(8, large);
    const transitions = world.events.filter(e => e !== 'hq-network-probe-error');
    if (held() || disk() !== 50_008 || transitions.join() !== 'hq-network-degraded,hq-network-cleared')
      return { ok: false, reason: 'Expected one incident and one recovery', diff: JSON.stringify(transitions) };

    const Peer = Object.fromEntries(TEST_POOL.map(host => [host, { DNSName: host, Online: false }]));
    const stopped = interpretTailnetStatus({ status: 0, stdout: JSON.stringify({ BackendState: 'Stopped', Peer }) });
    let sshCalls = 0;
    const probes = TEST_POOL.map(host => probeHost(host, {
      tailnetPresence: alias => tailnetPresence(alias, null, stopped.peers),
      ssh: new Proxy(spawnSync, { apply() {
        sshCalls++;
        return spawnSync(process.execPath, ['-e', `console.log("8\\n2\\n0\\n${50_009 * 1024}")`]);
      } }),
    }));
    world.pulse(9, [], null, { probes, checkHq: url => checkHqNetwork(url, stopped.probeError, () => ({ status: 0 })) });
    const refreshed = TEST_POOL.every(host => world.facts().hosts.find(h => h.host === host)?.diskFreeMb === 50_009);
    ctx.recorder.event('stopped-backend', { sshCalls, held: held(), refreshed });
    if (sshCalls !== TEST_POOL.length || held() || !refreshed)
      return { ok: false, reason: 'Stopped backend suppressed healthy host probes', diff: snapshot() };

    const retired = TEST_POOL.slice(1);
    const peers = Object.fromEntries(retired.map(host => [host, { HostName: host, Ephemeral: true }]));
    const valid = readTailnetStatus(undefined, { status: 0, stdout: JSON.stringify({ BackendState: 'Running', Peer: peers }) });
    const failed = readTailnetStatus(valid.transient, overflow);
    world.pulse(10, retired, null, {
      diskFreeMb: 50_010,
      transientPeer: host => failed.transient.has(host),
      checkHq: url => checkHqNetwork(url, failed.probeError, () => ({ status: 0 })),
    });
    return !held() && disk() === 50_010 && errors.at(-1)?.reason === 'ENOBUFS'
      ? { ok: true } : { ok: false, reason: 'Transient SSH failures froze healthy worker facts after overflow', diff: snapshot() };
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  },
}];
