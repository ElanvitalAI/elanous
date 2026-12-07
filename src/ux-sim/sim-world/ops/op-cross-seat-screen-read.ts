import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { ElsResult } from '../../../els/core.js';
import type { ElsRequest } from '../../../els/protocol.js';
import { elsToolSocketPath, startElsServer } from '../../../els/server.js';
import type { SimWorldScenario } from '../types.js';

function requestAsPeer(path: string, request: ElsRequest): Promise<ElsResult> {
  // Send over the tool socket without presenting an inherited owner credential.
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let reply = '';
    socket.setEncoding('utf8');
    socket.setTimeout(2_000, () => socket.destroy(new Error('ELS tool reply timed out')));
    socket.on('connect', () => socket.write(JSON.stringify(request) + '\n'));
    socket.on('data', chunk => { reply += chunk; });
    socket.on('error', reject);
    socket.on('end', () => {
      try { resolve(JSON.parse(reply) as ElsResult); } catch (error) { reject(error); }
    });
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-CROSS-SEAT-SCREEN-READ',
  title: 'OP reads another seat’s screen and snapshots it while the pane stays under its owner’s control',
  async run(ctx) {
    // macOS limits Unix socket paths to 104 bytes. Keep this isolated server's root short.
    const root = mkdtempSync('/tmp/els-observe-');
    const previous = process.env.ELANOUS_ELS_OWNER_TOKEN;
    const marker = 'SYNTHETIC TARGET SCREEN';
    let seat = 'OP';
    let callerPane = '';
    const writes: string[] = [];
    let kills = 0;
    let panes = 0;
    try {
      const server = await startElsServer({
        stateRoot: root, stall: false, mailWake: false,
        seatLookup: () => ({ pane: callerPane, seat }),
        spawn: (_command, _cwd, title) => ({
          id: `synthetic-pty-${++panes}`, isAlive: () => true,
          renderScreen: async () => title === 'target' ? marker : 'OTHER SYNTHETIC SCREEN',
          write: data => { writes.push(data); },
          kill: () => { kills += 1; }, onExit: () => {},
        }),
      });
      if ('exitCode' in server) throw new Error(server.message);
      try {
        const open = (ws: string, ownerSeat: string, title: string): string => {
          const result = server.core.newPane({ ws, cwd: root, command: ['sh'], ownerSeat, title });
          if (result.exitCode !== 0) throw new Error(result.message);
          return (JSON.parse(result.message) as { pane: string }).pane;
        };
        callerPane = open('observer-space', 'OP', 'observer');
        const pane = open('target-space', 'HAND-TARGET', 'target');
        const handPane = open('observer-space', 'HAND-CALLER', 'hand');
        const ask = (request: ElsRequest) => requestAsPeer(elsToolSocketPath(root), request);
        const before = server.core.list().message;

        const read = await ask({ op: 'read', pane });
        const snapshot = await ask({ op: 'snapshot', pane });
        const close = await ask({ op: 'close', pane, confirmed: true });
        seat = 'HAND-CALLER';
        callerPane = handPane;
        const handRead = await ask({ op: 'read', pane });
        const handSnapshot = await ask({ op: 'snapshot', pane });
        const observed = {
          readScreen: read.exitCode === 0 && read.message.includes(marker),
          snapshotScreen: snapshot.exitCode === 0 &&
            readFileSync((JSON.parse(snapshot.message) as { path: string }).path, 'utf8').includes(marker),
          closeDenied: close.exitCode === 1 && close.message.includes('not owned by caller seat'),
          handReadDenied: handRead.exitCode === 1 && handRead.message.includes('not owned by caller seat'),
          handSnapshotDenied: handSnapshot.exitCode === 1 && handSnapshot.message.includes('not owned by caller seat'),
          paneUnchanged: server.core.list().message === before && writes.length === 0 && kills === 0,
        };
        ctx.recorder.event('op-cross-seat-screen-read', observed);
        return Object.values(observed).every(Boolean) ? { ok: true }
          : { ok: false, diff: JSON.stringify(observed) };
      } finally {
        await server.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
      if (previous === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN;
      else process.env.ELANOUS_ELS_OWNER_TOKEN = previous;
    }
  },
}];
