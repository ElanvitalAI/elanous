// CANARY-RUNS-ONE-LIGHT-CHECK — The canary also calls eln from a shell that names a test file
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { applyCanaryFact, harvestCanary, settleCanary, verifyCanary, type Ports } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { capsule, type CapsuleDevice } from '../fleet/capsule-e2e-chain.js';
import { git } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function fakeExecResult(opts: { code?: number; stdout?: string; stderr?: string; hang?: boolean }) {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough; stdout: PassThrough; stderr: PassThrough;
    pid: number; killed: boolean; kill: () => boolean;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 99998;
  child.killed = false;
  child.kill = () => {
    if (child.killed) return true;
    child.killed = true;
    child.emit('close', null);
    return true;
  };
  if (!opts.hang) {
    queueMicrotask(() => {
      if (child.killed) return;
      if (opts.stdout) child.stdout.write(opts.stdout);
      if (opts.stderr) child.stderr.write(opts.stderr);
      child.stdout.end();
      child.stderr.end();
      child.emit('close', opts.code ?? 0);
    });
  }
  return child as unknown as ReturnType<NonNullable<NonNullable<CapsuleDevice['seams']>['exec']>>;
}

function recordInstall(root: string, sha: string) {
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
  const req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
  const opened = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
  if (!opened.ok) throw Error(opened.reason);
  if (!closeRequest(io, { ...req, id: opened.id }, { rc: 0, target: sha })) throw Error('closeRequest failed');
  return opened.id;
}

function makeFacts(root: string, hosts: string[]) {
  const base = resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') });
  return {
    ...base,
    hosts: hosts.map((host, i) => ({
      host, preemptible: false, source: 'ledger' as const, roles: ['hand' as const],
      readiness: { verdict: 'ready' as const, failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
      hq: false, paid: false, paidApproved: false, health: 'healthy' as const, priority: i, ncpu: 8, load1: i, note: null,
    })),
  } as unknown as NonNullable<Ports['facts']>;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CANARY-RUNS-ONE-LIGHT-CHECK',
    title: 'The canary also calls eln from a shell that names a test file',
    async run(ctx) {
      const fail = (reason: string, data: unknown) => simWorldFailure(reason, JSON.stringify(data));

      // 1. C1: A build that refuses `eln --version` from a shell naming a test file is red at the canary and opens no work.
      {
        const root = join(ctx.universeRoot, 'refused');
        mkdirSync(root, { recursive: true });
        const sha = 'a'.repeat(40);
        const id = recordInstall(root, sha);
        const seenCmds: string[] = [];
        const hostsCalled: string[] = [];
        const mails: string[][] = [];
        const incident = { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} };
        const ports: Ports = {
          sleep: async () => {},
          facts: makeFacts(root, ['host-a', 'host-b']),
          incident,
          mail: (_k, to, body) => { mails.push([to, body]); return 1; },
          observe: async () => {},
          device: host => {
            hostsCalled.push(host);
            return {
              repo: root,
              seams: {
                exec: argv => {
                  const cmd = argv.join(' ');
                  seenCmds.push(cmd);
                  // Simulate build 0f8b193535a0: refuses eln whenever the shell command line names a test file.
                  if (cmd.includes('eln --version') && /\.test\.(?:ts|js)/.test(cmd)) {
                    return fakeExecResult({ code: 1, stderr: 'refused: eln called beside a test file\nsecondary error' });
                  }
                  return fakeExecResult({ code: 0, stdout: '0.4.28\n' });
                },
              },
            };
          },
        };
        await harvestCanary(root, id, ports);
        const verify = verifyCanary(root, sha, ports);
        const fact = applyCanaryFact(root, sha, verify.open, ports);
        await settleCanary(root, sha, ports);
        ctx.recorder.event('c1.refused', { seenCmds, hostsCalled, verify, fact: fact.fact, mails });

        if (!seenCmds.some(c => c.includes('eln --version') && /\.test\.(?:ts|js)/.test(c))) {
          return fail('canary did not call eln --version from a shell naming a test file', seenCmds);
        }
        if (hostsCalled.length !== 1) {
          return fail('refused eln --version retried on another host instead of failing as a build regression', hostsCalled);
        }
        const gateFailures = verify.failures.filter(f => !(f as { observed?: boolean }).observed);
        if (verify.passed !== 0 || verify.open !== false || gateFailures.length !== 1 || gateFailures[0]?.reason !== 'launch/eln-version-refused') {
          return fail('refused build must be red at the canary', verify);
        }
        const incidents = readIncidents(incident);
        ctx.recorder.event('incident', { incidents });
        if (!incidents.some(i => i.meta.detail.includes('refused: eln called beside a test file') && !i.meta.detail.includes('secondary error'))) {
          return fail('owner incident must contain only the first error line', incidents);
        }
        applyCanaryFact(root, sha, verify.open, ports);
        await settleCanary(root, sha, ports);
        if (readIncidents(incident).length !== 1) return fail('repeat reporting must not duplicate the incident', readIncidents(incident));
        if (fact.fact !== 'fleet-canary-pending') {
          return fail('refused build must not open bulk placement', fact);
        }
      }

      ctx.recorder.step('first-error');
      return { ok: true };
    },
  },
];
