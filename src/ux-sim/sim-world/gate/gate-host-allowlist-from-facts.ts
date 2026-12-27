import { execFileSync, spawnSync } from 'node:child_process';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const CELL = 'GATE-HOST-ALLOWLIST-FROM-FACTS';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Direct land admits only hosts currently assigned the gate role',
  async run(ctx) {
    const { fixture } = parse(readFileSync(join(ROOT, 'src/ux-sim/worlds/packs/gate/gate-host-allowlist-from-facts.yaml'), 'utf8')) as {
      fixture: { graph_node: string; gate_host: string; non_gate_host: string; pr: string };
    };
    const graph = readGraphFile(join(ROOT, 'graphs/ops/direct-land.yaml')) as {
      ops: { replaces: string[] };
      nodes: { node_id: string; input: { run: string } }[];
    };
    const command = graph.nodes.find(node => node.node_id === fixture.graph_node)?.input.run ?? '';
    const legacyCalls = (command.match(/enqueue-ratchet-preflight\.sh/gu) ?? []).length;
    const replacesLegacy = graph.ops.replaces.some(path => path.endsWith('/enqueue-ratchet-preflight.sh'));
    ctx.recorder.event('gate.ratchet-adoption', { legacyCalls, replacesLegacy, command });
    if (legacyCalls || !replacesLegacy || !command.includes('land-checks-remote.ts ratchet')) {
      return { ok: false, diff: `ratchet-preflight has ${legacyCalls} legacy script calls: ${command}` };
    }

    const repo = join(ctx.universeRoot, 'repo');
    const bin = join(ctx.universeRoot, 'bin');
    const state = join(ctx.universeRoot, 'state');
    const ledger = resourceLedgerPath(state);
    const copies = join(ctx.universeRoot, 'copies');
    for (const dir of [repo, bin, dirname(ledger)]) mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const commit = (name: string) => {
      git('-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', name);
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q');
    commit('ancestor');
    const main = commit('main');
    const head = commit('head');
    writeFileSync(join(ctx.universeRoot, 'main'), main);
    // The actual graph command and bundle builder run locally. Only network transport is substituted.
    writeFileSync(join(bin, 'scp'), '#!/bin/bash\nset -eu\ngit bundle list-heads "${@: -2:1}" | grep -q "refs/op-ratchet-preflight/head-"\nprintf "COPY %s\\n" "${@: -1}" >> "$SIM_RATCHET_COPIES"\n', { mode: 0o700 });
    writeFileSync(join(bin, 'ssh'), '#!/bin/bash\nset -eu\ngrep -q "RATCHET_PREFLIGHT result=passed"\nprintf "SSH %s\\n" "${@: -2:1}"\nprintf "RATCHET_PREFLIGHT result=passed\\n"\n', { mode: 0o700 });
    const seed = (gate?: string) => {
      const actor = (host: string, role: string) => JSON.stringify({
        event: 'world-actor', at: new Date().toISOString(), by: 'GUARDIAN',
        actor: { id: `host:${host}`, host, kind: 'host', mode: 'owner', declaredState: 'live', meta: { roles: [role], health: 'healthy' } },
      });
      writeFileSync(ledger, [actor(fixture.gate_host, gate === fixture.gate_host ? 'gate' : 'test'), actor(fixture.non_gate_host, gate === fixture.non_gate_host ? 'gate' : 'test')].join('\n') + '\n');
    };
    const run = (label: string, host: string, rc: number, message: string, dispatched = false) => {
      const before = git('show-ref');
      writeFileSync(copies, '');
      const result = spawnSync('bash', ['-c', command], {
        cwd: repo, encoding: 'utf8',
        env: { ...process.env, PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
          ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', RESOURCE_FACTS_LEDGER: ledger, SIM_RATCHET_COPIES: copies, OPS_RUN_DIR: ctx.universeRoot, OPS_RUNTIME: ROOT, OPS_SEAT_STATE: join(ROOT, 'seat-state'),
          OPS_IN_PR: fixture.pr, OPS_IN_HEAD: head, LAND_RATCHET_HOST: host, LAND_RATCHET_FALLBACK: '' },
      });
      const out = readFileSync(copies, 'utf8') + result.stdout + result.stderr;
      const copy = out.includes(`COPY ${host}:`);
      const ssh = out.includes(`SSH ${host}\n`);
      const stateChanged = git('show-ref') !== before;
      ctx.recorder.event('gate.ratchet-admission', { label, host, rc: result.status, copy, ssh, stateChanged, out });
      return result.status === rc && out.includes(message) && copy === dispatched && ssh === dispatched
        && (dispatched || !/^(?:COPY|SSH) /mu.test(out)) && !stateChanged ? null : `${label}: rc=${result.status}, ${out}`;
    };

    seed(fixture.gate_host);
    const allowed = run('gate', fixture.gate_host, 0, 'RATCHET_PREFLIGHT result=passed', true);
    const denied = run('non-gate', fixture.non_gate_host, 6, 'reason=requested-hosts-not-allowed');
    seed(fixture.non_gate_host);
    const removed = run('old gate role removed', fixture.gate_host, 6, 'reason=requested-hosts-not-allowed');
    const promoted = run('new gate role assigned', fixture.non_gate_host, 0, 'RATCHET_PREFLIGHT result=passed', true);
    seed();
    const empty = run('role removed', fixture.gate_host, 6, 'reason=no-gate-hosts');
    renameSync(ledger, `${ledger}.saved`);
    mkdirSync(ledger);
    const unreadable = run('unreadable ledger', fixture.gate_host, 6, 'reason=resource-facts-read-failed');
    const failures = [allowed, denied, removed, promoted, empty, unreadable].filter(Boolean);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
