import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-HOSTS-LIST-TO-LEDGER-PROOF',
  title: 'RES follows gate registration and runtime readiness without a host list',
  async run(ctx) {
    const root = ctx.universeRoot;
    const ledger = join(root, 'world');
    const cli = join(root, 'eln');
    const repo = resolve(import.meta.dir, '../../../..');
    writeFileSync(cli, '#!/bin/sh\nexec "$BUN_BIN" "$ENTRY" "$@"\n', { mode: 0o700 });
    const env = { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit',
      RESOURCE_FACTS_LEDGER: ledger, RESOURCE_FACTS_POLICY: join(root, 'none'), RES_FACTS_CLI: cli,
      RES_HOST_LEDGER: join(root, 'obsolete'), RES_ADMITTED_HOSTS: 'stale', BUN_BIN: process.execPath, ENTRY: join(repo, 'bin/elanous.mjs') };
    const seed = (host: string, tag: string, passed: string[], ready = true, load1 = 0) => {
      const at = new Date().toISOString();
      recordWorldEvents([{ event: 'world-actor', at, by: 'loop:guardian', actor: {
        id: 'host:' + host, kind: 'host', host, mode: 'owner', registered: true, owner: 'RES',
        meta: { tags: [tag], health: 'healthy', registryHealth: 'ready', ncpu: 32, load1, memAvailGb: 64,
          diskFreeMb: 65536, factsAt: at, readiness: { at, verdict: ready ? 'ready' : 'not-ready', failed: [], passed } },
      } }], ledger);
    };
    const run = () => spawnSync('python3', ['-B', '-c', `
import pregate as p, argparse
p.HOSTS, p.AUTO_HOST_CANDIDATES, _ = p.load_host_admission()
args = argparse.Namespace(host=None, plan=False)
p.select_launcher_host(args)
print(args.host, *p.HOSTS)`], { cwd: join(repo, 'seat-state/RES/tools'), encoding: 'utf8', env });
    const checks = ['base', 'gate_runtime', 'root_disk', 'data_disk', 'tailnet_name', 'unheld', 'gate_role', 'gate_mirror', 'pty_spawn', 'impl_role', 'worker_identity'];
    const fresh = 'gate-' + ctx.seed;
    seed('shard', 'role:test-shard', checks);
    seed('runtime-missing', 'role:gate', ['base']);
    seed('older', 'role:gate', checks, true, 4);
    const first = run();
    seed(fresh, 'role:gate', checks);
    const expanded = run();
    seed(fresh, 'role:gate', checks, false);
    seed('older', 'role:gate', checks, false);
    const empty = run();
    ctx.recorder.event('placement', { first: first.stdout, expanded: expanded.stdout, empty: empty.status });
    if (first.status !== 0 || first.stdout.trim() !== 'older older' ||
        expanded.status !== 0 || expanded.stdout.trim() !== `${fresh} ${fresh} older` ||
        empty.status !== 2 || !empty.stderr.includes('PREGATE_HOSTS_UNAVAILABLE'))
      return { ok: false, diff: [first, expanded, empty].map(r => r.stdout + r.stderr).join('\n') };
    return { ok: true };
  },
}];
