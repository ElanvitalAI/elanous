import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import type { SshPort } from '../../../kit/host-readiness/live.js';
import { liveApply } from '../../../kit/host-readiness/normalize.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { permFact, roomy, world } from '../ops/host-readiness-sandbox.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50926', title: 'Repair the already selected second checkout before placing work',
  async run(ctx) {
    const policy = loadReadinessPolicy();
    const expected = loadFleetConductorPolicy().placement.repoUrl;
    const home = join(ctx.universeRoot, 'remote');
    const first = join(home, policy.repoPaths[0]!);
    const second = join(home, policy.repoPaths[1]!);
    mkdirSync(join(second, 'node_modules'), { recursive: true });
    const git = (args: string[]) => spawnSync('git', ['-C', second, ...args], { encoding: 'utf8' });
    if (git(['init', '-q']).status !== 0 || git(['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', 'init']).status !== 0)
      return simWorldFailure('setup: expected initialized checkout, observed git failure');
    // A local origin makes even the erroneous bootstrap complete without external network access.
    const bare = join(ctx.universeRoot, 'origin.git');
    if (git(['branch', '-M', 'main']).status !== 0 || spawnSync('git', ['clone', '--bare', '-q', second, bare]).status !== 0)
      return simWorldFailure('setup: expected local origin, observed git failure');
    const gitConfig = join(ctx.universeRoot, 'gitconfig');
    writeFileSync(gitConfig, `[url "file://${bare}"]\n\tinsteadOf = ${expected}\n`);
    const bun = join(home, '.bun/bin/bun');
    mkdirSync(join(home, '.bun/bin'), { recursive: true });
    writeFileSync(bun, '#!/bin/sh\nexit 0\n'); chmodSync(bun, 0o755);
    const host = 'msb1-origin-sim';
    const fact = permFact(host, { paid: true, paidApproved: true, tags: ['billing:fixed', 'role:gate', 'role:test', 'role:test-shard', 'role:hand'] });
    const now = new Date(), epoch = Math.floor(now.getTime() / 1000);
    const ledger: { row?: ReadinessRow } = {};
    let probes = 0, repairs = 0;
    const ssh: SshPort = async (_host, script) => {
      const probe = script.includes('origin_url=');
      if (probe) probes++; else repairs++;
      const lines = probe ? script.split('\n').filter(l => l.includes('repo=$R') || l.includes('origin_url=') || l.includes('git_shared_stray=') || l.includes('head_epoch=' )).join('\n') : script;
      const run = spawnSync('bash', ['-c', lines], { encoding: 'utf8', env: { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: gitConfig, GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0' } });
      const base = { tailnet: 'ok', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0', modules: second, native: 'ok', disk_free_kb: '209715200', mem_total_kb: '33554432', root_free_kb: '209715200', tailnet_name: 'ok', data_disk: 'ok', gate_runtime: 'ok', gate_mirror: 'ok', pty_spawn: 'ok', brain_auth: 'ok', remote_peer: 'ok', impl_role: 'ok', worker_identity: 'ok', gh: 'ok', codex: 'ok', eln_version: '0.4.25', epoch: String(epoch) };
      return { status: run.status, stdout: probe ? `${Object.entries(base).map(([k, v]) => `${k}=${v}`).join('\n')}\n${run.stdout}` : run.stdout, stderr: run.stderr, startMs: now.getTime(), endMs: now.getTime() };
    };
    const writeRows = (rows: readonly { host: string; row: ReadinessRow }[]) => { ledger.row = rows[0]?.row; return rows.length; };
    const admitted = () => hostsFor('ta-launch', { facts: world([{ ...fact, readiness: ledger.row }]), capacity: null, probe: roomy });
    const opts = { hosts: [fact], now: () => now, tipEpoch: epoch, tabRoots: { root: ctx.universeRoot, seatRoot: ctx.universeRoot }, ssh, writeRows };
    await sweepStep(ctx.universeRoot, opts);
    const blocked = admitted();
    const wasMissing = !ledger.row?.passed?.includes('work_tree');
    const result = await sweepStep(ctx.universeRoot, { ...opts, apply: liveApply(policy, ssh, home) });
    const origin = git(['config', '--get', 'remote.origin.url']).stdout.trim();
    const placed = admitted();
    const failures: string[] = [];
    if (!wasMissing || blocked.length !== 0) failures.push(`E1: expected missing origin and no placement, observed missing=${wasMissing} placement=${JSON.stringify(blocked)}`);
    if (origin !== expected || existsSync(first) || JSON.stringify(placed) !== JSON.stringify([host])) failures.push(`C1: expected second origin=${expected}, first absent, placement=[${host}]; observed origin=${origin || '<missing>'}, first exists=${existsSync(first)}, placement=${JSON.stringify(placed)}`);
    if (origin !== expected || !ledger.row?.passed?.includes('work_tree') || probes < 3 || repairs < 1 || !Array.isArray(result.unverified) || result.unverified.length !== 0) failures.push(`U1: expected repaired second origin=${expected}, work_tree passed, re-probe and verified; observed origin=${origin || '<missing>'}, work_tree=${ledger.row?.passed?.includes('work_tree') ?? false}, probes=${probes}, repairs=${repairs}, unverified=${JSON.stringify(result.unverified)}`);
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
