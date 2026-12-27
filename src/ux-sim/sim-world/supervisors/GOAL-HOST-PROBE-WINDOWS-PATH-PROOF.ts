import { join } from 'node:path';
import type { ProbeDeps } from '../../../guardian-agent/hosts.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { failStreak, failureClassOf, hostDownAging, judgeHostHealth, leaseCommandCounts, leaseProbeObservations, leaseReclaimHosts,
  loadHostObservationPolicy, recordLeaseProbes, selfProbe } from '../../../kit/host-liveness/observations.js';
import { probeLeaseHosts, probeTickHosts, runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-PROBE-WINDOWS-PATH-PROOF',
  title: 'Windows ledger leases use PowerShell and distinguish command errors from SSH outages',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'lease.jsonl');
    const host = 'sim-' + ctx.seed;
    const now = new Date('2026-12-18T02:00:00Z');
    const policy = loadHostObservationPolicy();
    const down = [{ host, health: 'down', reason: null, hq: false }];
    const actors = () => foldWorld(readResourceLedger(ledgerPath), now).actors;
    const register = (tag: string, previous?: string) => {
      const change = writeHost({ host, op: previous ? 'tag' : 'add', by: 'GUARDIAN', reason: 'Lease simulation',
        health: 'down', addTags: [tag], removeTags: previous ? [previous] : [] }, { ledgerPath, now });
      if (change.result !== 'applied') throw new Error(change.why);
    };
    const calls: string[][] = [];
    const bytes = Buffer.from('c1f6c1a4b5c820b0e6b7ceb8a620c3a3c0bb20bcf620bef8bdc0b4cfb4d92e', 'hex');
    const measure = (status: number | null, stderr: Buffer, tick = false) => {
      const facts = resolveFacts({ actors: actors(), ledger: null, policy: null, now });
      const ssh = ((_cmd: string, args: string[]) => {
        const argv = args.slice(5);
        calls.push(argv);
        // Only a real Windows PowerShell command can return the capacity sample.
        if (argv[2] !== '%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe') return { status: null, stderr: bytes };
        return { status, stderr, stdout: Buffer.from(status === 0 ? '8\r\n2.00\r\n4194304\r\n104857600\r\n' : '') };
      }) as unknown as ProbeDeps['ssh'];
      const probes = (tick ? probeTickHosts : probeLeaseHosts)(facts.hosts, { ssh, tailnetPresence: () => 'online' });
      return { probes, row: leaseProbeObservations(probes, now.toISOString())[0]! };
    };
    register('os:linux');
    const old = measure(0, Buffer.alloc(0));
    register('platform:windows', 'os:linux');
    const answered = measure(null, bytes);
    const recorded = recordLeaseProbes(answered.probes, now, ledgerPath);
    const reclaim = leaseReclaimHosts(ledgerPath, now, 1, 'lease');
    const incidents: string[] = [];
    const pulse = (sample: typeof answered) => runHostAvailabilityPulse(sample.probes, now, ctx.universeRoot, {
      checkHq: () => null, poolSize: () => 1, publish: event => incidents.push(event), card: () => null,
    }, ledgerPath);
    pulse(answered);
    const age = hostDownAging(down, readResourceLedger(ledgerPath), [], policy, now)[0];
    const bad = measure(null, Buffer.from([0xff, 0x81]));
    const refused = measure(255, Buffer.from('ssh: connect to host ' + host + ' port 22: Connection refused'));
    const tick = measure(0, Buffer.alloc(0), true);
    const ok = measure(0, Buffer.alloc(0));
    pulse(ok);
    const facts = actors().find(a => a.host === host)?.meta;
    register('os:windows', 'platform:windows');
    const legacy = measure(0, Buffer.alloc(0));
    const counts = leaseCommandCounts([...old.probes, ...answered.probes, ...bad.probes, ...refused.probes, ...ok.probes]);
    const recovery = Array.from({ length: policy.recoverConsecutiveOk }, (_, i) => policy.recoverConsecutiveOk - i).flatMap(min => selfProbe(host, policy, new Date(now.getTime() - min * 60000), {
      tailnet: () => 'online', ssh: (() => ({ status: 0, stderr: '' })) as unknown as ProbeDeps['ssh'],
    }));
    const history = Array(1601).fill(old.row);
    const verdict = judgeHostHealth(down, [...recovery, ...history, answered.row, bad.row, ok.row], policy, now);
    // Independent end-to-end universe: the original down row is an intentional maintenance hold,
    // so it cannot honestly demonstrate transport recovery. Start an active Windows worker instead.
    const chainPath = join(ctx.universeRoot, 'chain.jsonl');
    const chainRoot = join(ctx.universeRoot, 'chain');
    const chainHost = 'chain-' + ctx.seed;
    const added = writeHost({ host: chainHost, op: 'add', by: 'GUARDIAN', reason: 'Lease simulation',
      health: 'ready', addTags: ['os:linux', 'role:review'] }, { ledgerPath: chainPath, now });
    if (added.result !== 'applied') throw new Error(added.why);
    const chainFacts = () => resolveFacts({ actors: foldWorld(readResourceLedger(chainPath), now).actors, ledger: null, policy: null, now });
    const chainSsh = ((_cmd: string, args: string[]) => {
      const argv = args.slice(5);
      if (argv[2] !== '%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe') return { status: null, stderr: bytes };
      return { status: 0, stderr: Buffer.alloc(0), stdout: Buffer.from('8\r\n2.00\r\n4194304\r\n104857600\r\n') };
    }) as unknown as ProbeDeps['ssh'];
    const chainOld = probeLeaseHosts(chainFacts().hosts, { ssh: chainSsh, tailnetPresence: () => 'online' });
    const chainOldRows = leaseProbeObservations(chainOld, now.toISOString());
    const chainOldRecorded = recordLeaseProbes(chainOld, now, chainPath);
    const chainReclaim = leaseReclaimHosts(chainPath, now, 1, 'lease');
    runHostAvailabilityPulse(chainOld, now, chainRoot, { checkHq: () => null, poolSize: () => 1, publish: () => {}, card: () => null }, chainPath);
    const tagged = writeHost({ host: chainHost, op: 'tag', by: 'GUARDIAN', reason: 'Lease simulation',
      addTags: ['platform:windows'], removeTags: ['os:linux'] }, { ledgerPath: chainPath, now });
    if (tagged.result !== 'applied') throw new Error(tagged.why);
    const before = chainFacts().hosts.find(f => f.host === chainHost);
    const chainProbe = probeLeaseHosts(chainFacts().hosts, { ssh: chainSsh, tailnetPresence: () => 'online' });
    const chainRecorded = recordLeaseProbes(chainProbe, now, chainPath);
    const written = runHostAvailabilityPulse(chainProbe, now, chainRoot, {
      checkHq: () => null, poolSize: () => 1, publish: () => {}, card: () => null,
    }, chainPath);
    const after = chainFacts();
    const level = fileMemory(chainRoot, { agent: 'guardian' }).level().level;
    const checks = {
      C1: calls.length === 7 && calls[0]?.[0]?.includes('nproc') && tick.row.ok && legacy.row.ok && calls.slice(1).every(argv => {
        const body = Buffer.from(argv[8] ?? '', 'base64').toString('utf16le');
        return argv[0] === 'cmd' && argv[1] === '/c' && argv[7] === '-EncodedCommand'
          && body.includes('Win32_Processor') && body.includes('FreePhysicalMemory') && body.includes('ProcessorCount');
      }),
      C2: counts['probe-command-failed'] === 2 && recorded && !reclaim.has(host) && !incidents.length && [old.row, answered.row].every(row =>
        !row.ok && row.rc === undefined && row.detail?.includes('지정된 경로를 찾을 수 없습니다.') && failureClassOf(row) === 'probe-command-failed')
        && age?.owner === 'GUARDIAN' && age.class === 'probe-command-failed' && failStreak(history, policy) === 0,
      E1: counts.unknown === 1 && failureClassOf(bad.row) === 'unknown' && bad.row.detail === 'class=unknown base64=/4E='
        && bad.probes[0]?.rawOutput?.toString('hex') === 'ff81' && failStreak([bad.row], policy) === 0,
      E2: refused.row.rc === 255 && failStreak([refused.row], policy) === 1,
      U1: ok.row.ok && facts?.health === 'healthy' && facts.ncpu === 8 && facts.load1 === 2 && facts.memAvailGb === 4
        && facts.diskFreeMb === 102400 && verdict.transitions[0]?.to === 'ready',
      U1_live: level !== 'shadow' && level !== 'off',
      U1_chain: chainOldRecorded && failureClassOf(chainOldRows[0]!) === 'probe-command-failed'
        && failStreak(chainOldRows, policy) === 0 && !chainReclaim.has(chainHost) && before?.registryHealth === 'ready'
        && chainRecorded && written > 0 && chainProbe[0]?.reachable === true
        && after.hosts.find(f => f.host === chainHost)?.health === 'healthy'
        && after.hosts.find(f => f.host === chainHost)?.ncpu === 8,
    };
    ctx.recorder.event('windows-lease', { checks, counts, failures: failStreak(history, policy), health: facts?.health, transitions: verdict.transitions, level, before, after: after.hosts, written });
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'Windows lease mismatch', diff: JSON.stringify({ expected: 'all checks true; active Windows host healthy without shadow mode', observed: { checks, level, before, after: after.hosts, written } }) };
  },
}];
