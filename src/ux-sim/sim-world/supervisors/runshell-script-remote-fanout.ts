// SIM-WORLD supervisors · RUNSHELL-SCRIPT-REMOTE-FANOUT:
// Verifies fail-closed ELS host ledger enforcement, bounded map fan-out, and deterministic reduce summary.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fanoutRunShellScript,
  loadRemoteFanoutPolicy,
  type RemoteExecRequest,
  type RemoteExecResponse,
} from '../../../shell-runner/remote-fanout.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const elsDir = join(ctx.universeRoot, 'els');
  mkdirSync(elsDir, { recursive: true });
  const hostsPath = join(elsDir, 'hosts.json');
  writeFileSync(
    hostsPath,
    JSON.stringify({
      hosts: [
        {
          name: 'node-alpha',
          baseUrl: 'http://node-alpha.tail0001.ts.net:8790',
          attach: {
            sshTarget: 'ops@node-alpha.tail0001.ts.net',
            knownHostsFile: '/etc/els/known_hosts_alpha',
          },
        },
        {
          name: 'node-beta',
          baseUrl: 'http://node-beta.tail0001.ts.net:8790',
          attach: {
            sshTarget: 'ops@node-beta.tail0001.ts.net',
            knownHostsFile: '/etc/els/known_hosts_beta',
          },
        },
        {
          name: 'node-unpinned',
          baseUrl: 'http://node-unpinned.tail0001.ts.net:8790',
        },
      ],
    }),
  );

  const policy = loadRemoteFanoutPolicy();
  const invoked: string[] = [];
  const executor = async (req: RemoteExecRequest): Promise<RemoteExecResponse> => {
    invoked.push(req.host.name);
    if (req.host.name === 'node-beta') {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'service degraded\n',
        timedOut: false,
        truncated: false,
        durationMs: 8,
      };
    }
    return {
      exitCode: 0,
      stdout: `seed=${ctx.seed} host=${req.host.name}\n`,
      stderr: '',
      timedOut: false,
      truncated: false,
      durationMs: 6,
    };
  };

  const out1 = await fanoutRunShellScript({
    script: 'echo status',
    targets: ['node-alpha', 'rogue-external', 'node-unpinned', 'node-beta'],
    hostsFilePath: hostsPath,
    policy,
    executor,
  });

  const out2 = await fanoutRunShellScript({
    script: 'echo status',
    targets: ['node-alpha', 'rogue-external', 'node-unpinned', 'node-beta'],
    hostsFilePath: hostsPath,
    policy,
    executor,
  });

  const obs = {
    invoked: invoked.slice(0, 2).sort(),
    succeeded: out1.summary.succeededHosts,
    failed: out1.summary.failedHosts,
    refused: out1.summary.refusedHosts,
    deterministicDigest: out1.summary.canonicalDigest === out2.summary.canonicalDigest,
  };
  ctx.recorder.event('sup:runshell-script-remote-fanout', obs);

  const want = {
    invoked: ['node-alpha', 'node-beta'],
    succeeded: ['node-alpha'],
    failed: ['node-beta'],
    refused: ['rogue-external', 'node-unpinned'],
    deterministicDigest: true,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return { ok: false, reason: 'remote-fanout-mismatch', diff: JSON.stringify({ obs, want }) };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-RUNSHELL-SCRIPT-REMOTE-FANOUT',
    title:
      'RunShell remote script fan-out (map->reduce) runs only on ELS ledger registered pinned hosts and refuses rogue/unpinned targets fail-closed',
    run: runScene,
  },
];
