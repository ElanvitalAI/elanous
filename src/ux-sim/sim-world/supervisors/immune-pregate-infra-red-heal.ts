import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-IMMUNE-PREGATE-INFRA-RED-HEAL-PROOF', 'ENOSPC: no space left on device, write'],
  ['IMMUNE-PREGATE-SSH-LOSS', `ssh: connect to host ${DEFAULT_HOSTS[0]!.host} port 22: No route to host`],
  ['IMMUNE-PREGATE-CONNECT-TIMEOUT', `ssh: connect to host ${DEFAULT_HOSTS[0]!.host} port 22: Connection timed out`],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, detail]) => ({
  id,
  title: 'Retry an unmeasured typecheck elsewhere and preserve a mixed code failure',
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
        runRemote: () => ({ kind: 'done', rc: 1, stderr: '', stdout: [
          '__GATE_DESK_PREGATE_BEGIN__',
          JSON.stringify({ head, grade: 'L2', focused: ['x.test.ts'], focusedRaw: '1 pass',
            steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 1 }],
            failure: 'changed-tsc', changedTscRaw: raw, failureTail: raw }),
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
    const measured = run('x.ts(1,1): error TS2322: incompatible types\n' + detail);
    if (measured?.status !== 'done' || measured.result?.rc !== 1 || measured.infraAttempts !== 1 ||
        !existsSync(join(seatState, 'RES/evidence/PREGATE-RED')) || dispatchOnce(store, kinds, deps).launched.length) {
      return { ok: false, reason: 'A real compiler error must remain RED', diff: JSON.stringify(measured) };
    }
    return { ok: true };
  },
}));
