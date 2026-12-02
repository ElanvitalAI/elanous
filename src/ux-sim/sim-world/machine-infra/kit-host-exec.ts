// SIM-WORLD machine-infra · KIT-HOST-EXEC-RECEIPTS (0.4.3 P2 · KIT-HOST-EXEC).
// Verifies remote host execution & probe receipts distinguish timeout, connect-failed, and ok across seeds 1–5
// and both engines while routing through resource-facts (zero host literals).
import { join } from 'node:path';
import {
  execOnHost,
  execOnRoutedHost,
  probeRoutedHosts,
  readHostExecReceipts,
  type HostExecTransport,
} from '../../../kit/host-exec/index.js';
import { resourceFacts, type HostFact, type ResourceFacts } from '../../../kit/resource-facts/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function buildSimFacts(root: string, seed: number): ResourceFacts {
  const base = resourceFacts({ policyFile: join(root, 'none.json'), ledgerPath: join(root, 'none.jsonl') });
  const hosts: HostFact[] = [
    { host: `node-ok-${seed}`, roles: ['test', 'gate'], paid: false, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    { host: `node-slow-${seed}`, roles: ['test', 'gate'], paid: false, paidApproved: true, hq: false, health: 'healthy', priority: 2, ncpu: 8, note: null, source: 'ledger' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    { host: `node-down-${seed}`, roles: ['test', 'gate'], paid: false, paidApproved: true, hq: false, health: 'healthy', priority: 3, ncpu: 4, note: null, source: 'ledger' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    { host: `hq-node-${seed}`, roles: ['test', 'gate'], paid: false, paidApproved: true, hq: true, health: 'healthy', priority: 0, ncpu: 8, note: null, source: 'ledger' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
  ];
  return { ...base, hosts };
}

async function runHostExecReceipts(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `kit-host-exec-${ctx.engine}-${ctx.seed}`);
  const ledger = join(root, 'host-exec-receipts.jsonl');
  const facts = buildSimFacts(root, ctx.seed);
  let clock = Date.UTC(2026, 11, 1) + ctx.seed * 1_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
  const now = () => {
    clock += 25; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    return clock;
  };

  const okHost = `node-ok-${ctx.seed}`;
  const slowHost = `node-slow-${ctx.seed}`;
  const downHost = `node-down-${ctx.seed}`;
  const hqHost = `hq-node-${ctx.seed}`;

  const transport: HostExecTransport = ({ host, command }) => {
    if (host === okHost) {
      return { exitCode: 0, signal: null, stdout: `ok:${host}:${command}\n`, stderr: '' };
    }
    if (host === slowHost) {
      return { exitCode: null, signal: 'SIGTERM', stdout: '', stderr: '', timedOut: true, errorCode: 'ETIMEDOUT' };
    }
    if (host === downHost) {
      return { exitCode: 255, signal: null, stdout: '', stderr: `ssh: connect to host ${host} port 22: Connection refused\n` }; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    }
    return { exitCode: 1, signal: null, stdout: '', stderr: 'unexpected host' };
  };

  // 1. Probe all routable hosts for pregate -> must distinguish ok, timeout, connect-failed and skip HQ.
  const probes = probeRoutedHosts('pregate', 'probe-health', { timeoutMs: 2_000 }, { transport, now, facts, receiptLedgerPath: ledger }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
  const statusByHost = Object.fromEntries(probes.map(p => [p.host, p.status]));
  if (
    probes.length !== 3 // 출처: 내부 문서 `RFC-ONE-RUNTIME` (3 non-HQ gate hosts)
    || statusByHost[okHost] !== 'ok'
    || statusByHost[slowHost] !== 'timeout'
    || statusByHost[downHost] !== 'connect-failed'
    || hqHost in statusByHost
  ) {
    return fail('probe-status-mismatch', { statusByHost, count: probes.length });
  }

  // 2. Routed execution picks okHost (lowest load) and succeeds with digest receipt.
  const routed = execOnRoutedHost(
    {
      purpose: 'pregate',
      command: 'run-check',
      timeoutMs: 5_000, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      pick: {
        probe: (host) => ({
          host,
          reachable: host === okHost,
          load1: host === okHost ? 1 : 99, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
          ncpu: 8, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
        }),
        leaseFull: new Set(),
      },
    },
    { transport, now, facts, receiptLedgerPath: ledger },
  );
  if (routed.status !== 'ok' || routed.host !== okHost || !/^[0-9a-f]{64}$/u.test(routed.stdoutSha256)) {
    return fail('routed-exec-mismatch', { routed });
  }

  // 3. Direct HQ execution under heavy purpose is refused fail-closed without spawning ssh.
  const refused = execOnHost({ host: hqHost, purpose: 'pregate', command: 'run-check' }, { transport, now, facts, receiptLedgerPath: ledger });
  if (refused.status !== 'host-refused') {
    return fail('hq-not-refused', { refused });
  }

  // 4. Ledger persists all 5 distinct receipts durably.
  const ledgerRows = readHostExecReceipts(ledger);
  const wantStatuses = ['ok', 'timeout', 'connect-failed', 'ok', 'host-refused'];
  if (JSON.stringify(ledgerRows.map(r => r.status)) !== JSON.stringify(wantStatuses)) {
    return fail('ledger-receipts-mismatch', { got: ledgerRows.map(r => r.status), wantStatuses });
  }

  ctx.recorder.event('kit-host-exec:receipts-ok', { seed: ctx.seed, engine: ctx.engine, statuses: wantStatuses });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'KIT-HOST-EXEC-RECEIPTS',
    title: 'kit/host-exec: timeout · connect-failed · ok · host-refused receipts via resource-facts routing (seeds 1–5 · both engines)',
    run: runHostExecReceipts,
  },
];
