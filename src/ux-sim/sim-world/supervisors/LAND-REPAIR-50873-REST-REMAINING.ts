// LAND-REPAIR-50873-REST-REMAINING — the real rail install door records one lost end row when its child dies by signal.
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { railLedgerRun, railLedgerView } from '../../../cli/rail-ledger-cli.js';
import { readRailRows } from '../../../kit/stage-ledger/rail.js';
import type { SimWorldScenario } from '../types.js';

const signals = ['SIGTERM', 'SIGKILL'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-50873-REST-REMAINING',
  title: 'A SIGTERM or SIGKILL during a real rail install leaves exactly one lost end row',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'rail-dead-install');
    mkdirSync(root, { recursive: true });
    const host = `supervisor-host-${ctx.seed}`;
    const railDir = join(root, 'rail');
    const observed: string[] = [];
    const requestIds: string[] = [];

    for (const [index, signal] of signals.entries()) {
      const child = `setTimeout(() => process.kill(process.pid, ${JSON.stringify(signal)}), 10); setInterval(() => {}, 1000);`;
      const argv = [process.execPath, '-e', child];
      const rc = await railLedgerRun(argv, {
        stateRoot: root,
        host,
        env: { ELANOUS_ACTOR: 'OP' },
        now: () => new Date(ctx.seed + (index + 1) * 60_000),
        out: () => {},
        err: () => {},
        spawn: (command, env) => {
          const processEnv = Object.fromEntries(Object.entries({ ...process.env, ...env }).filter(([, value]) => typeof value === 'string')) as Record<string, string>;
          const result = Bun.spawnSync([...command], { env: processEnv, stdout: 'ignore', stderr: 'ignore' });
          if (result.signalCode) observed.push(result.signalCode);
          return result.exitCode;
        },
      }, { pin: 'a'.repeat(40), railDir });
      if (rc !== 1) return { ok: false, reason: `rail run for ${signal} returned ${rc}`, diff: 'expected exit 1 after a signalled install child' };

      const rows = readRailRows(root);
      const result = [...rows].reverse().find(row => row.phase === 'result' && row.outcome === 'lost');
      if (!result) return { ok: false, reason: `missing lost result row for ${signal}`, diff: JSON.stringify(rows) };
      requestIds.push(result.id);
      const results = rows.filter(row => row.id === result.id && row.phase === 'result');
      if (results.length !== 1 || results[0]?.outcome !== 'lost' || results[0]?.meta?.rc !== null) {
        return { ok: false, reason: `wrong terminal rows for ${signal}`, diff: JSON.stringify(results) };
      }
    }

    const terminalRows = readRailRows(root).filter(row => row.phase === 'result');
    if (terminalRows.length !== 2 || new Set(requestIds).size !== 2) {
      return { ok: false, reason: 'the two install requests did not each receive one terminal row', diff: JSON.stringify({ requestIds, terminalRows }) };
    }
    const before = readRailRows(root).length;
    const viewLines: string[] = [];
    const viewRc = railLedgerView({ json: true, limit: '20' }, { stateRoot: root, host, out: line => viewLines.push(line) });
    const afterFirstView = readRailRows(root).length;
    railLedgerView({ json: true, limit: '20' }, { stateRoot: root, host, out: () => {} });
    const afterSecondView = readRailRows(root).length;
    if (viewRc !== 0 || viewLines.length !== 1 || before !== afterFirstView || afterFirstView !== afterSecondView) {
      return { ok: false, reason: 'ledger view changed or failed during repeated read', diff: JSON.stringify({ viewRc, viewLines, before, afterFirstView, afterSecondView }) };
    }

    ctx.recorder.event('land-repair-50873-rest-remaining', { signals: observed, requestIds, resultRows: 2, repeatedReadStable: true });
    return observed.length === 2 && observed.every((signal, index) => signal === signals[index])
      ? { ok: true }
      : { ok: false, reason: 'the real child did not terminate with both requested signals', diff: JSON.stringify({ observed, expected: signals }) };
  },
}];
