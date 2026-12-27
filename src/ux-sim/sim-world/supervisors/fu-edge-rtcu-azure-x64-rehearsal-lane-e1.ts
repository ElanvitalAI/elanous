import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spyOn } from 'bun:test';
import { Command } from 'commander';
import { registerWinReceiptCommands } from '../../../cli/land-graph-cli.js';
import * as lane from '../../../land-graph/rtcu-rehearsal-lane.js';
import { replay } from '../desktop/rtcu-real-machine-spike.js';
import type { SimWorldScenario } from '../types.js';
import { proveRehearsal } from './GOAL-RTCU-AZURE-X64-REHEARSAL-LANE-PROOF.js';

const passLines = ['install', 'first-window', 'no-wsl', 'doctor', 'atelier'].map(id => JSON.stringify({
  id, result: 'pass', ms: 1,
  sha256: '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e',
  ...(id === 'doctor' ? { rc: 0 } : {}),
  ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 1 } } : {}),
}));

function initRepo(repo: string): string {
  mkdirSync(repo, { recursive: true });
  const git = (...argv: string[]) => execFileSync('git', argv, {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Simulation',
      GIT_AUTHOR_EMAIL: 'simulation@example.invalid',
      GIT_COMMITTER_NAME: 'Simulation',
      GIT_COMMITTER_EMAIL: 'simulation@example.invalid',
    },
  }).trim();
  git('init', '-q');
  writeFileSync(join(repo, 'sample'), 'base');
  git('add', 'sample');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
  writeFileSync(join(repo, 'sample'), 'change');
  git('commit', '-qam', 'change');
  return git('rev-parse', 'HEAD');
}

export async function proveRehearsalE1(root: string) {
  const repo = join(root, 'repo');
  const head = initRepo(repo);

  // 1. Failover from unreachable Parallels x64 host to Azure x64 without skipping any round.
  const failoverRoot = join(root, 'failover');
  mkdirSync(failoverRoot, { recursive: true });
  const failoverArgs = replay(failoverRoot, 201, passLines);
  const templateHost = failoverArgs.hosts.find(h => !h.hq)!;
  const failoverHosts = [
    { ...templateHost, host: 'parallels-x64', tags: [...templateHost.tags, 'cloud:azure', 'arch:x86_64', 'lane:rtcu-rehearsal'] },
    { ...templateHost, host: 'azure-x64', tags: [...templateHost.tags, 'cloud:azure', 'arch:x86_64', 'lane:rtcu-rehearsal'] },
  ];
  const probed: string[] = [];
  const deployedHosts: string[] = [];
  let failoverActive = 0;
  let failoverOverlap = 0;

  const original = lane.runRehearsal;
  let spy = spyOn(lane, 'runRehearsal').mockImplementation(input => original({
    ...input,
    hosts: failoverHosts,
    transport(alias: string, dir: string) {
      const base = replay(failoverRoot, 201, passLines).transport('host-a', dir);
      return {
        ...base,
        async probe() {
          probed.push(alias);
          if (alias === 'parallels-x64') throw new Error('EHOSTUNREACH: parallels-x64 unreachable');
        },
        async deploy(steps, settings) {
          failoverActive++;
          if (failoverActive > 1) failoverOverlap++;
          deployedHosts.push(alias);
          await base.deploy(steps, settings);
        },
        async stop() {
          const stopped = await base.stop();
          failoverActive--;
          return stopped;
        },
      };
    },
  }));

  let failoverOut: { result: string; host: string; rounds: { result: string; receipt?: { host: string } }[] };
  try {
    const output: string[] = [];
    const command = new Command('land');
    registerWinReceiptCommands(command, { root: failoverRoot, repo }, line => output.push(line));
    await command.parseAsync(
      ['win-receipt', 'rehearsal', String(failoverArgs.pr), '--head', head, '--scenario', failoverArgs.scenario],
      { from: 'user' },
    );
    failoverOut = JSON.parse(output.join(''));
  } finally {
    spy.mockRestore();
  }

  const azureHostHash = createHash('sha256').update('azure-x64').digest('hex');
  assert.equal(failoverOut.result, 'pass');
  assert.equal(failoverOut.host, 'azure-x64');
  assert.equal(failoverOut.rounds.length, 3);
  assert.deepEqual(failoverOut.rounds.map(r => r.result), ['pass', 'pass', 'pass']);
  assert.deepEqual(failoverOut.rounds.map(r => r.receipt?.host), [azureHostHash, azureHostHash, azureHostHash]);
  assert.equal(failoverOverlap, 0);
  assert.equal(failoverActive, 0);
  assert(probed.includes('parallels-x64'));
  assert.deepEqual(deployedHosts, ['azure-x64', 'azure-x64', 'azure-x64']);

  // 2. Simultaneous submissions targeting the same VM queue rather than returning blocked, with zero overlap.
  const queueRoot = join(root, 'queue');
  mkdirSync(queueRoot, { recursive: true });
  const queueArgs = replay(queueRoot, 202, passLines);
  const queueHosts = [
    { ...templateHost, host: 'azure-x64', tags: [...templateHost.tags, 'cloud:azure', 'arch:x86_64', 'lane:rtcu-rehearsal'] },
  ];
  let active = 0;
  let overlap = 0;
  let starts = 0;
  let unblockedAfterRelease = 0;

  spy = spyOn(lane, 'runRehearsal').mockImplementation(input => original({
    ...input,
    hosts: queueHosts,
    transport(alias: string, dir: string) {
      const base = replay(queueRoot, 202, passLines).transport('host-a', dir);
      return {
        ...base,
        async deploy(steps, settings) {
          if (active === 0) unblockedAfterRelease++;
          starts++;
          active++;
          if (active > 1) overlap++;
          await new Promise(resolveDelay => setTimeout(resolveDelay, 5));
          await base.deploy(steps, settings);
        },
        async stop() {
          const stopped = await base.stop();
          active--;
          return stopped;
        },
      };
    },
  }));

  const invokeCli = async (pr: number) => {
    const output: string[] = [];
    const command = new Command('land');
    registerWinReceiptCommands(command, { root: queueRoot, repo }, line => output.push(line));
    await command.parseAsync(
      ['win-receipt', 'rehearsal', String(pr), '--head', head, '--scenario', queueArgs.scenario],
      { from: 'user' },
    );
    return JSON.parse(output.join('')) as { result: string; rounds: { result: string }[] };
  };

  let concurrentResults: { result: string; rounds: { result: string }[] }[];
  try {
    concurrentResults = await Promise.all([invokeCli(202), invokeCli(203), invokeCli(204)]);
  } finally {
    spy.mockRestore();
  }

  assert.equal(concurrentResults.length, 3);
  for (const res of concurrentResults) {
    assert.equal(res.result, 'pass');
    assert.equal(res.rounds.length, 3);
    assert.deepEqual(res.rounds.map(r => r.result), ['pass', 'pass', 'pass']);
  }
  assert.equal(starts, 9);
  assert.equal(unblockedAfterRelease, 9);
  assert.equal(overlap, 0);
  assert.equal(active, 0);
  assert(!existsSync(join(queueRoot, 'rtcu-rehearsal/rehearsal.lock')));
  assert(!existsSync(join(queueRoot, 'rtcu-rehearsal/rehearsal.active')));

  const journals = readdirSync(join(queueRoot, 'rtcu-rehearsal')).filter(name => name.startsWith('run-'));
  assert.equal(journals.length, 3);
  for (const name of journals) {
    const saved = JSON.parse(readFileSync(join(queueRoot, 'rtcu-rehearsal', name, 'lane.json'), 'utf8')) as {
      result: string;
      rounds: { result: string }[];
    };
    assert.equal(saved.result, 'pass');
    assert.equal(saved.rounds.length, 3);
  }

  // 3. Existing pinned proof still holds.
  const pinnedRoot = join(root, 'pinned');
  mkdirSync(pinnedRoot, { recursive: true });
  const pinned = await proveRehearsal(pinnedRoot);
  assert.equal(pinned.runs, 3);
  assert.equal(pinned.overlap, 0);
  assert.equal(pinned.competing, 'blocked');
  assert.equal(pinned.failure, 'retained-lock');

  return {
    failoverHost: failoverOut.host,
    failoverRounds: failoverOut.rounds.length,
    queuedRuns: concurrentResults.length,
    totalRounds: starts,
    overlap,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-RTCU-AZURE-X64-REHEARSAL-LANE-E1',
  title: 'Rehearsal lane fails over to next matching x64 host without skipping rounds and queues concurrent requests with zero overlap',
  async run(ctx) {
    ctx.recorder.event('rtcu.rehearsal.e1', await proveRehearsalE1(ctx.universeRoot));
    return { ok: true };
  },
}];
