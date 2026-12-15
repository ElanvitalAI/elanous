import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { elanousInvocation, spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { readResOpsLedger } from '../../../kit/res-ops/actor-ledger.js';
import { isSharedMeshCheckArgv } from '../../../kit/res-ops/worker-ssh-mesh.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { runStateConverge, type ConvergePorts, type ConvergeSpec } from '../../../loop-agent/v3/state-converge.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const AGENT_DIR = join(REPO, 'graphs', 'loop-agents', 'guardian');
const INSTALL = ['.local', 'share', 'elanous', 'bin', 'elanous'];

function fail(reason: string, diff: unknown) {
  return { ok: false as const, reason, diff: JSON.stringify(diff) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKER-HOST-SSH-MESH-5-3',
  title: 'Guardian simulation proves mesh activation through YAML sanitation',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guardian-mesh');
    mkdirSync(root, { recursive: true });
    const self = `hq-${ctx.seed}`;
    const targets = [`worker-a-${ctx.seed}`, `worker-b-${ctx.seed}`];
    const third = `third-${ctx.seed}`;

    // 1. the shipped guardian YAML, compiled by the generic linter
    const lint = lintAgentDir(AGENT_DIR);
    if (lint.errors.length || !lint.compiled) return fail('guardian YAML does not lint', lint.errors);
    const specs = lint.compiled.subs.map(sub => sub.stateConverge).filter((s): s is ConvergeSpec => !!s);
    const meshItems = specs.flatMap(spec => spec.items.filter(item => item.sense.kind === 'run' && isSharedMeshCheckArgv(item.sense.argv)));
    ctx.recorder.event('mesh.yaml-rows', { rows: meshItems.length });
    const spec = specs.find(s => s.items.some(item => meshItems.includes(item)));
    if (!spec || meshItems.length !== 1) return fail('expected one guardian YAML row for the shared mesh op', { rows: meshItems.length });

    const binDir = join(root, 'bin');
    const probesFile = join(root, 'ssh-calls');
    const opsRoot = join(root, 'ops');
    const policy = join(root, 'policy.json');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(policy, JSON.stringify({
      hosts: Object.fromEntries([self, ...targets].map(host => [host, { health: 'healthy', registryHealth: 'ready', roles: ['test'] }])),
    }));
    const ssh = join(binDir, 'ssh');
    writeFileSync(ssh, [
      '#!/bin/sh',
      'printf "%s\\t" "${HOME##*/}" "$@" >> "$SIM_SSH_CALLS"',
      'printf "\\n" >> "$SIM_SSH_CALLS"',
      // `ssh <dest> <command>` (no `--` word) runs the command as <dest> · `ssh … -- <peer> true` is the peer probe itself
      'direct=; for a; do [ "$a" = -- ] && direct=1; dest=$cmd; cmd=$a; done',
      '[ -n "$direct" ] || HOME="${HOME%/*}/$dest" exec sh -c "$cmd"',
      'while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done',
      '[ "$#" -eq 3 ] && [ "$2" = "$SIM_MESH_PEER" ] && [ "$2" != "${HOME##*/}" ] && [ "$3" = true ]',
      '',
    ].join('\n'));
    chmodSync(ssh, 0o755);
    // Ambient NODE_ENV is not this child's (pod-device pattern) — same keys as before, typed as ProcessEnv.
    const envFor = (host: string): NodeJS.ProcessEnv => Object.assign({} as NodeJS.ProcessEnv, {
      HOME: join(root, host), PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      ELANOUS_STATE_DIR: opsRoot, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(opsRoot), ELANOUS_CONFIG_DIR: join(root, 'config'),
      RESOURCE_FACTS_POLICY: policy, RESOURCE_FACTS_LEDGER: join(root, 'world.jsonl'),
      SIM_SSH_CALLS: probesFile, SIM_MESH_PEER: self,
    });
    // Each machine knows its own world name (~/.elanous-hq/host · hq host set), as an installed host does.
    for (const host of [self, third, ...targets]) {
      mkdirSync(join(root, host, '.elanous-hq'), { recursive: true });
      writeFileSync(join(root, host, '.elanous-hq', 'host'), `${host}\n`);
    }
    for (const host of targets) {
      const bin = join(root, host, ...INSTALL);
      mkdirSync(join(bin, '..'), { recursive: true });
      writeFileSync(bin, '#!/bin/sh\nexec "$SIM_BUN" "$SIM_CLI" "$@"\n');
      chmodSync(bin, 0o755);
    }
    const readProbes = () => existsSync(probesFile) ? readFileSync(probesFile, 'utf8').trimEnd().split('\n') : [];
    const at = '2026-12-13T00:00:00.000Z';
    const ports: ConvergePorts = {
      at, nowMs: Date.parse(at), stateRoot: root, ledgerHosts: () => targets, selfHost: () => self, sent: {},
      exec: (t, program) => {
        // Python expands the YAML argv and invokes the installed wrapper. Stamp its child with the same universe as a direct CLI call.
        const invocation = elanousInvocation([], { cwd: REPO, stateDir: opsRoot, env: envFor(t.id) });
        const r = spawnSync('python3', ['-'], {
          input: program, encoding: 'utf8', timeout: 20_000, cwd: REPO,
          env: { ...invocation.env, SIM_BUN: invocation.command, SIM_CLI: invocation.args[0] },
        });
        return r.status === 0 ? r.stdout : null;
      },
      mark: () => {}, post: () => 0, ladder: () => {},
    };
    const converged = runStateConverge({ ...spec, items: meshItems }, ports);
    const statuses = converged.results.map(r => ({ target: r.target, item: r.item, status: r.status }));
    ctx.recorder.event('mesh.converge', { statuses });

    const ledger = readResOpsLedger(opsRoot).entries;
    const rowsOk = ledger.length === targets.length && targets.every(t => ledger.some(row =>
      row.action === 'host-maint.mesh-check' && row.actor === 'GUARDIAN' &&
      row.target === t && row.status === 'ok' && row.detail?.peer === self));
    const probes = readProbes();
    const probesOk = probes.length === targets.length && targets.every(t => probes.some(p => {
      const args = p.split('\t').filter(Boolean);
      return args[0] === t && args.slice(-3).join(' ') === `-- ${self} true`;
    }));
    const convergeOk = targets.every(t => statuses.some(s => s.target === t && s.status === 'ok')) && !statuses.some(s => s.target === self);

    const args = ['--actor', 'GUARDIAN', '--host', targets[0]!, '--peer', self];
    const duplicate = spawnElanousSync(['res', 'mesh-check', ...args, '--host', targets[1]!], {
      cwd: REPO, stateDir: opsRoot, env: envFor(targets[0]!), encoding: 'utf8', timeout: 20_000,
    });
    const unchangedOnRefusal = probes.length === readProbes().length && ledger.length === readResOpsLedger(opsRoot).entries.length;
    // r1 core: the same door called from a third machine keeps the probe on --host (ssh <host> '<ssh … -- peer true>'),
    // so the receipt for --host comes from --host, never from a local probe on the caller.
    const probesBefore = readProbes().length;
    const fromThird = spawnElanousSync(['res', 'mesh-check', ...args], {
      cwd: REPO, stateDir: opsRoot, env: envFor(third), encoding: 'utf8', timeout: 20_000,
    });
    const thirdProbes = readProbes().slice(probesBefore).map(p => p.split('\t').filter(Boolean));
    const thirdRow = readResOpsLedger(opsRoot).entries.at(-1);
    const thirdOk = fromThird.status === 0 && thirdProbes.length === 2
      && thirdProbes[0]![0] === third && thirdProbes[0]!.at(-2) === targets[0] && thirdProbes[0]!.at(-1)!.endsWith(`-- ${self} true`)
      && thirdProbes[1]![0] === targets[0] && thirdProbes[1]!.slice(-3).join(' ') === `-- ${self} true`
      && thirdRow?.target === targets[0] && thirdRow?.status === 'ok';
    const evidence = {
      meshRows: meshItems.length, statuses, receipts: ledger.length, rowsOk, probesOk, convergeOk,
      thirdOk, thirdExit: fromThird.status, thirdProbes,
      duplicateExit: duplicate.status, duplicateStderr: duplicate.stderr,
      unchangedOnRefusal,
    };
    ctx.recorder.event('mesh.activation', evidence);
    return rowsOk && probesOk && convergeOk && thirdOk && evidence.duplicateExit === 2 &&
      String(duplicate.stderr).includes('Duplicate worker mesh check argument: --host') && evidence.unchangedOnRefusal
      ? { ok: true }
      : fail('guardian mesh activation evidence mismatch', evidence);
  },
}];
