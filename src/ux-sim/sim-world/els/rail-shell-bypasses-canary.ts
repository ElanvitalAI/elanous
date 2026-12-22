import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { installingHosts, bulkHeld, canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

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
    return { ok: true };
  },
}];
