// CANARY-CALLS-ELN-BESIDE-A-TEST — The canary also calls eln from a shell that names a test file
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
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
    id: 'CANARY-CALLS-ELN-BESIDE-A-TEST',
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
                    return fakeExecResult({ code: 1, stderr: 'refused: eln called beside a test file' });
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
        if (fact.fact !== 'fleet-canary-pending') {
          return fail('refused build must not open bulk placement', fact);
        }
      }

      // 2. E1 (all unreachable / timeout): servers that cannot answer are not measured (neither good nor red).
      {
        const root = join(ctx.universeRoot, 'unmeasured');
        mkdirSync(root, { recursive: true });
        const sha = 'b'.repeat(40);
        const id = recordInstall(root, sha);
        const incident = { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} };
        const ports: Ports = {
          sleep: async () => {},
          elnVersionTimeoutMs: 50,
          facts: makeFacts(root, ['host-unreachable', 'host-timeout']),
          incident,
          mail: () => 1,
          observe: async () => {},
          device: host => ({
            repo: root,
            seams: {
              exec: (_argv, signal) => {
                if (host === 'host-unreachable') return fakeExecResult({ code: 255, stderr: 'ssh: connect to host unreachable: Connection refused' });
                const child = fakeExecResult({ hang: true });
                signal?.addEventListener('abort', () => child.kill(), { once: true });
                return child;
              },
            },
          }),
        };
        await harvestCanary(root, id, ports);
        const verify = verifyCanary(root, sha, ports);
        await settleCanary(root, sha, ports);
        const db = canaryLedger(root);
        let rows: Array<{ stage: string; reason: string; observed?: boolean }>, pendingCount: number;
        try {
          rows = (db.query('SELECT row FROM results WHERE installSha=?').values(sha) as [string][]).map(([r]) => JSON.parse(r));
          pendingCount = (db.query('SELECT count(*) FROM pending WHERE installSha=?').values(sha)[0]?.[0] as number) ?? 0;
        } finally { db.close(); }
        const gateRows = rows.filter(r => !r.observed);
        const inbox = failures(root).filter(f => f.by === 'fleet-canary');
        ctx.recorder.event('e1.unmeasured', { gateRows, verify, pendingCount, inboxCount: inbox.length });

        if (gateRows.length !== 1 || gateRows[0]?.stage !== 'unmeasured' || gateRows[0]?.reason !== 'canary/eln-unmeasured') {
          return fail('unreachable/timeout server must be recorded as unmeasured', rows);
        }
        const gateFailures = verify.failures.filter(f => !(f as { observed?: boolean }).observed);
        if (verify.passed !== 0 || verify.open !== false || gateFailures.length !== 0 || pendingCount !== 0 || inbox.length !== 0) {
          return fail('unmeasured server must count neither as good nor as red', { verify, pendingCount, inbox });
        }
      }

      // 3. Good build (+ E1 fallback): unreachable server is excluded, good server runs eln --version beside a test file and stays green.
      {
        const root = join(ctx.universeRoot, 'good');
        mkdirSync(root, { recursive: true });
        const devices: CapsuleDevice[] = [];
        await capsule(root, 'implement', 'bash', '', { spot: false, ready: d => devices.push(d) });
        const d = devices[0]!;
        git(d.hq, ['config', 'user.name', 'SimKit']);
        git(d.hq, ['config', 'user.email', 'sim@example.invalid']);
        const sha = git(d.hq, ['rev-parse', 'HEAD']).trim();
        const id = recordInstall(root, sha);
        const seenGoodCmds: string[] = [];
        let branch = '';
        const ports: Ports = {
          sleep: async () => {},
          facts: makeFacts(root, ['host-dead', d.host]),
          incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
          mail: () => 1,
          observe: async () => {},
          device: host => {
            if (host === 'host-dead') {
              return { repo: d.hq, seams: { exec: () => fakeExecResult({ code: 255, stderr: 'Connection timed out' }) } };
            }
            return {
              repo: d.hq,
              seams: {
                ...d.seams,
                readPr: () => ({ state: 'OPEN', branch, head: git(d.origin, ['rev-parse', branch]).trim(), base: sha, crossRepository: false }),
                exec: (argv, signal) => {
                  seenGoodCmds.push(argv.join(' '));
                  return d.seams.exec!(argv, signal);
                },
              },
              gh: args => {
                if (args[1] === 'list') return '';
                if (args[1] === 'create') { branch = args[args.indexOf('--head') + 1]!; return 'https://sim.invalid/pull/1'; }
                return '';
              },
            };
          },
        };
        await harvestCanary(root, id, ports);
        const verify = verifyCanary(root, sha, ports);
        const fact = applyCanaryFact(root, sha, verify.open, ports);
        ctx.recorder.event('good.green', { seenGoodCmds, verify, fact: fact.fact });

        if (!seenGoodCmds.some(c => c.includes('eln --version') && /\.test\.(?:ts|js)/.test(c))) {
          return fail('good server did not run eln --version from a shell naming a test file', seenGoodCmds);
        }
        const gateFailures = verify.failures.filter(f => !(f as { observed?: boolean }).observed);
        if (verify.passed !== 1 || verify.open !== true || gateFailures.length !== 0 || fact.fact !== 'fleet-canary-open') {
          return fail('good build must stay green after excluding unreachable server', { verify, fact });
        }
      }

      ctx.recorder.step('canary-calls-eln-beside-a-test');
      return { ok: true };
    },
  },
];
