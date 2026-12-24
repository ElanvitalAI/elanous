import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { installingHosts, bulkHeld, canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { runCanaryRail } from '../fleet/rail-graph-canary-nodes.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { afterRail, verifyCanary } from '../../../worker/fleet-canary.js';

const sha = '1234567890abcdef1234567890abcdef12345678';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-SHELL-BYPASSES-CANARY',
  title: 'Shell rail runs cannot bypass the fleet canary',
  async run(ctx) {
    for (const mode of ['unpinned', 'lock-only', 'failed', 'direct', 'graph']) {
      const root = join(ctx.universeRoot, ctx.engine, mode);
      mkdirSync(root, { recursive: true });
      const launches: string[] = [], output: string[] = [], errors: string[] = [];
      let calls = 0, fenced = false, request: string | undefined;
      const rc = await railLedgerRun(['sh', 'install.sh'], {
        stateRoot: root, env: { ELANOUS_ACTOR: 'OP', OPS_GRAPH: mode === 'graph' ? 'rail' : '',
          RAIL_PINNED_SHA: 'f'.repeat(40) },
        err: line => errors.push(line), out: line => output.push(line),
        spawn: (_, env) => {
          calls++;
          request = env.ELANOUS_STAGE_REQUEST;
          fenced = installingHosts(root).size === 1 && !bulkHeld(root) && env.RAIL_PINNED_SHA === sha;
          return mode === 'failed' ? 7 : 0;
        },
        afterInstall: async id => { launches.push(id); },
      }, mode === 'unpinned' ? {} : mode === 'lock-only' ? { lock: true } : { pin: sha });
      const held = bulkHeld(root);
      const db = canaryLedger(root);
      let rows;
      try {
        rows = db.query<{ request: string; installSha: string; fact: string }, []>('SELECT events.request, installSha, fact FROM events JOIN installs USING (installSha)').all();
      } finally { db.close(); }
      const evidence = { mode, rc, calls, fenced, held, request, launches, output, errors, rows };
      ctx.recorder.event('rail.shell', evidence);
      const ok = mode === 'unpinned' || mode === 'lock-only'
        ? rc === 78 && calls === 0 && !held && !rows.length && !launches.length
        : calls === 1 && fenced && (mode === 'failed'
          ? rc === 7 && !held && !rows.length && !launches.length
          : rc === 0 && !held && !!request && rows.length === 1
            && rows[0]?.request === request && rows[0]?.installSha === sha && rows[0]?.fact === 'fleet-canary-pending'
            && (mode === 'graph' ? !launches.length && output.includes('rail-request=' + request)
              : launches.length === 1 && launches[0] === request));
      if (!ok) return simWorldFailure('shell canary contract: ' + mode, JSON.stringify(evidence));
    }
    const shellRoot = join(ctx.universeRoot, ctx.engine, 'shell-no-hosts');
    mkdirSync(shellRoot, { recursive: true });
    const shellOwners: string[] = [];
    const shellPorts = { facts: { ...resourceFacts({ ledgerPath: join(shellRoot, 'world'), policyFile: join(shellRoot, 'policy') }), hosts: [] },
      incident: { stateRoot: shellRoot, policy: loadIncidentPolicy().policy!, fanout: (e: { owner: string }) => { shellOwners.push(e.owner); } } };
    for (let attempt = 1; attempt <= 2; attempt++) {
      const rc = await railLedgerRun(['sh', 'install.sh'], {
        stateRoot: shellRoot, env: { ELANOUS_ACTOR: 'OP' }, err: () => {}, out: () => {}, spawn: () => 0,
        afterInstall: id => afterRail(shellRoot, id, shellPorts),
      }, { pin: sha });
      const verify = verifyCanary(shellRoot, sha, shellPorts);
      const ledger = canaryLedger(shellRoot);
      let fact: unknown, counts: unknown[];
      try {
        fact = ledger.query('SELECT fact FROM installs WHERE installSha=?').values(sha)[0]?.[0];
        counts = ledger.query('SELECT (SELECT count(*) FROM installs), (SELECT count(*) FROM results), (SELECT count(*) FROM events)').values()[0]!;
      } finally { ledger.close(); }
      if (rc !== 0 || verify.passed !== 0 || verify.open || fact === 'fleet-canary-open' || JSON.stringify(counts) !== JSON.stringify([1, 1, attempt]) || shellOwners.length !== 1)
        return simWorldFailure(`shell attempt ${attempt} expected rc 0, 0 passes, verification closed, fact not open, counts 1/1/${attempt}, one incident; observed ${rc}, ${verify.passed}, ${verify.open}, ${String(fact)}, ${counts.join('/')}, ${shellOwners.length}`, '');
    }
    const root = join(ctx.universeRoot, ctx.engine, 'regular-no-hosts');
    mkdirSync(root, { recursive: true });
    const owners: string[] = [];
    const ports = { facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: [] },
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: (e: { owner: string }) => { owners.push(e.owner); } } };
    const installFacts = resolveFacts({ policy: null, actors: [{ id: 'host:controller', kind: 'host', host: 'controller',
      declaredState: 'on', state: 'on', reason: null, meta: { tags: ['os:linux', 'role:hq'], registryHealth: 'ready' } }] });
    const install = async (out: (line: string) => void) => railLedgerRun([], {
      stateRoot: root, host: 'controller', env: { ELANOUS_ACTOR: 'OP', OPS_GRAPH: 'rail' }, out, err: () => {},
      railAllowed: () => true, readWorldFacts: () => installFacts,
      installHost: async call => ({ ok: true, installedSha: call.sha }),
    }, { worldHosts: true, railDir: join(root, 'rail'), pin: sha });
    for (let attempt = 1; attempt <= 2; attempt++) {
      let run;
      try { run = await runCanaryRail(root, install, ports); }
      catch (error) { return simWorldFailure(`regular rail expected canary, bulk hold and autopsy; observed ${String(error)}`, ''); }
      const verify = verifyCanary(root, sha, ports);
      const expected = ['install', 'canary', 'canary-verify', 'bulk-gate', 'bulk-hold', 'autopsy'];
      const node = run.nodes.find(n => n.nodeId === expected[2]);
      let gateResult: { result?: { passed?: number; open?: number; installSha?: string } } = {};
      try { gateResult = JSON.parse(String(node?.output)); } catch { /* missing or malformed output is reported below */ }
      if (gateResult.result?.passed !== 0 || gateResult.result?.open !== 0 || gateResult.result?.installSha !== sha)
        return simWorldFailure(`regular canary-verify expected 0 passes, closed, SHA ${sha}; observed ${JSON.stringify(gateResult)}`, '');
      const actual = run.path.slice(run.path.indexOf('install'), run.path.indexOf('install') + expected.length);
      if (verify.passed !== 0 || JSON.stringify(actual) !== JSON.stringify(expected))
        return simWorldFailure(`regular rail expected 0 passes and ${expected.join(' → ')}; observed ${verify.passed} and ${actual.join(' → ')}`, '');
    }
    const db = canaryLedger(root);
    let counts: unknown[];
    try { counts = db.query('SELECT (SELECT count(*) FROM installs), (SELECT count(*) FROM results), (SELECT count(*) FROM events)').values()[0]!; }
    finally { db.close(); }
    if (JSON.stringify(counts) !== JSON.stringify([1, 1, 2]) || owners.length !== 1)
      return simWorldFailure(`regular rail same SHA expected installs/results/events 1/1/2 and one incident; observed ${counts.join('/')} and ${owners.length}`, '');
    return { ok: true };
  },
}];
