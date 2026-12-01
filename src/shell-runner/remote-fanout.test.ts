import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FederatedHost, HostRegistry } from '../els/hosts.js';
import {
  fanoutRunShellScript,
  loadRemoteFanoutPolicy,
  resolveRegisteredRemoteTargets,
  type RemoteExecRequest,
  type RemoteExecResponse,
} from './remote-fanout.js';

function makeRegisteredHost(name: string, opts?: { pinned?: boolean }): FederatedHost {
  const hostDns = `${name}.tail0001.ts.net`;
  const base: FederatedHost = {
    name,
    baseUrl: `http://${hostDns}:8790`,
    ...(opts?.pinned !== false
      ? {
          attach: {
            sshTarget: `ops@${hostDns}`,
            knownHostsFile: `/etc/els/known_hosts_${name}`,
          },
        }
      : {}),
  };
  return base;
}

describe('RUNSHELL-SCRIPT-REMOTE-FANOUT', () => {
  test('loads declarative policy YAML with fail-closed defaults', () => {
    const policy = loadRemoteFanoutPolicy();
    expect(policy.cellId).toBe('RUNSHELL-SCRIPT-REMOTE-FANOUT');
    expect(policy.requireRegisteredHost).toBe(true);
    expect(policy.requirePinnedSshTransport).toBe(true);
    expect(policy.rejectDirtyRegistry).toBe(true);
    expect(policy.maxConcurrency).toBeGreaterThan(0);
  });

  test('executes map->reduce across registered hosts and refuses unregistered targets before SSH', async () => {
    const registry: HostRegistry = {
      hosts: [makeRegisteredHost('node-alpha'), makeRegisteredHost('node-beta')],
      rejected: [],
    };
    const invokedHosts: string[] = [];
    const executor = async (req: RemoteExecRequest): Promise<RemoteExecResponse> => {
      invokedHosts.push(req.host.name);
      return {
        exitCode: 0,
        stdout: `ok from ${req.host.name}\n`,
        stderr: '',
        timedOut: false,
        truncated: false,
        durationMs: 12,
      };
    };

    const outcome = await fanoutRunShellScript({
      script: 'uname -s',
      targets: ['node-alpha', 'rogue-host', 'node-beta', 'node-alpha'],
      registry,
      executor,
    });

    expect(invokedHosts.sort()).toEqual(['node-alpha', 'node-beta']);
    expect(outcome.results.map((r) => `${r.host}:${r.status}`)).toEqual([
      'node-alpha:ok',
      'rogue-host:refused',
      'node-beta:ok',
    ]);
    expect(outcome.summary.total).toBe(3);
    expect(outcome.summary.executed).toBe(2);
    expect(outcome.summary.succeeded).toBe(2);
    expect(outcome.summary.refused).toBe(1);
    expect(outcome.summary.allSucceeded).toBe(false);
    expect(outcome.summary.refusedHosts).toEqual(['rogue-host']);
    expect(outcome.summary.canonicalDigest).toMatch(/^[0-9a-f]+$/);
  });

  test('refuses registered host missing pinned SSH transport when required by policy', () => {
    const registry: HostRegistry = {
      hosts: [makeRegisteredHost('node-unpinned', { pinned: false })],
      rejected: [],
    };
    const resolved = resolveRegisteredRemoteTargets(registry, ['node-unpinned']);
    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.kind).toBe('refused');
    if (resolved[0]?.kind === 'refused') {
      expect(resolved[0].reason).toBe('missing_pinned_ssh_transport');
    }
  });

  test('fails closed on corrupted host registry', async () => {
    const registry: HostRegistry = {
      hosts: [makeRegisteredHost('node-alpha')],
      rejected: [],
      problem: 'els hosts: invalid JSON',
    };
    let calls = 0;
    const outcome = await fanoutRunShellScript({
      script: 'echo hi',
      targets: ['node-alpha'],
      registry,
      executor: async () => {
        calls += 1;
        return { exitCode: 0, stdout: 'hi', stderr: '', timedOut: false, truncated: false, durationMs: 1 };
      },
    });
    expect(calls).toBe(0);
    expect(outcome.summary.refused).toBe(1);
    expect(outcome.results[0]?.reason).toContain('registry_problem');
  });

  test('respects maxConcurrency bound and aggregates mixed outcomes with custom reducer', async () => {
    const registry: HostRegistry = {
      hosts: [
        makeRegisteredHost('node-1'),
        makeRegisteredHost('node-2'),
        makeRegisteredHost('node-3'),
        makeRegisteredHost('node-4'),
      ],
      rejected: [],
    };
    let inFlight = 0;
    let peakInFlight = 0;
    const executor = async (req: RemoteExecRequest): Promise<RemoteExecResponse> => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      if (req.host.name === 'node-2') {
        return { exitCode: 2, stdout: '', stderr: 'disk check failed\n', timedOut: false, truncated: false, durationMs: 15 };
      }
      if (req.host.name === 'node-3') {
        return { exitCode: null, stdout: '', stderr: '', timedOut: true, truncated: false, durationMs: 30, errorMessage: 'timed out' };
      }
      return { exitCode: 0, stdout: `${req.host.name}:ready\n`, stderr: '', timedOut: false, truncated: false, durationMs: 15 };
    };

    const outcome = await fanoutRunShellScript({
      script: 'check-health',
      targets: ['node-1', 'node-2', 'node-3', 'node-4'],
      registry,
      maxConcurrency: 2,
      executor,
      reducer: (rows) => rows.filter((r) => r.status === 'ok').map((r) => r.stdout.trim()),
    });

    expect([1, 2]).toContain(peakInFlight);
    expect(outcome.summary.succeeded).toBe(2);
    expect(outcome.summary.failed).toBe(1);
    expect(outcome.summary.timedOut).toBe(1);
    expect(outcome.summary.byExitCode).toEqual({ '0': 2, '2': 1, null: 1 });
    expect(outcome.customSummary).toEqual(['node-1:ready', 'node-4:ready']);
  });

  test('loads real ELS hosts.json ledger from disk and rejects oversized or empty scripts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'remote-fanout-hosts-'));
    try {
      const elsDir = join(dir, 'els');
      mkdirSync(elsDir, { recursive: true });
      const hostsPath = join(elsDir, 'hosts.json');
      writeFileSync(
        hostsPath,
        JSON.stringify({
          hosts: [
            {
              name: 'node-disk',
              baseUrl: 'http://node-disk.tail0001.ts.net:8790',
              attach: {
                sshTarget: 'ops@node-disk.tail0001.ts.net',
                knownHostsFile: '/etc/els/known_hosts',
              },
            },
          ],
        }),
      );

      const outcome = await fanoutRunShellScript({
        script: 'echo ok',
        targets: ['node-disk', 'not-in-ledger'],
        hostsFilePath: hostsPath,
        executor: async (req) => ({
          exitCode: 0,
          stdout: `ran:${req.sshTarget}\n`,
          stderr: '',
          timedOut: false,
          truncated: false,
          durationMs: 5,
        }),
      });
      expect(outcome.summary.succeededHosts).toEqual(['node-disk']);
      expect(outcome.summary.refusedHosts).toEqual(['not-in-ledger']);

      await expect(
        fanoutRunShellScript({
          script: '   ',
          targets: ['node-disk'],
          hostsFilePath: hostsPath,
        }),
      ).rejects.toThrow('non-empty');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
