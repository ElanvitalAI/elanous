import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { elanousInvocation } from '../../../instance/spawn-elanous.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { readResOpsLedger } from '../../../kit/res-ops/actor-ledger.js';
import { isSharedMeshCheckArgv, isSharedMeshRepairArgv, runSharedMeshRepair } from '../../../kit/res-ops/worker-ssh-mesh.js';
import { caseDomain, reconcileDetector } from '../../../guardian-agent/ladder.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { runStateConverge, type ConvergePorts, type ConvergeSpec } from '../../../loop-agent/v3/state-converge.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const GUARDIAN_DIR = join(REPO, 'graphs', 'loop-agents', 'guardian');
const INSTALL = ['.local', 'share', 'elanous', 'bin', 'elanous'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKER-MESH-HAS-A-REPAIR',
  title: 'Guardian repairs broken worker SSH mesh on own rights or opens one incident with the missing right',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'mesh-repair');
    mkdirSync(root, { recursive: true });
    const self = `hq-${ctx.seed}`;
    const repairable = `minim5-${ctx.seed}`;
    const missingPerm = `denied-${ctx.seed}`;
    const retiring = `retiring-${ctx.seed}`;
    const offHost = `off-${ctx.seed}`;
    const allTargets = [repairable, missingPerm, retiring, offHost];

    // 1. Lint shipped guardian baseline YAML and verify worker-ssh-mesh declares both check and repair.
    const lint = lintAgentDir(GUARDIAN_DIR);
    if (lint.errors.length || !lint.compiled) return simWorldFailure(`guardian YAML lint failed: ${lint.errors.join('; ')}`);
    const hostBaselineSub = lint.compiled.subs.find(s => s.id === 'host-baseline');
    const spec = hostBaselineSub?.stateConverge as ConvergeSpec | undefined;
    const item = spec?.items.find(i => i.id === 'worker-ssh-mesh');
    const det = hostBaselineSub?.detectors?.find(d => d.id === 'baseline-drift');
    if (!spec || !item || !det) return simWorldFailure('worker-ssh-mesh item or baseline-drift detector missing');
    if (item.sense.kind !== 'run' || !isSharedMeshCheckArgv(item.sense.argv)) {
      return simWorldFailure('worker-ssh-mesh sense must invoke shared res mesh-check');
    }
    if (!item.fix || item.fix.kind !== 'run' || !isSharedMeshRepairArgv(item.fix.argv)) {
      return simWorldFailure('worker-ssh-mesh fix must invoke shared res mesh-repair');
    }

    // 2. Fake universe: bin/ssh, bin/ssh-keygen, bin/ssh-keyscan, policy.json, and installed elanous wrapper.
    const binDir = join(root, 'bin');
    const opsRoot = join(root, 'ops');
    const stateRoot = join(root, 'guardian-state');
    const policy = join(root, 'policy.json');
    const authMarker = join(root, 'authorized_keys_present');
    mkdirSync(binDir, { recursive: true });
    mkdirSync(opsRoot, { recursive: true });
    mkdirSync(stateRoot, { recursive: true });

    writeFileSync(policy, JSON.stringify({
      hosts: {
        [self]: { health: 'healthy', registryHealth: 'ready', roles: ['test'], hq: true },
        [repairable]: { health: 'healthy', registryHealth: 'ready', roles: ['test'] },
        [missingPerm]: { health: 'healthy', registryHealth: 'ready', roles: ['test'] },
        [retiring]: { health: 'healthy', registryHealth: 'ready', roles: ['test'], state: 'retired' },
        [offHost]: { health: 'unhealthy', registryHealth: 'down', roles: ['test'] },
      },
    }));

    writeFileSync(join(binDir, 'ssh'), [
      '#!/bin/sh',
      'direct=; dest=; cmd=;',
      'for a; do [ "$a" = -- ] && direct=1; dest=$cmd; cmd=$a; done',
      'if [ -z "$direct" ]; then HOME="${HOME%/*}/$dest" exec sh -c "$cmd"; fi',
      'while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done',
      'peer="$2"; host="${HOME##*/}"',
      'case "$host" in',
      `  ${missingPerm}) if [ ! -f "${authMarker}" ]; then echo "Permission denied (publickey)." >&2; exit 255; fi ;;`,
      'esac',
      'kh="$HOME/.ssh/known_hosts"',
      'if [ ! -f "$kh" ] || ! grep -q "^${peer} " "$kh"; then',
      '  echo "Host key verification failed." >&2',
      '  exit 255',
      'fi',
      'exit 0',
      '',
    ].join('\n'), { mode: 0o755 });

    writeFileSync(join(binDir, 'ssh-keygen'), [
      '#!/bin/sh',
      'if [ "$1" = -F ]; then',
      '  kh="$HOME/.ssh/known_hosts"',
      '  [ -f "$kh" ] && grep -q "^$2 " "$kh"',
      '  exit $?',
      'fi',
      'exit 0',
      '',
    ].join('\n'), { mode: 0o755 });

    writeFileSync(join(binDir, 'ssh-keyscan'), [
      '#!/bin/sh',
      'peer=""; for a; do peer="$a"; done',
      'echo "$peer ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISimHostKey"',
      '',
    ].join('\n'), { mode: 0o755 });

    for (const host of [self, ...allTargets]) {
      mkdirSync(join(root, host, '.ssh'), { recursive: true });
      mkdirSync(join(root, host, '.elanous-hq'), { recursive: true });
      writeFileSync(join(root, host, '.elanous-hq', 'host'), `${host}\n`);
      writeFileSync(join(root, host, '.ssh', 'authorized_keys'), 'ssh-ed25519 AAAA existing-key\n');
      writeFileSync(join(root, host, '.ssh', 'id_ed25519'), 'EXISTING-PRIVATE-KEY\n');
      const bin = join(root, host, ...INSTALL);
      mkdirSync(join(bin, '..'), { recursive: true });
      writeFileSync(bin, '#!/bin/sh\nexec "$SIM_BUN" "$SIM_CLI" "$@"\n');
      chmodSync(bin, 0o755);
    }
    writeFileSync(join(root, missingPerm, '.ssh', 'known_hosts'), `${self} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISimHostKey\n`);

    const envFor = (host: string): NodeJS.ProcessEnv => Object.assign({} as NodeJS.ProcessEnv, {
      HOME: join(root, host),
      PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      ELANOUS_STATE_DIR: opsRoot,
      ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(opsRoot),
      ELANOUS_CONFIG_DIR: join(root, 'config'),
      RESOURCE_FACTS_POLICY: policy,
      RESOURCE_FACTS_LEDGER: join(root, 'world.jsonl'),
    });

    const sent: Record<string, string> = {};
    const posts: Array<{ key: string; to: string; body: string }> = [];
    let currentAt = '2026-12-25T00:00:00.000Z';

    const makePorts = (): ConvergePorts => ({
      at: currentAt,
      nowMs: Date.parse(currentAt),
      stateRoot,
      selfHost: () => self,
      ledgerHosts: () => allTargets,
      sent,
      mark: (k, v) => { if (v) sent[k] = v; else delete sent[k]; },
      post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; },
      ladder: (detId, obs, o) => {
        const d = hostBaselineSub?.detectors?.find(x => x.id === detId);
        if (!d) return;
        reconcileDetector({
          sub: { id: 'host-baseline', name: '기준선관' },
          det: d,
          obs,
          ports: {
            stateRoot,
            now: new Date(currentAt),
            l0: 'OP',
            by: 'GUARDIAN',
            post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; },
          },
          complete: o.complete,
          ownCard: o.ownCard,
        });
      },
      exec: (t, program) => {
        if (t.id === offHost) return null; // E1: off/unreachable host
        const inv = elanousInvocation([], { cwd: REPO, stateDir: opsRoot, env: envFor(t.id) });
        const r = spawnSync('python3', ['-'], {
          input: program,
          encoding: 'utf8',
          timeout: 20_000,
          cwd: REPO,
          env: { ...inv.env, SIM_BUN: inv.command, SIM_CLI: inv.args[0] },
        });
        return r.status === 0 ? r.stdout : null;
      },
    });

    // Pass 1: repairable host converges, missing-permission host opens 1 incident, retiring/off hosts are pinned.
    const pass1 = runStateConverge({ ...spec, items: [item] }, makePorts());
    const rRepair = pass1.results.find(r => r.target === repairable && r.item === 'worker-ssh-mesh');
    const rDenied = pass1.results.find(r => r.target === missingPerm && r.item === 'worker-ssh-mesh');
    const rRetiring = pass1.results.find(r => r.target === retiring && r.item === 'worker-ssh-mesh');

    ctx.recorder.event('pass1', {
      repair: rRepair?.status,
      denied: rDenied?.status,
      retiring: rRetiring?.status,
      unreachable: pass1.unreachable,
      posts: posts.length,
    });

    // Check 1 (U1 + C1): live host with broken mesh is repaired on guardian's own rights.
    if (rRepair?.before !== false || rRepair.status !== 'converged' || rRepair.after !== true) {
      return simWorldFailure(`expected ${repairable} to converge from false to true, got ${JSON.stringify(rRepair)}`);
    }
    const khContent = readFileSync(join(root, repairable, '.ssh', 'known_hosts'), 'utf8');
    if (!khContent.includes(`${self} ssh-ed25519`)) {
      return simWorldFailure(`expected known_hosts on ${repairable} to be repaired for ${self}`);
    }

    // Check 2: No repair introduced new permissions or keys.
    for (const host of allTargets) {
      if (readFileSync(join(root, host, '.ssh', 'authorized_keys'), 'utf8') !== 'ssh-ed25519 AAAA existing-key\n') {
        return simWorldFailure(`authorized_keys was modified on ${host}`);
      }
      if (readFileSync(join(root, host, '.ssh', 'id_ed25519'), 'utf8') !== 'EXISTING-PRIVATE-KEY\n') {
        return simWorldFailure(`id_ed25519 was modified on ${host}`);
      }
    }

    // Check 3 (C1): Missing permission opens exactly ONE incident identifying that permission; no "수렴 수단 없음" emails.
    if (rDenied?.status !== 'denied' || !rDenied.why.includes('authorized_keys')) {
      return simWorldFailure(`expected ${missingPerm} to report denied with missing right, got ${JSON.stringify(rDenied)}`);
    }
    if (posts.some(p => p.body.includes('수렴 수단 없음'))) {
      return simWorldFailure(`unexpected no-convergence-mechanism email: ${JSON.stringify(posts)}`);
    }
    const cases1 = readCases(stateRoot, caseDomain('host-baseline'));
    const deniedCases1 = cases1.filter(c => c.subject === `${missingPerm}:worker-ssh-mesh`);
    if (deniedCases1.length !== 1 || deniedCases1[0]!.state !== 'escalated' || !deniedCases1[0]!.history.some(h => h.why.includes('authorized_keys'))) {
      return simWorldFailure(`expected 1 escalated incident with missing right, got ${JSON.stringify(deniedCases1)}`);
    }

    // Check 4 (E1): Host being returned (draining) or off is pinned (not repaired, no incident).
    if (!pass1.unreachable.includes(offHost) || pass1.results.some(r => r.target === offHost)) {
      return simWorldFailure(`expected ${offHost} to be unreachable/pinned, got ${JSON.stringify(pass1.unreachable)}`);
    }
    if (rRetiring?.status !== 'not-measured' || !rRetiring.why.includes('pinned')) {
      return simWorldFailure(`expected ${retiring} to be pinned (not-measured), got ${JSON.stringify(rRetiring)}`);
    }
    if (cases1.some(c => c.subject.startsWith(`${retiring}:`) || c.subject.startsWith(`${offHost}:`))) {
      return simWorldFailure(`expected no incidents for pinned hosts, got ${JSON.stringify(cases1)}`);
    }
    const directPinned = runSharedMeshRepair(['--actor', 'GUARDIAN', '--host', retiring, '--peer', self], {
      stateRoot: opsRoot,
      deps: { facts: resourceFacts({ policyFile: policy, ledgerPath: join(root, 'world.jsonl') }) },
    });
    if (directPinned.ok || !directPinned.pinned) {
      return simWorldFailure(`expected direct repair on returning host to be pinned, got ${JSON.stringify(directPinned)}`);
    }

    // Pass 2 (7h later — beyond card_every_h=6): repairable host stays ok with 0 repairs; missing-permission host sends 0 new emails and opens 0 new incidents.
    const deniedPostsAfterPass1 = posts.filter(p => p.key.includes(missingPerm) || p.body.includes(missingPerm)).length;
    currentAt = '2026-12-25T07:00:00.000Z';
    const pass2 = runStateConverge({ ...spec, items: [item] }, makePorts());
    const rRepair2 = pass2.results.find(r => r.target === repairable && r.item === 'worker-ssh-mesh');
    const cases2 = readCases(stateRoot, caseDomain('host-baseline'));
    const repairableRepairs = readResOpsLedger(opsRoot).entries.filter(e => e.action === 'host-maint.mesh-repair' && e.target === repairable);
    const deniedPostsAfterPass2 = posts.filter(p => p.key.includes(missingPerm) || p.body.includes(missingPerm)).length;

    if (rRepair2?.status !== 'ok' || repairableRepairs.length !== 1) {
      return simWorldFailure(`expected ${repairable} to stay ok on pass 2 with 1 total repair, got ${JSON.stringify({ rRepair2, repairs: repairableRepairs.length })}`);
    }
    if (deniedPostsAfterPass2 !== deniedPostsAfterPass1) {
      return simWorldFailure(`expected no repeated emails for ${missingPerm} on pass 2, got ${deniedPostsAfterPass2 - deniedPostsAfterPass1} new posts`);
    }
    if (cases2.filter(c => c.subject === `${missingPerm}:worker-ssh-mesh`).length !== 1) {
      return simWorldFailure(`expected still 1 incident after pass 2, got ${JSON.stringify(cases2)}`);
    }

    // Pass 3: out-of-band permission grant resolves the open incident cleanly.
    writeFileSync(authMarker, 'granted\n');
    currentAt = '2026-12-25T08:00:00.000Z';
    const pass3 = runStateConverge({ ...spec, items: [item] }, makePorts());
    const rDenied3 = pass3.results.find(r => r.target === missingPerm && r.item === 'worker-ssh-mesh');
    const cases3 = readCases(stateRoot, caseDomain('host-baseline'));
    const resolvedCase = cases3.find(c => c.subject === `${missingPerm}:worker-ssh-mesh`);
    if (rDenied3?.status !== 'ok' || resolvedCase?.state !== 'resolved') {
      return simWorldFailure(`expected ${missingPerm} incident to resolve once fixed, got ${JSON.stringify({ rDenied3, resolvedCase })}`);
    }

    ctx.recorder.event('mesh-repair.verified', {
      repaired: repairable,
      incidentHost: missingPerm,
      pinnedHosts: [retiring, offHost],
      postsTotal: posts.length,
      resolved: true,
    });
    return { ok: true };
  },
}];
