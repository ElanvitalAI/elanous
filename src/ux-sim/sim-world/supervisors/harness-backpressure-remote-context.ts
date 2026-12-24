import { join } from 'node:path';
import { decideBackpressure, readBackpressureSignals } from '../../../harness/dispatch-backpressure.js';
import { createFakeKubectl } from '../../fake-kubectl.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HARNESS-BACKPRESSURE-REMOTE-CONTEXT',
  title: 'Measure pool-msb1 backpressure with the launch kubeconfig',
  async run(ctx) {
    const failures: string[] = [];
    const legacyFailures: string[] = [];
    for (const unreachable of [false, true]) {
      // Empty PodList on a two-slot node. Only the launcher has the context.
      const local = createFakeKubectl({ context: 'pool-msb1', node: 'node-msb1', unreachable });
      const remoteKubectl: string[] = [];
      const signals = readBackpressureSignals({
        cachePath: join(ctx.universeRoot, ctx.engine, unreachable ? 'offline.json' : 'empty.json'),
        podPool: () => 'pool-msb1@msb1:2', kubectl: local.kubectl,
        queue: () => [], logs: () => [], ps: () => 'PID COMMAND\n',
        currentVersion: () => '0.4.23', parentHost: () => null,
        ssh(host, script) {
          if (script.startsWith('kubectl ')) {
            remoteKubectl.push(host);
            return { status: 1, stdout: '', stderr: 'context "pool-msb1" not found' };
          }
          return { status: 0, stdout: '{"_meta":"opened-stores"}\n__ELANOUS_BACKPRESSURE_PS__\nPID COMMAND\n', stderr: '' };
        },
      });
      const { launchBudget, reasons } = decideBackpressure(signals);
      const localPods = local.calls.some(args => args.includes('pool-msb1') && args.includes('pods'));
      const observed = { unreachable, localPods, remoteKubectl, signals, launchBudget, reasons };
      ctx.recorder.event('pool-msb1.backpressure', observed);
      if (!unreachable) {
        if (!localPods || remoteKubectl.length || signals.podRecommended !== 2 || launchBudget !== 2
          || reasons.some(reason => reason.startsWith('unknown:') || reason.startsWith('pod-pool:'))) {
          legacyFailures.push('existing reachable check: expected two measured slots with no unknowns, observed ' + JSON.stringify(observed));
        }
      } else if (signals.podRecommended !== 'unknown' || !reasons.includes('unknown:podRecommended.remote')) {
        legacyFailures.push('existing unreachable check: expected unknown launch context, observed ' + JSON.stringify(observed));
      }
    }
    // Each event models the two independently configured kubeconfigs. The product chooses the reader.
    const cases = [
      { part: 'C1.1', event: { local: 'pool-msb1', remote: null }, expect: { recommended: 2, unavailable: 0 } },
      { part: 'E1.1', event: { local: null, remote: null }, expect: { recommended: 'unknown', unavailable: 1 } },
      { part: 'U1.1', event: { local: 'pool-msb1', remote: 'remote-native' }, expect: { recommended: 2, unavailable: 0 } },
    ] as const;
    for (const row of cases) {
      const local = createFakeKubectl({ context: row.event.local ?? 'no-valid-context', node: 'node-msb1' });
      const remote = row.event.remote ? createFakeKubectl({ context: row.event.remote, node: 'node-msb1' }) : null;
      const signals = readBackpressureSignals({
        cachePath: null, podPool: () => 'pool-msb1@msb1:2',
        kubectl: row.event.local ? local.kubectl : () => ({ status: 1, stdout: '', stderr: 'context not found' }),
        queue: () => [], logs: () => [], ps: () => 'PID COMMAND\n',
        currentVersion: () => '0.4.23', parentHost: () => null,
        ssh(_host, script) {
          if (script.startsWith('kubectl ')) {
            const args = [...script.slice(8).matchAll(/'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2]!);
            return remote?.kubectl(args) ?? { status: 1, stdout: '', stderr: 'context not found' };
          }
          return { status: 0, stdout: '{"_meta":"opened-stores"}\n__ELANOUS_BACKPRESSURE_PS__\nPID COMMAND\n', stderr: '' };
        },
      });
      const observed = { recommended: signals.podRecommended,
        unavailable: (signals.remoteReasons ?? []).filter(reason => reason === 'pod-pool:msb1:pod-list-unavailable').length };
      ctx.recorder.event('sealed-backpressure.' + row.part, { event: row.event, observed, signals });
      if (observed.recommended !== row.expect.recommended || observed.unavailable !== row.expect.unavailable) {
        failures.push(`${row.part} remote Pod measurement is wrong: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(observed)}`);
      }
    }
    if (failures.length || legacyFailures.length) return simWorldFailure([...failures, ...legacyFailures].join('\u2028'));
    return { ok: true };
  },
}];
