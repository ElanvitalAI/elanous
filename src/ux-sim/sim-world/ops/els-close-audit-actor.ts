import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { requestEls } from '../../../els/client.js';
import { elsJournalPath, saveJournal } from '../../../els/journal.js';
import type { ElsRequest } from '../../../els/protocol.js';
import { elsSocketPath, startElsServer } from '../../../els/server.js';
import { readAuditTail } from '../../../kit/audit-ledger/index.js';
import { shortSocketDir } from '../../world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-CLOSE-AUDIT-ACTOR',
  title: 'Record the actor and outcome of every tab close',
  async run(ctx) {
    // Use the universe socket directory, or the sandbox-approved short directory on macOS.
    const priorTmp = process.env.TMPDIR;
    if (process.platform === 'darwin' && priorTmp?.includes('/simkit/')) process.env.TMPDIR = priorTmp.split('/simkit/')[0];
    const sockets = (() => {
      try { return shortSocketDir(ctx.universeRoot, 'close'); }
      finally { if (priorTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = priorTmp; }
    })();
    const root = sockets.dir;
    const oldToken = process.env.ELANOUS_ELS_OWNER_TOKEN;
    let kills = 0;
    try {
      // Seed an existing two-pane tab through the journal, as on a restart.
      saveJournal(elsJournalPath(root), {
        version: 1,
        workspaces: [{ id: 'w-bundle', name: 'Bundle', rootCwd: ctx.universeRoot, purpose: '', host: '' }],
        tabs: [{ id: 't-bundle', workspaceId: 'w-bundle', focusPaneId: 'p-left', label: 'Two panes' }],
        panes: ['p-left', 'p-right'].map(id => ({
          id, tabId: 't-bundle', title: id, kind: 'pty', cwd: ctx.universeRoot, command: ['sh'],
          scrollback: '', ptyId: '', state: 'idle', restore: 'none',
        })),
      });
      let spawned = 0;
      const server = await startElsServer({
        stateRoot: root, stall: false, mailWake: false, seatLookup: () => undefined,
        spawn: () => ({
          id: `fake-pty-${++spawned}`, isAlive: () => true, write: () => {},
          renderScreen: async () => '', onExit: () => {}, kill: () => { kills++; },
        }),
      });
      if ('exitCode' in server) throw new Error(server.message);
      try {
        const token = readFileSync(join(root, 'els', 'owner-token'), 'utf8').trim();
        const ask = (request: ElsRequest) => requestEls(elsSocketPath(root), request, 5_000, token);
        const register = await ask({ op: 'seat-set', seat: 'OP' });
        if (register.exitCode !== 0) throw new Error(`seat-set: ${register.message}`);
        const open = async (title: string): Promise<string> => {
          const result = await ask({ op: 'new', ws: 'Loops', cwd: ctx.universeRoot, command: ['sh'], title });
          if (result.exitCode !== 0) throw new Error(result.message);
          return (JSON.parse(result.message) as { pane: string }).pane;
        };
        const labels = Array.from({ length: 15 }, (_, i) => `Loop ${i + 1}`);
        const panes: string[] = [];
        for (const label of labels) panes.push(await open(label));
        const ledger = join(root, 'els', 'control-audit.jsonl');
        for (const pane of panes) {
          const result = await ask({ op: 'close', pane, confirmed: true });
          if (result.exitCode !== 0) throw new Error(result.message);
        }
        const rows = readAuditTail(ledger);
        const sequence = rows.length === 15 && kills === 15 && rows.every((row, i) =>
          row.op === 'close' && row.actor === 'OP' && row.pane === panes[i] && row.label === labels[i]
          && row.result === 'ok' && row.origin === 'socket');
        const repeated = await ask({ op: 'close', pane: panes[0]!, confirmed: true });
        const afterRepeated = readAuditTail(ledger);
        const repeatRow = afterRepeated[15];
        const alreadyClosed = repeated.exitCode === 1 && afterRepeated.length === 16
          && repeatRow?.op === 'close' && repeatRow.actor === 'OP' && repeatRow.pane === panes[0] && repeatRow.result === 'refused';

        const bundle = await ask({ op: 'close-tab', tab: 't-bundle', confirmed: true });
        const afterBundle = readAuditTail(ledger);
        const bundleRow = afterBundle[16];
        const bundled = bundle.exitCode === 0 && afterBundle.length === 17 && bundleRow?.op === 'close-tab'
          && bundleRow.actor === 'OP' && bundleRow.result === 'ok' && bundleRow.label === 'Two panes'
          && bundleRow.panes === 2 && JSON.stringify(bundleRow.paneIds) === '["p-left","p-right"]'
          && !server.core.paneExists('p-left') && !server.core.paneExists('p-right');

        const last = await open('Audit write failure');
        rmSync(ledger);
        mkdirSync(ledger);
        let warning = '';
        const stderr = process.stderr.write;
        process.stderr.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
          if (String(chunk).includes('els: control audit not written:')) warning += String(chunk);
          return Reflect.apply(stderr, process.stderr, [chunk, ...args]) as boolean;
        }) as typeof stderr;
        let writeFailure: boolean;
        try {
          const closed = await ask({ op: 'close', pane: last, confirmed: true });
          writeFailure = closed.exitCode === 0 && Number(kills) === 16 && !server.core.paneExists(last)
            && warning.includes('els: control audit not written:');
        } finally {
          process.stderr.write = stderr;
        }
        const observed = { sequence, alreadyClosed, bundled, writeFailure, auditRows: rows.length };
        ctx.recorder.event('els.close.audit', observed);
        return sequence && alreadyClosed && bundled && writeFailure ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
      } finally {
        await server.close();
      }
    } finally {
      if (oldToken === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN;
      else process.env.ELANOUS_ELS_OWNER_TOKEN = oldToken;
      sockets.close();
    }
  },
}];
