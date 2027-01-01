// SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W2-REST-U1 — Fresh machine preparation and recovery complete without login files, keys, ports, or skipping think
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { ReadyExit, ReadyResult } from '../../../kit/spot-ready/index.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { liveRealWork, prepareMachine } from '../../../res-graphs/machine-prepare.js';
import { recoverMachines } from '../../../res-graphs/machine-recovery.js';
import { notePreparation, preparations, stuckKinds } from '../../../res-graphs/stuck-preparation.js';
import { editFactsPolicy, emptyFleet, saveFleet } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string | undefined, ...args: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
};

function setupFreshGuest(root: string, name: string) {
  const dir = mkdtempSync(join(root, `${name}-`));
  const home = join(dir, 'home');
  const hq = join(dir, 'hq.git');
  const repo = join(home, 'source', 'repo');
  const bin = join(home, '.bun', 'bin');
  const relayLog = join(dir, 'relay-calls.log');
  mkdirSync(repo, { recursive: true });
  mkdirSync(bin, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), 'init\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-qm', 'init');
  git(repo, 'config', 'user.name', 'capsule');
  git(repo, 'config', 'user.email', 'capsule@example.invalid');
  git(undefined, 'clone', '-q', '--bare', repo, hq);
  writeFileSync(
    join(bin, 'eln'),
    `#!/bin/sh\necho "$*" >> ${JSON.stringify(relayLog)}\necho '{"ok":true,"turns":1,"answer":"ok"}'\n`,
    { mode: 0o755 },
  );
  const sshCommands: string[] = [];
  let brainQueries = 0;
  const work = liveRealWork({
    hqRepo: () => hq,
    repoDir: '$HOME/source/repo',
    brain: () => ++brainQueries === 1 ? null : 'claude',
    timeoutMs: 20_000,
    ssh: async (_host, script) => {
      sshCommands.push(script);
      const r = spawnSync('bash', ['-s'], {
        input: script,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', NODE_ENV: process.env.NODE_ENV },
      });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 };
    },
  });
  return { dir, home, hq, repo, relayLog, sshCommands, work, brainQueries: () => brainQueries };
}

function hasForbiddenState(home: string, sshCommands: readonly string[]): string | null {
  const forbiddenPaths = [
    '.claude', '.codex', '.gemini', '.ssh',
    '.config/gcloud', '.aws', '.elanous/auth.json',
  ];
  for (const rel of forbiddenPaths) {
    if (existsSync(join(home, rel))) return `forbidden path created: ${rel}`;
  }
  const top = readdirSync(home);
  if (top.some(n => /login|token|key|secret/i.test(n))) return `forbidden home entry: ${top.join(',')}`;
  const joined = sshCommands.join('\n');
  if (/ssh-keygen|nc\s+-l|ufw\s+allow|iptables/i.test(joined)) return 'forbidden key/port command executed';
  return null;
}

import { mainScenarios } from './GOAL-LAND-REPAIR-61740-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W2-REST-U1',
    title: 'Fresh machine preparation and recovery complete without login files, keys, ports, or skipping think',
    async run(ctx) {
      const checks: Record<string, boolean> = {};
      const failures: string[] = [];
      const recReasons: string[] = [];

      // 1. Fresh machine preparation through prepareMachine + liveRealWork + stuck-preparation
      mkdirSync(ctx.universeRoot, { recursive: true });
      const prepDir = mkdtempSync(join(ctx.universeRoot, 'prep-'));
      const guest = setupFreshGuest(ctx.universeRoot, 'fresh-prep');
      try {
        const stopDir = join(prepDir, 'spot-workers');
        mkdirSync(stopDir, { recursive: true });

        // Seed two prior no-answer stops at think for gcp/elanous-hq-golden so stuckKinds detects the stuck kind
        const t0 = Date.parse('2026-12-23T01:00:00Z');
        notePreparation(stopDir, {
          host: 'spot-gcp-prior-1', kind: 'gcp/elanous-hq-golden', prep: 'prep-v1',
          at: new Date(t0).toISOString(), exit: 'limited',
          gaveUp: [{ step: 'think', code: 'no-answer', why: 'relay: unreachable · timed out' }],
        });
        notePreparation(stopDir, {
          host: 'spot-gcp-prior-2', kind: 'gcp/elanous-hq-golden', prep: 'prep-v1',
          at: new Date(t0 + 60_000).toISOString(), exit: 'limited',
          gaveUp: [{ step: 'think', code: 'no-answer', why: 'relay: unreachable · timed out' }],
        });
        const beforeStuck = stuckKinds(preparations(stopDir));
        checks.priorStuckDetected = beforeStuck.length === 1 && beforeStuck[0]!.step === 'think' && beforeStuck[0]!.code === 'no-answer';

        let recorded: (ReadyResult & { host: string; exit: ReadyExit }) | undefined;
        const prep = await prepareMachine(prepDir, { host: 'spot-gcp-fresh-1', kind: 'spot', roles: ['gate', 'test', 'hand'], laters: 0 }, {
          now: () => Date.now(),
          steps: {
            detect: async () => null,
            source: async () => null,
            versions: async () => null,
            logins: async () => null,
            check: async () => null,
            think: async () => guest.work.think('spot-gcp-fresh-1'),
            commit: async () => guest.work.commit('spot-gcp-fresh-1'),
            store: async () => guest.work.store('spot-gcp-fresh-1'),
            register: async () => null,
          },
          record: row => {
            recorded = row;
            notePreparation(stopDir, {
              ...row, kind: 'gcp/elanous-hq-golden', prep: 'prep-v1',
              at: new Date(t0 + 180_000).toISOString(),
            });
          },
        });
        const afterStuck = stuckKinds(preparations(stopDir));

        checks.prepareReady = prep.exit === 'ready' && recorded?.exit === 'ready';
        checks.prepareRolesKept = JSON.stringify(prep.roles) === JSON.stringify(['gate', 'test', 'hand']);
        checks.prepareNoGaveUp = prep.gaveUp.length === 0;
        const repairedThink = prep.repaired.find(row => row.step === 'think' && row.code === 'no-brain');
        checks.prepareBrainRetried = guest.brainQueries() === 2 && !!repairedThink;
        const graphDir = join(prepDir, 'graph-runs', 'spot-ready');
        const graphFiles = readdirSync(graphDir).filter(file => file.endsWith('.json'));
        const graph = graphFiles.length === 1 ? JSON.parse(readFileSync(join(graphDir, graphFiles[0]!), 'utf8')) as { nodes: Array<{ nodeId: string; output?: string }> } : undefined;
        const outcomes = graph?.nodes.filter(node => node.nodeId === repairedThink?.step).map(node => JSON.parse(node.output ?? '{}').outcome);
        checks.prepareThinkRetryGraph = JSON.stringify(outcomes) === JSON.stringify(['repair', 'ok']);
        checks.prepareThinkRan = existsSync(guest.relayLog) && readFileSync(guest.relayLog, 'utf8').includes('brain relay try claude --json');
        checks.prepareNoForbidden = hasForbiddenState(guest.home, guest.sshCommands) === null;
        checks.stuckCleared = afterStuck.length === 0;
      } finally {
        rmSync(guest.dir, { recursive: true, force: true });
        rmSync(prepDir, { recursive: true, force: true });
      }

      // 2. Fresh machine recovery through recoverMachines -> executeMachine -> salvage -> repair -> verify -> onboardSpotWorker -> prepareMachine
      const recDir = mkdtempSync(join(ctx.universeRoot, 'rec-'));
      const recGuest = setupFreshGuest(ctx.universeRoot, 'fresh-rec');
      const ledgerPath = resourceLedgerPath(recDir);
      const policyFile = join(recDir, 'facts.json');
      const world = spotWorld(recDir, {
        now: new Date('2026-12-23T02:00:00Z'),
        worldLedgerPath: ledgerPath,
        placedBatches: () => ({}),
        lease: async () => ({ ok: true, detail: '' }),
        relay: {
          hqUrl: () => ({ url: 'http://100.64.0.1:7841', why: 'serving' }),
          writeUrl: async () => ({ ok: true, detail: 'ok' }),
          renew: async () => ({ ok: true, detail: 'renewed' }),
          status: async () => ({ ok: true, detail: 'ok' }),
        },
      });
      try {
        const d = world.deps();
        const host = 'rec-fresh-1';
        d.deskJobs = () => [];
        d.tryWork = recGuest.work;
        d.onboardSafety = { sourceTree: d.onboardSafety!.sourceTree };
        d.facts.register = (name, row) => editFactsPolicy(policyFile, rows => { rows[name] = row; });
        const ms = Date.now(), epoch = Math.floor(ms / 1000);
        const { maxPatchLag, mirrorMaxMainAgeS } = loadReadinessContract();
        d.readiness = {
          policyFile,
          tipEpoch: epoch,
          role: { hqVersion: '0.4.32', maxPatchLag, mirrorMaxMainAgeS, main: null },
          ssh: async () => ({
            status: 0, startMs: ms, endMs: ms, stderr: '',
            stdout: [
              'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok',
              'gh=ok', 'codex=ok', 'eln_version=0.4.32',
              'repo=/work', 'modules=/work', 'native=ok', 'disk_free_kb=209715200', 'mem_total_kb=33554432',
              'root_free_kb=209715200', 'data_disk=ok', 'tailnet_name=ok', 'tailnet_addrs=192.0.2.1', 'remote_peer=ok',
              'gate_mirror=ok', 'pty_spawn=ok', 'gate_runtime=ok', 'work_tree=true',
              'origin_url=https://example.invalid/sim.git', 'git_name=sim', 'git_email=sim@example.invalid',
              'gate_mirror_main=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'gate_mirror_main_epoch=1000', 'gate_mirror_now=1001',
              'epoch=' + epoch, 'head_epoch=' + epoch,
            ].join('\n'),
          }),
        };
        const hosts = () => resourceFacts({ ledgerPath, policyFile, fresh: true }).hosts;
        mkdirSync(join(recDir, 'machine-lifecycle'), { recursive: true });
        await setOpsValue({ key: 'machine-lifecycle.yaml#recovery_min', value: 1, by: 'GUARDIAN', why: 'Sim' }, { stateRoot: recDir });
        const offer = d.policy.replaceOffers.find(o => o.market === 'on-demand')!;
        if (d.policy.onboard.hand && offer.imageFamily) {
          const proofDir = join(d.root, 'spot-workers', d.policy.onboard.hand.proofDir);
          mkdirSync(proofDir, { recursive: true });
          writeFileSync(join(proofDir, `${offer.imageFamily.replace(/[^A-Za-z0-9._-]/g, '-')}.json`), JSON.stringify({
            imageFamily: offer.imageFamily, host, batch: 'sim', at: d.now.toISOString(), envelopes: [],
          }));
        }
        const at = d.now.toISOString();
        saveFleet(d, {
          ...emptyFleet(),
          workers: [{
            ...offer, offerId: offer.id, host, instanceId: 'rec-id-1', publicIp: null, tailnetIp: '192.0.2.1',
            hourlyUsd: offer.maxHourlyUsd, state: 'failed', launchedAt: at, stateAt: at, roles: ['hand'],
          }],
        });
        writeFileSync(join(recDir, 'machine-lifecycle', 'ledger.jsonl'), JSON.stringify({
          at, step: 'autopsy', fault: 'verify', old: 'original', fresh: host,
        }) + '\n');

        const plan: { host: string; reason: string; failures: number; action: string }[] = [];
        const failed: string[] = [];
        await recoverMachines(recDir, d, hosts, [], false, plan, failed, recReasons);

        checks.recoverySalvaged = plan.map(p => `${p.host}:${p.action}`).join(',') === `${host}:salvage`;
        checks.recoveryNoFailed = failed.length === 0;
        checks.recoveryWorkerReady = world.fleet().workers[0]?.state === 'ready';
        checks.recoveryHostReady = hosts().find(h => h.host === host)?.registryHealth === 'ready';
        checks.recoveryThinkRan = recGuest.brainQueries() === 2 && existsSync(recGuest.relayLog) && readFileSync(recGuest.relayLog, 'utf8').includes('brain relay try claude --json');
        checks.recoveryNoForbidden = hasForbiddenState(recGuest.home, recGuest.sshCommands) === null;
        if (recReasons.length) {
          const f = hosts().find(h => h.host === host);
          const w0 = world.fleet().workers[0];
          recReasons.push(`worker=${w0?.state}:${w0?.why ?? 'none'}`, `wRoles=${JSON.stringify(w0?.roles)}`, `handHeld=${w0?.handHeld ?? 'none'}`, `roles=${JSON.stringify(f?.roles)}`, `readiness=${JSON.stringify(f?.readiness)}`);
          ctx.recorder.event('recovery.reasons', { recReasons });
        }
      } finally {
        world.restoreEnv();
        rmSync(recGuest.dir, { recursive: true, force: true });
        rmSync(recDir, { recursive: true, force: true });
      }

      const mainRoot = join(ctx.universeRoot, 'main-scene');
      mkdirSync(mainRoot, { recursive: true });
      const mainResult = await mainScenarios[0]!.run({ ...ctx, universeRoot: mainRoot });
      if (!mainResult.ok) return mainResult;

      for (const [name, ok] of Object.entries(checks)) {
        if (!ok) failures.push(name);
      }
      ctx.recorder.event('spot-stuck-think-no-answer-dd0e44-rest-w2', checks);
      return failures.length
        ? simWorldFailure(`checks failed: ${failures.join(', ')}${recReasons.length ? ` (${recReasons.join('; ')})` : ''}`, JSON.stringify({ checks, recReasons }))
        : { ok: true };
    },
  },
];