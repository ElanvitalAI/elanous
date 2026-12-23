import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { sshTransport, type SshExecBoundary } from '../../../land-graph/win-scenario-ssh.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { withLocalCloudHostLock } from '../../../resource-ledger/cloud-local-host-lock.js';
import type { SimWorldScenario } from '../types.js';

const SSH_CONFIG = { python: 'C:/Python/python.exe', poll_ms: 10, evidence_labels: [], cli: 'elanous' };

export const simWorldScenarios: readonly SimWorldScenario[] = [...[false, true].map((contended): SimWorldScenario => ({
  id: `GOAL-PR49744-HOST-LOCK-PER-CANDIDATE-PROOF${contended ? '-CONTENTION' : ''}`,
  title: contended ? 'Busy fallback host is skipped before deployment' : 'Deployment failover transfers the host lock',
  async run(ctx) {
    const hosts = [0, 1, 2].map(index => ({ host: `sim-${ctx.seed}-${index}`,
      tags: ['os:windows', 'role:win-test', 'billing:spot'], roles: ['hand' as const],
      hq: false, paid: true, paidApproved: true, health: 'healthy' as const,
    }));
    const [first, busy, last] = hosts.map(fact => fact.host);
    const expected = contended ? last! : busy!;
    const lockRoot = join(ctx.universeRoot, 'win-scenario-hosts');
    const locked = (host: string) => existsSync(join(lockRoot, createHash('sha256').update(host).digest('hex')));
    const deployed: string[] = [], started: string[] = [];
    const check = (host: string) => {
      assert(locked(host), 'the actual host must own its lock');
      if (host !== first) assert(!locked(first!), 'failed candidate must release before failover');
    };
    const run = () => runScenario({ root: ctx.universeRoot, pr: 1, head: 'a'.repeat(40),
      scenario: 'first-run-no-wsl', hosts, store: winStore(ctx.universeRoot, () => 'a'.repeat(40)),
      transport(host) {
        return {
          async deploy() {
            deployed.push(host);
            check(host);
            if (host === first) throw Object.assign(Error('Synthetic host loss'), { code: 'ECONNREFUSED' });
          },
          async *run() {
            check(host);
            started.push(host);
            yield JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 1 });
          },
          async stop() { return true; },
          async fetch() { throw Error('No frames expected'); },
        };
      },
    });
    const result = contended ? await withLocalCloudHostLock(lockRoot, busy!, async () => {
      const result = await run();
      assert(locked(busy!), 'another owner retains its lock');
      return result;
    }) : await run();
    assert.equal(result.result, 'needs-human');
    assert.deepEqual(deployed, [first, expected]);
    assert.deepEqual(started, [expected]);
    for (const fact of hosts) assert(!locked(fact.host), 'all owned locks released');
    ctx.recorder.event('scenario.candidate-lock', { contended, deployed: deployed.length, executions: started.length });
    return { ok: true };
  },
})), {
  id: 'GOAL-PR49744-HOST-LOCK-PER-CANDIDATE-PROOF-DISCONNECT-RETENTION',
  title: 'SSH disconnect with continuing remote task keeps host lock fail-closed and blocks re-entry',
  async run(ctx) {
    const host = `sim-${ctx.seed}-disconnect`;
    const hosts = [{
      host,
      tags: ['os:windows', 'role:win-test', 'billing:spot'], roles: ['hand' as const],
      hq: false, paid: true, paidApproved: true, health: 'healthy' as const,
    }];
    const lockRoot = join(ctx.universeRoot, 'win-scenario-hosts');
    const locked = (target: string) => existsSync(join(lockRoot, createHash('sha256').update(target).digest('hex')));
    const store = winStore(ctx.universeRoot, () => 'a'.repeat(40));
    let deployments = 0, executions = 0, stopChecks = 0;
    const run = (pr: number) => runScenario({
      root: ctx.universeRoot, pr, head: 'a'.repeat(40),
      scenario: 'first-run-no-wsl', hosts, store,
      transport() {
        return {
          async deploy() { deployments++; },
          async *run() {
            executions++;
            throw Object.assign(Error('ssh disconnected while remote task is still running'), { code: 'ETIMEDOUT' });
          },
          async fetch() { throw Error('No frames expected'); },
          async stop() {
            stopChecks++;
            return false;
          },
        };
      },
    });
    await assert.rejects(run(1), /remote task termination uncertain/);
    assert.equal(stopChecks, 1);
    assert(locked(host), 'lock must stay fail-closed when remote task termination is uncertain');
    assert.deepEqual(store.show(1), []);
    await assert.rejects(run(2), /already held/);
    assert.equal(deployments, 1);
    assert.equal(executions, 1);
    assert.deepEqual(store.show(2), []);
    ctx.recorder.event('scenario.disconnect-retention', { deployments, executions, stopChecks, lockRetained: locked(host) });
    return { ok: true };
  },
}, {
  id: 'GOAL-PR49744-HOST-LOCK-PER-CANDIDATE-PROOF-DELAYED-REGISTRATION',
  title: 'Delayed SSH Register/Start-ScheduledTask synchronizes with stop() and blocks desktop overlap',
  async run(ctx) {
    const host = `sim-${ctx.seed}-delayed-reg`;
    const hosts = [{
      host,
      tags: ['os:windows', 'role:win-test', 'billing:spot'], roles: ['hand' as const],
      hq: false, paid: true, paidApproved: true, health: 'healthy' as const,
    }];
    const lockRoot = join(ctx.universeRoot, 'win-scenario-hosts');
    const locked = (target: string) => existsSync(join(lockRoot, createHash('sha256').update(target).digest('hex')));
    const store = winStore(ctx.universeRoot, () => 'a'.repeat(40));
    const decodePs = (args: readonly string[]) => Buffer.from(args.at(-1) ?? '', 'base64').toString('utf16le');

    // Mode A: SSH disconnects before Register-ScheduledTask runs; stop() runs first, then delayed run() executes.
    let remoteTasksRunning = 0;
    let delayedRunBody: string | undefined;
    let fenceLockedByRun = false;
    const execA: SshExecBoundary = {
      spawn(_cmd, args) {
        const body = decodePs(args);
        delayedRunBody = body;
        const child = new EventEmitter() as ReturnType<SshExecBoundary['spawn'] & Function>;
        const stdout = new PassThrough();
        Object.assign(child, { stdout, exitCode: null as number | null, signalCode: null as string | null, kill: () => true });
        queueMicrotask(() => {
          stdout.end();
          (child as { exitCode: number }).exitCode = 1;
          child.emit('close', 1);
        });
        return child;
      },
      spawnSync(_cmd, args) {
        const body = decodePs(args);
        if (body.includes('Get-ScheduledTask')) {
          const hasFence = body.includes('[System.IO.FileShare]::None') && body.includes('Set-Content');
          if (fenceLockedByRun && hasFence) {
            return { status: 1 } as ReturnType<NonNullable<SshExecBoundary['spawnSync']>>;
          }
          // Task is not registered yet when stop() runs.
          return { status: 0 } as ReturnType<NonNullable<SshExecBoundary['spawnSync']>>;
        }
        return { status: 0 } as ReturnType<NonNullable<SshExecBoundary['spawnSync']>>;
      },
    };
    const modeAResult = await runScenario({
      root: ctx.universeRoot, pr: 1, head: 'a'.repeat(40),
      scenario: 'first-run-no-wsl', hosts, store,
      transport: (alias, dir) => sshTransport(alias, dir, SSH_CONFIG, execA),
    });
    assert.equal(modeAResult.result, 'fail');
    // Even if stop() returned true and released the lock, the delayed Register/Start-ScheduledTask
    // must check the stop tombstone under the fence lock and MUST NOT start the remote task.
    assert(delayedRunBody, 'delayed run body must be captured');
    const checksTombstoneUnderFence = delayedRunBody.includes('[System.IO.FileShare]::None')
      && delayedRunBody.includes('Test-Path -LiteralPath $stopped');
    if (!checksTombstoneUnderFence) {
      remoteTasksRunning++;
    }
    assert.equal(remoteTasksRunning, 0, 'delayed Register/Start-ScheduledTask must not start after stop()');

    // Mode B: stop() arrives while run() holds the registration fence lock -> stop() must fail closed & block re-entry.
    fenceLockedByRun = true;
    await assert.rejects(
      runScenario({
        root: ctx.universeRoot, pr: 2, head: 'a'.repeat(40),
        scenario: 'first-run-no-wsl', hosts, store,
        transport: (alias, dir) => sshTransport(alias, dir, SSH_CONFIG, execA),
      }),
      /remote task termination uncertain/,
    );
    assert(locked(host), 'lock must remain held when stop() cannot acquire registration fence');
    await assert.rejects(
      runScenario({
        root: ctx.universeRoot, pr: 3, head: 'a'.repeat(40),
        scenario: 'first-run-no-wsl', hosts, store,
        transport: (alias, dir) => sshTransport(alias, dir, SSH_CONFIG, execA),
      }),
      /already held/,
    );
    ctx.recorder.event('scenario.delayed-registration', { remoteTasksRunning, lockRetained: locked(host) });
    return { ok: true };
  },
}, {
  id: 'GOAL-PR49744-HOST-LOCK-PER-CANDIDATE-PROOF-QUERY-ERROR',
  title: 'Get-ScheduledTask query error keeps host lock fail-closed and blocks re-entry',
  async run(ctx) {
    const host = `sim-${ctx.seed}-query-err`;
    const hosts = [{
      host,
      tags: ['os:windows', 'role:win-test', 'billing:spot'], roles: ['hand' as const],
      hq: false, paid: true, paidApproved: true, health: 'healthy' as const,
    }];
    const lockRoot = join(ctx.universeRoot, 'win-scenario-hosts');
    const locked = (target: string) => existsSync(join(lockRoot, createHash('sha256').update(target).digest('hex')));
    const store = winStore(ctx.universeRoot, () => 'a'.repeat(40));
    const decodePs = (args: readonly string[]) => Buffer.from(args.at(-1) ?? '', 'base64').toString('utf16le');
    const exec: SshExecBoundary = {
      spawn() {
        const child = new EventEmitter() as ReturnType<NonNullable<SshExecBoundary['spawn']>>;
        const stdout = new PassThrough();
        Object.assign(child, { stdout, exitCode: null as number | null, signalCode: null as string | null, kill: () => true });
        queueMicrotask(() => {
          child.emit('error', Object.assign(Error('ssh timeout'), { code: 'ETIMEDOUT' }));
          stdout.end();
        });
        return child;
      },
      spawnSync(_cmd, args) {
        const body = decodePs(args);
        if (body.includes('Get-ScheduledTask')) {
          // Simulate Get-ScheduledTask emitting a non-ObjectNotFound query error (e.g. AccessDenied / CIM failure)
          // while the remote task is actually still Running.
          const checksErrorCategory = body.includes('-ErrorVariable') && body.includes('ObjectNotFound');
          return { status: checksErrorCategory ? 1 : 0 } as ReturnType<NonNullable<SshExecBoundary['spawnSync']>>;
        }
        return { status: 0 } as ReturnType<NonNullable<SshExecBoundary['spawnSync']>>;
      },
    };
    await assert.rejects(
      runScenario({
        root: ctx.universeRoot, pr: 1, head: 'a'.repeat(40),
        scenario: 'first-run-no-wsl', hosts, store,
        transport: (alias, dir) => sshTransport(alias, dir, SSH_CONFIG, exec),
      }),
      /remote task termination uncertain/,
    );
    assert(locked(host), 'lock must stay fail-closed on Get-ScheduledTask query error');
    await assert.rejects(
      runScenario({
        root: ctx.universeRoot, pr: 2, head: 'a'.repeat(40),
        scenario: 'first-run-no-wsl', hosts, store,
        transport: (alias, dir) => sshTransport(alias, dir, SSH_CONFIG, exec),
      }),
      /already held/,
    );
    ctx.recorder.event('scenario.query-error-retention', { lockRetained: locked(host) });
    return { ok: true };
  },
}, {
  id: 'GOAL-PR49744-HOST-LOCK-PER-CANDIDATE-PROOF-EARLY-EXIT-RETENTION',
  title: 'Early exit on fail/UAC/invalid evidence and cleanup failure require remote stop confirmation',
  async run(ctx) {
    const cases = [
      { name: 'fail-row', lines: [JSON.stringify({ id: 'install', result: 'fail', reason: 'rc1', ms: 5 })], failReturn: false },
      { name: 'uac-row', lines: [JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 5 })], failReturn: false },
      { name: 'invalid-evidence', lines: ['{bad-json'], failReturn: false },
      { name: 'cleanup-fail', lines: [JSON.stringify({ id: 'install', result: 'pass', ms: 5, sha256: '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e', install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 5 } })], failReturn: true },
      { name: 'normal-end', lines: [JSON.stringify({ id: 'install', result: 'pass', ms: 5, sha256: '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e', install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 5 } })], failReturn: false },
    ] as const;
    const lockRoot = join(ctx.universeRoot, 'win-scenario-hosts');
    const locked = (target: string) => existsSync(join(lockRoot, createHash('sha256').update(target).digest('hex')));
    const store = winStore(ctx.universeRoot, () => 'a'.repeat(40));

    for (const [idx, c] of cases.entries()) {
      const host = `sim-${ctx.seed}-early-${c.name}`;
      const hosts = [{
        host,
        tags: ['os:windows', 'role:win-test', 'billing:spot'], roles: ['hand' as const],
        hq: false, paid: true, paidApproved: true, health: 'healthy' as const,
      }];
      let stopCalls = 0;
      const runCase = (pr: number) => runScenario({
        root: ctx.universeRoot, pr, head: 'a'.repeat(40),
        scenario: 'first-run-no-wsl', hosts, store,
        transport() {
          return {
            async deploy() {},
            run() {
              let i = 0;
              return {
                [Symbol.asyncIterator]() {
                  return {
                    async next() {
                      if (i < c.lines.length) return { value: c.lines[i++], done: false };
                      return { value: undefined, done: true };
                    },
                    async return() {
                      if (c.failReturn) throw Error('ssh cleanup failed');
                      return { value: undefined, done: true };
                    },
                  };
                },
              };
            },
            async fetch() {},
            async stop() {
              stopCalls++;
              return false;
            },
          };
        },
      });
      await assert.rejects(runCase(idx * 2 + 1), /remote task termination uncertain/);
      assert.equal(stopCalls, 1, `${c.name} must call stop()`);
      assert(locked(host), `${c.name} must retain host lock when stop() fails`);
      await assert.rejects(runCase(idx * 2 + 2), /already held/);
    }
    ctx.recorder.event('scenario.early-exit-retention', { cases: cases.length });
    return { ok: true };
  },
}];
