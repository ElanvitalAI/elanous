// E4-RESERVED-HOST-ROUTE · test universe, synthetic hosts only (ssh is a stub that refuses): the real host ledger, the real desk
// pass and the real evidence door.
// S: 12-22 every e4 run the desk placed on a gate-role fixed VM (21 of 21) died «no eligible test route», and 0 cells were signed.
// Q: does the door take every host the desk may pick — and still refuse an unhealthy host, HQ, and a gate host nobody reserved?
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { defaultChecklistEvidenceRunDeps } from '../../../cli/release-checklist-read-cli.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NO_ROUTE = 'no eligible test route';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-E4-RESERVED-HOST-ROUTE-PROOF',
  title: 'The evidence door takes the gate or hand host the desk reserved, and no other non-test host',
  async run(ctx) {
    const root = ctx.universeRoot, ledger = resourceLedgerPath(root), bin = join(root, 'bin'), repo = join(root, 'repo');
    const env: Record<string, string> = { RESOURCE_FACTS_LEDGER: ledger, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1',
      PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` };
    const before = Object.keys(env).map((k) => [k, process.env[k]] as const);
    Object.assign(process.env, env);
    try {
      mkdirSync(bin, { recursive: true }); mkdirSync(repo, { recursive: true });
      writeFileSync(join(bin, 'ssh'), '#!/bin/sh\necho sim-ssh-refused >&2\nexit 255\n'); chmodSync(join(bin, 'ssh'), 0o755);
      const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...a], { encoding: 'utf8' }).trim();
      git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'sim'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const now = Date.now(), at = new Date(now).toISOString();
      const hosts = [['synthetic-gate', 'role:gate', 'healthy'], ['synthetic-hand', 'role:hand', 'healthy'], ['synthetic-sick', 'role:gate', 'unhealthy'], ['synthetic-hq', 'role:hq', 'healthy']] as const;
      recordWorldEvents(hosts.map(([host, role, health]) => ({ event: 'world-actor', by: 'GUARDIAN', at, actor: { id: 'vm:' + host, host, mode: 'owner', kind: 'vm', registered: true,
        meta: { paid: true, paidApproved: true, ncpu: 32, load1: 0, memAvailGb: 128, diskFreeMb: 500_000, factsAt: at, registryHealth: 'ready', health, registryState: 'active',
          preemptible: role === 'role:hand', tags: [role === 'role:hand' ? 'billing:spot' : 'billing:on-demand', 'capability:userns', role] } } })) as Parameters<typeof recordWorldEvents>[0], ledger);
      liveWriteRows(hosts.map(([host]) => ({ host, row: { at, verdict: 'ready', failed: [], passed: ['base', 'root_disk', 'data_disk', 'unheld', 'tailnet_name', 'eln_version', 'work_tree',
        'git_identity', 'worker_identity', 'impl_role', 'pty_spawn', 'gh', 'codex', 'gh_auth', 'userns', 'brain_login', 'gate_runtime', 'gate_role', 'gate_mirror'] } })) as Parameters<typeof liveWriteRows>[0], ledger, new Date(now));
      resetResourceFactsCache();
      const store = liveDeskStore(root), kinds = loadJobKinds();
      for (const cell of ['GATE-CELL', 'HAND-CELL']) submit(store, kinds, { by: 'JUDGE-BUTLER', kind: 'e4-evidence', params: { cell, version: 'sim', build: 'sim' } }, now);
      const report = liveDispatch(root, now, { launch: () => process.pid,
        room: (lane) => (lane === 'pregate' || lane === 'hand-placement' ? hostsFor(lane).map((host) => ({ host, free: 1, tags: ['capability:userns'] })) : []) });
      const picked = report.launched.map((j) => j.host);
      assert.deepEqual([...picked].sort(), ['synthetic-gate', 'synthetic-hand'], JSON.stringify(report.waiting));
      const deps = defaultChecklistEvidenceRunDeps('sim', () => true, { treeRoot: repo });
      const ask = (host: string, reserved?: boolean) => {
        const r = deps.dispatch({ runId: 'sim', cellId: 'C', version: 'sim', host, ledgerHost: 'sim-hq', commit: git('rev-parse', 'HEAD'), argv: ['bun', 'test', 'a.test.ts'] }, reserved);
        return r.kind === 'unreachable' ? r.reason : r.kind;
      };
      const reached = picked.map((host) => ask(host!, true));
      ctx.recorder.event('e4.reserved-route', { picked, reached });
      // Past the route check the run gets as far as the (stubbed) ssh of that host.
      for (const why of reached) { assert.ok(!why.includes(NO_ROUTE), why); assert.match(why, /sim-ssh-refused|255|push-failed/u); }
      assert.ok(ask('synthetic-gate').includes(NO_ROUTE));
      assert.ok(ask('synthetic-sick', true).includes(NO_ROUTE));
      assert.ok(ask('synthetic-hq', true).includes(NO_ROUTE));
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally {
      for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      resetResourceFactsCache();
    }
  },
}];
