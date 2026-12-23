import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [[ 'IMMUNE-PREGATE-INFRA-RED-HEAL', 'ENOSPC: no space left on device, write' ]].map(([id, detail]) => ({
  id,
  title: 'Retry an unmeasured typecheck elsewhere and complete green',
  async run(ctx) {
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const hosts = DEFAULT_HOSTS.slice(0, 2).map(row => row.host);
    const stateRoot = ctx.universeRoot;
    const seatState = join(stateRoot, 'seat-state');
    const store = liveDeskStore(stateRoot);
    const now = () => 0;
    const deps = { nowMs: now(), runnerHost: hosts[0]!, alive: () => true, kill: () => {}, launch: () => 1,
      room: () => hosts.map(host => ({ host, free: 1 })), registryHosts: () => new Set(hosts) };
    const head = 'a'.repeat(40);
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: String(ctx.seed), head } }, now()).job;
    const first = dispatchOnce(store, kinds, deps).launched[0];
    const run = (raw: string) => runJobOnce(stateRoot, job.key, now, {
      onPregateLightDone: () => {},
      execPregateLight: j => runPregateLightJob(j, {
        stateRoot, seatState, now, timeoutMs: kinds.kinds.get(job.kind)!.timeoutMin * 60_000,
        ensureCommit: () => ({ ok: true }),
        runRemote: () => ({ kind: 'done', rc: raw ? 1 : 0, stderr: '', stdout: [
          '__GATE_DESK_PREGATE_BEGIN__',
          JSON.stringify({ head, grade: 'L2', focused: ['x.test.ts'], focusedRaw: '1 pass',
            steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: raw ? 1 : 0 }],
            failure: raw ? 'changed-tsc' : null, changedTscRaw: raw, failureTail: raw }),
          '__GATE_DESK_PREGATE_END__',
        ].join('\n') }),
      }),
    });
    const failed = run(detail);
    const retry = dispatchOnce(store, kinds, deps);
    const next = retry.launched[0];
    ctx.recorder.event('pregate.retry', { detail, from: first?.host, to: next?.host, why: failed?.result?.why });
    if (!first || failed?.status !== 'failed' || failed.result?.rc !== null ||
        existsSync(join(seatState, 'RES/evidence/PREGATE-RED')) ||
        retry.infraRequeued?.[0]?.avoid !== first.host || next?.key !== job.key || next.host === first.host) {
      return { ok: false, reason: 'Expected one retry elsewhere without a sealed RED', diff: JSON.stringify({ failed, retry }) };
    }
    const measured = run('');
    if (measured?.status !== 'done' || measured.result?.rc !== 0 || measured.infraAttempts !== 1 ||
        !existsSync(join(seatState, 'RES/evidence/PREGATE-GREEN')) ||
        existsSync(join(seatState, 'RES/evidence/PREGATE-RED'))) {
      return { ok: false, reason: 'Retry must complete green without an infrastructure failure', diff: JSON.stringify(measured) };
    }
    return { ok: true };
  },
}));
