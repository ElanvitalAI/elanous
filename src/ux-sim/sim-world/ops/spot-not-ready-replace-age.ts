// SPOT-NOT-READY-REPLACE-AGE — Repeated not-ready sweeps preserve first not-ready time until replace_after_min, and ready clears it
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { refuseProductionLedgerWriteInTest } from '../../../harness/ledger-write-guard.js';
import { liveReadinessGate, readinessCurrent, readinessReplaceOf } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness } from '../../../kit/host-readiness/live.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'spot-age-sim';
const T0 = '2026-12-22T00:00:00.000Z';
const T8 = '2026-12-22T00:08:00.000Z';
const T15 = '2026-12-22T00:15:00.000Z';
const T20 = '2026-12-22T00:20:00.000Z';
const T22 = '2026-12-22T00:22:00.000Z';

function probeOutput(nowMs: number, ready: boolean, pty: string = ready ? 'ok' : 'missing:node_modules'): string {
  const epoch = Math.floor(nowMs / 1000);
  return [
    'os=Linux', 'arch=aarch64', 'bun=1.3.4',
    ready ? 'node=v25.8.2' : 'node=',
    'git=git version 2.43.0', 'tailnet=ok',
    'repo=/srv/w/source/elanous-agent',
    ready ? 'modules=/srv/w/source/elanous-agent' : 'modules=',
    ready ? 'native=ok' : 'native=skip', 'pty_spawn=' + pty,
    'disk_free_kb=209715200', 'root_free_kb=314572800', 'mem_total_kb=33554432',
    'epoch=' + epoch, 'head_epoch=' + epoch,
  ].join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-NOT-READY-REPLACE-AGE',
    title: 'Repeated not-ready sweeps preserve first not-ready time until replace_after_min, and ready clears it',
    async run(ctx) {
      const fallbackDir = refuseProductionLedgerWriteInTest(ctx.universeRoot, 'resource-ledger')
        ? mkdtempSync(join('/tmp', 'spot-not-ready-sim-'))
        : null;
      const root = fallbackDir ?? ctx.universeRoot;
      try {
      const ledgerPath = join(root, 'resource-ledger.jsonl');
      const policyFile = join(root, 'missing-facts.json');
      recordWorldEventsWith(ledgerPath, () => [{
        event: 'world-actor',
        at: T0,
        by: 'sim:spot-not-ready-replace-age',
        actor: {
          id: `host:${HOST}`,
          kind: 'host',
          mode: 'owner',
          host: HOST,
          registered: true,
          declaredState: 'live',
          meta: {
            roles: ['gate'],
            tags: ['billing:spot', 'role:gate'],
            registryState: 'active',
            registryHealth: 'ready',
            health: 'healthy',
            preemptible: true,
          },
        },
      }]);

      const gate = liveReadinessGate(Date.parse(T0), []);
      const policy = gate.policy;
      const contract = gate.contract ?? null;
      if (!policy || !contract) {
        return simWorldFailure('missing readiness policy/contract', 'policy or contract unavailable');
      }

      let currentNow = new Date(T0);
      let nextReady = false;

      const step = async (atIso: string, ready: boolean, pty?: string) => {
        currentNow = new Date(atIso);
        nextReady = ready;
        const f0 = resourceFacts({ ledgerPath, policyFile, fresh: true });
        const hosts = f0.hosts;
        let probeCalls = 0;
        let realProbe = false;
        const sweep = await sweepReadiness({
          policy,
          done: gate.done,
          tipEpoch: Math.floor(currentNow.getTime() / 1000),
          hosts,
          now: () => currentNow,
          ssh: async (host, script) => {
            if (host === HOST) { probeCalls++; realProbe = script.includes('pty_spawn='); }
            return {
              status: 0,
              stdout: probeOutput(currentNow.getTime(), nextReady, pty),
              stderr: '',
              startMs: currentNow.getTime(),
              endMs: currentNow.getTime(),
            };
          },
          writeRows: rows => liveWriteRows(rows, ledgerPath, currentNow),
        });
        const updatedHosts = resourceFacts({ ledgerPath, policyFile, fresh: true }).hosts;
        const fact = updatedHosts.find(h => h.host === HOST);
        const row = fact ? readinessCurrent(fact) : undefined;
        const replace = readinessReplaceOf(updatedHosts, gate.done, contract, currentNow.getTime());
        return { row, replace, writeFailed: sweep.writeFailed, hostsCount: hosts.length, warnings: f0.warnings,
          result: sweep.results.find(r => r.host === HOST), probeCalls, realProbe, changed: sweep.changed.includes(HOST) };
      };

      const s0 = await step(T0, false);
      const s8 = await step(T8, false);
      const s15 = await step(T15, false);
      const unrepaired = await step(T20, false);
      const missingPty = await step(T20, true, 'missing:node-pty');
      const s20 = await step(T20, true);
      const s22 = await step(T22, false);

      const observed = {
        s0: { verdict: s0.row?.verdict, at: s0.row?.at, notReadySince: s0.row?.notReadySince, replace: Object.keys(s0.replace), writeFailed: s0.writeFailed, hostsCount: s0.hostsCount, warnings: s0.warnings },
        s8: { verdict: s8.row?.verdict, at: s8.row?.at, notReadySince: s8.row?.notReadySince, replace: Object.keys(s8.replace) },
        s15: { verdict: s15.row?.verdict, at: s15.row?.at, notReadySince: s15.row?.notReadySince, replace: Object.keys(s15.replace) },
        s20: { verdict: s20.row?.verdict, at: s20.row?.at, notReadySince: s20.row?.notReadySince ?? null, replace: Object.keys(s20.replace) },
        s22: { verdict: s22.row?.verdict, at: s22.row?.at, notReadySince: s22.row?.notReadySince, replace: Object.keys(s22.replace) },
      };
      ctx.recorder.event('spot.not_ready.replace_age', observed);

      const ok = observed.s0.verdict === 'not-ready' && observed.s0.notReadySince === T0 && observed.s0.replace.length === 0
        && observed.s8.verdict === 'not-ready' && observed.s8.at === T8 && observed.s8.notReadySince === T0 && observed.s8.replace.length === 0
        && observed.s15.verdict === 'not-ready' && observed.s15.at === T15 && observed.s15.notReadySince === T0
        && observed.s15.replace.length === 1 && observed.s15.replace[0] === HOST
        && observed.s20.verdict === 'ready' && observed.s20.notReadySince === null && observed.s20.replace.length === 0
        && observed.s22.verdict === 'not-ready' && observed.s22.notReadySince === T22 && observed.s22.replace.length === 0;

      const checks: [string, unknown, unknown][] = [];
      const check = (name: string, actual: unknown, expected: unknown) => {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) checks.push([name, actual, expected]);
      };
      // E1: without repair the same failed probe cannot clear the original streak or replacement.
      check('E1 unrepaired verdict', unrepaired.row?.verdict, 'not-ready');
      check('E1 unrepaired first failure', unrepaired.row?.notReadySince, T0);
      check('E1 unrepaired replacement', Object.keys(unrepaired.replace), [HOST]);
      // #49589: repairing node/modules alone still does not admit a host without node-pty.
      check('E1 missing node-pty verdict', missingPty.result?.outcome, 'not-ready');
      check('E1 missing node-pty failed check', missingPty.result?.failed.includes('pty_spawn'), true);
      check('E1 missing node-pty streak', missingPty.row?.notReadySince, T0);
      check('E1 missing node-pty replacement', Object.keys(missingPty.replace), [HOST]);
      // U1: synthetic SSH responses traverse the exported sweep and its generated product probe,
      // and the real ledger write is visible on the next read rather than a shadow calculation.
      for (const [label, stepResult, outcome] of [
        ['initial failure', s0, 'not-ready'], ['refresh', s8, 'not-ready'],
        ['threshold', s15, 'not-ready'], ['recovery', s20, 'ready'], ['new failure', s22, 'not-ready'],
      ] as const) {
        check(`U1 ${label} probe called`, stepResult.probeCalls > 0, true);
        check(`U1 ${label} product probe`, stepResult.realProbe, true);
        check(`U1 ${label} sweep verdict`, stepResult.result?.outcome, outcome);
        check(`U1 ${label} ledger verdict`, stepResult.row?.verdict, outcome);
        check(`U1 ${label} ledger write`, stepResult.changed, true);
        check(`U1 ${label} write failures`, stepResult.writeFailed, []);
      }
      // Keep each original C1 condition, with a useful first red line instead of a JSON dump.
      for (const [label, actual, expected] of [
        ['s0 verdict', observed.s0.verdict, 'not-ready'], ['s0 since', observed.s0.notReadySince, T0], ['s0 replacement', observed.s0.replace, []],
        ['s8 verdict', observed.s8.verdict, 'not-ready'], ['s8 at', observed.s8.at, T8], ['s8 since', observed.s8.notReadySince, T0], ['s8 replacement', observed.s8.replace, []],
        ['s15 verdict', observed.s15.verdict, 'not-ready'], ['s15 at', observed.s15.at, T15], ['s15 since', observed.s15.notReadySince, T0], ['s15 replacement', observed.s15.replace, [HOST]],
        ['s20 verdict', observed.s20.verdict, 'ready'], ['s20 since', observed.s20.notReadySince, null], ['s20 replacement', observed.s20.replace, []],
        ['s22 verdict', observed.s22.verdict, 'not-ready'], ['s22 since', observed.s22.notReadySince, T22], ['s22 replacement', observed.s22.replace, []],
      ] as const) check(`C1 ${label}`, actual, expected);
      if (!ok && checks.length === 0) return simWorldFailure('C1 expected all original conditions true, observed false.', 'original assertion mismatch');
      if (checks.length) {
        checks.sort((a, b) => ['C1', 'E1', 'U1'].indexOf(a[0].slice(0, 2)) - ['C1', 'E1', 'U1'].indexOf(b[0].slice(0, 2)));
        const [name, actual, expected] = checks[0]!;
        return simWorldFailure(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}.\n${JSON.stringify({ observed, checks })}`, 'readiness sweep mismatch');
      }
      return { ok: true };
      } finally {
        if (fallbackDir) rmSync(fallbackDir, { recursive: true, force: true });
      }
    },
  },
];
