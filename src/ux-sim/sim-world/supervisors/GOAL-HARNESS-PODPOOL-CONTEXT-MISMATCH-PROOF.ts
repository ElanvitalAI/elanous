import { join } from 'node:path';
import { decideBackpressure, readBackpressureSignals } from '../../../harness/dispatch-backpressure.js';
import { createFakeKubectl } from '../../fake-kubectl.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HARNESS-PODPOOL-CONTEXT-MISMATCH-PROOF',
  title: 'Measure pool-msb1 backpressure with the launch kubeconfig',
  async run(ctx) {
    for (const unreachable of [false, true]) {
      // Empty PodList on a two-slot node. Only the launcher has the context.
      const local = createFakeKubectl({ context: 'pool-msb1', node: 'node-msb1', unreachable });
      const podListResponses: Array<{ kind?: unknown; items?: unknown }> = [];
      const kubectl: typeof local.kubectl = (args, input) => {
        const res = local.kubectl(args, input);
        if (!unreachable && args.includes('get') && args.includes('pods') && res.status === 0) {
          podListResponses.push(JSON.parse(res.stdout) as { kind?: unknown; items?: unknown });
        }
        return res;
      };
      const remoteKubectl: string[] = [];
      const signals = readBackpressureSignals({
        cachePath: join(ctx.universeRoot, ctx.engine, unreachable ? 'offline.json' : 'empty.json'),
        podPool: () => 'pool-msb1@msb1:2', kubectl,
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
      const emptyPodList = podListResponses.length >= 1
        && podListResponses.every(r => r.kind === 'PodList' && Array.isArray(r.items) && r.items.length === 0);
      const observed = { unreachable, localPods, emptyPodList, remoteKubectl, signals, launchBudget, reasons };
      ctx.recorder.event('pool-msb1.backpressure', observed);
      if (!unreachable) {
        if (!localPods || !emptyPodList || remoteKubectl.length || signals.podRecommended !== 2 || launchBudget !== 2
          || reasons.some(reason => reason.startsWith('unknown:') || reason.startsWith('pod-pool:'))) {
          return simWorldFailure('Expected two measured slots with an empty PodList and no unknowns: ' + JSON.stringify(observed));
        }
      } else if (signals.podRecommended !== 'unknown' || !reasons.includes('unknown:podRecommended.remote')) {
        return simWorldFailure('Expected unavailable launch context to stay unknown: ' + JSON.stringify(observed));
      }
    }
    return { ok: true };
  },
}];
