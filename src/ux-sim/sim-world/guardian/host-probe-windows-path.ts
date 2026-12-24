import type { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { failStreak, failureClassOf, hostDownAging, judgeHostHealth, leaseProbeObservations, loadHostObservationPolicy, selfProbe } from '../../../kit/host-liveness/observations.js';
import { probeLeaseHosts, runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-PROBE-WINDOWS-PATH',
  title: 'Windows ledger lease uses PowerShell and separates command failures from SSH outages',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'lease.jsonl');
    const host = 'sim-capacity-7';
    const now = new Date('2026-12-18T02:00:00Z');
    const at = now.toISOString();
    const policy = loadHostObservationPolicy();
    const down = [{ host, health: 'down', reason: null, hq: false }];
    const actors = () => foldWorld(readResourceLedger(ledger), now).actors;
    function check(tag: string, status: number | null, stderr: Buffer, stdout = '') {
      const actor = { id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true,
        meta: { tags: [tag], roles: [], registryHealth: 'down', health: 'unhealthy' } };
      writeFileSync(ledger, JSON.stringify({ event: 'world-actor', at, by: 'sim', actor }) + '\n');
      const facts = resolveFacts({ actors: actors(), ledger: null, policy: null, now });
      const calls: string[][] = [];
      const ssh = ((_cmd: string, args: string[]) => {
        calls.push(args.slice(5));
        return { status, stdout: Buffer.from(stdout), stderr };
      }) as unknown as typeof spawnSync;
      const probes = probeLeaseHosts(facts.hosts, { ssh, tailnetPresence: () => 'online' });
      const rows = leaseProbeObservations(probes, at);
      return { calls, probes, rows, row: rows[0]! };
    }
    // CP949 bytes from cmd.exe, with no exit status. A tag change on the same ledger host must change the first command.
    const bytes = Buffer.from('c1f6c1a4b5c820b0e6b7ceb8a620c3a3c0bb20bcf620bef8bdc0b4cfb4d92e', 'hex');
    const old = check('os:linux', null, bytes);
    const incidents: string[] = [];
    runHostAvailabilityPulse(old.probes, now, ctx.universeRoot, {
      checkHq: () => null, poolSize: () => 1, publish: event => incidents.push(event), card: () => null,
    }, ledger);
    const age = hostDownAging(down, old.rows, [], policy, now)[0];
    const bad = check('os:windows', null, Buffer.from([0xff, 0x81]));
    const refused = check('os:windows', 255, Buffer.from('ssh: connect to host fixture port 22: Connection refused'));
    const ok = check('platform:windows', 0, Buffer.alloc(0), '8\r\n2.00\r\n4194304\r\n104857600\r\n');
    const argv = ok.calls[0]!;
    const body = Buffer.from(argv[8] ?? '', 'base64').toString('utf16le');
    writeHostFacts(ok.probes, now, ledger);
    const facts = actors()[0]?.meta;
    const recovery = [2, 1].flatMap(min => selfProbe(host, policy, new Date(now.getTime() - min * 60000), {
      tailnet: () => 'online', ssh: (() => ({ status: 0, stderr: '' })) as unknown as typeof spawnSync,
    }));
    const history = Array(1601).fill(old.row);
    const verdict = judgeHostHealth(down, [...recovery, ...history, ...ok.rows], policy, now);
    const checks = {
      C1: old.calls[0]?.[0]?.includes('nproc') && ok.calls.length === 1 && argv[0] === 'cmd' && argv[1] === '/c'
        && argv[2] === '%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' && argv[7] === '-EncodedCommand'
        && body.includes('Win32_Processor') && body.includes('FreePhysicalMemory') && refused.calls[0]?.[0] === 'cmd',
      C2: incidents.length === 0 && old.row.rc === undefined && old.row.detail?.includes('지정된 경로를 찾을 수 없습니다.') && failureClassOf(old.row) === 'probe-command-failed'
        && age?.owner === 'GUARDIAN' && age.class === 'probe-command-failed' && failStreak(history, policy) === 0,
      E1: failureClassOf(bad.row) === 'unknown' && bad.row.detail === 'class=unknown base64=/4E=' && bad.probes[0]?.rawOutput?.toString('hex') === 'ff81' && failStreak(bad.rows, policy) === 0,
      E2: refused.calls.length === 1 && refused.row.rc === 255 && failStreak(refused.rows, policy) === 1,
      U1: ok.row.ok && facts?.health === 'healthy' && facts.ncpu === 8 && facts.load1 === 2 && facts.memAvailGb === 4
        && facts.diskFreeMb === 102400 && verdict.transitions[0]?.to === 'ready',
    };
    ctx.recorder.event('windows-lease', { checks, failures: failStreak(history, policy), health: facts?.health, transitions: verdict.transitions });
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'Windows lease mismatch', diff: JSON.stringify(checks) };
  },
}];
