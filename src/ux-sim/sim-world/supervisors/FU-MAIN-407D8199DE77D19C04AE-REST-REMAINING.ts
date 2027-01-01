import { existsSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { __resetRecordingStoreForTest, getRecordingStore } from '../../../capture/recording-store.js';
import { elsToolSocketPath, startElsServer } from '../../../els/server.js';
import { AUTH_OWNER_TOKEN_ENV } from '../../../els/server-auth.js';
import { shortSocketDir } from '../../world.js';
import type { SimWorldScenario } from '../types.js';

// Keep the connection open after the first answer: a second line is a duplicate, not another request.
function ask(path: string, pane: string): Promise<Array<{ exitCode: number; message: string }>> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let buffer = '';
    const lines: Array<{ exitCode: number; message: string }> = [];
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const timeout = setTimeout(() => finish(new Error('record request timed out')), 2000);
    function finish(error?: Error) {
      clearTimeout(timeout); if (quiet) clearTimeout(quiet); socket.destroy();
      if (error) reject(error); else if (buffer.length) reject(new Error('broken response line')); else resolve(lines);
    }
    socket.on('error', finish);
    socket.on('connect', () => socket.write(`${JSON.stringify({ op: 'record', pane })}\n`));
    socket.on('data', chunk => {
      buffer += chunk.toString();
      let at: number;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
        try { lines.push(JSON.parse(line)); } catch { finish(new Error('invalid response')); return; }
      }
      if (lines.length && !quiet) quiet = setTimeout(() => finish(), 100);
    });
    socket.on('end', () => { if (!lines.length) finish(new Error('empty response')); else finish(); });
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-407D8199DE77D19C04AE-REST-REMAINING',
  title: 'A closed recording has one answer and only its own seat can stop it',
  async run(ctx) {
    const sockets = shortSocketDir(ctx.universeRoot, 'record');
    const previous = process.env[AUTH_OWNER_TOKEN_ENV];
    __resetRecordingStoreForTest();
    let peer: { pane: string; seat: string } | undefined;
    const outputs: Array<((s: string) => void) | undefined> = [];
    try {
      const server = await startElsServer({ stateRoot: sockets.dir, stall: false, mailWake: false, shellWorkerSession: false, seatLookup: () => peer,
        spawn: () => { const index = outputs.length; outputs.push(undefined); return { id: `fake-${index}`, isAlive: () => true, write: () => {}, renderScreen: async () => 'record', onExit: () => {}, kill: () => {}, onOutput: cb => { outputs[index] = cb; return { dispose: () => { outputs[index] = undefined; } }; } }; } });
      if ('exitCode' in server) throw new Error(server.message);
      try {
        const make = (ws: string, seat: string) => {
          const r = server.core.newPane({ ws, cwd: '/tmp', command: ['sh'], ownerSeat: seat, parent: { kind: 'hand', seat, workspaces: [ws] } });
          if (r.exitCode !== 0) throw new Error(r.message);
          return (JSON.parse(r.message) as { pane: string }).pane;
        };
        const caller = make('A', 'HAND-A'), target = make('A', 'HAND-A'), foreign = make('B', 'HAND-B');
        const path = elsToolSocketPath(sockets.dir);
        peer = { pane: caller, seat: 'HAND-A' };
        const start = await ask(path, target);
        outputs[1]?.('proof-frame\r');
        const closed = server.core.close(target);
        peer = { pane: foreign, seat: 'HAND-B' };
        const denied = await ask(path, target);
        const retained = getRecordingStore().size();
        peer = { pane: caller, seat: 'HAND-A' };
        const stop = await ask(path, target);
        let saved = false;
        if (stop.length === 1 && stop[0]?.exitCode === 0) {
          const artifact = (JSON.parse(stop[0].message) as { path: string }).path;
          saved = existsSync(artifact) && readFileSync(artifact, 'utf8').includes('proof-frame');
        }
        const after = getRecordingStore().size();
        const repeated = await ask(path, target);
        const observed = { counts: [start.length, denied.length, stop.length, repeated.length], codes: [start[0]?.exitCode, closed.exitCode, denied[0]?.exitCode, stop[0]?.exitCode, repeated[0]?.exitCode], retained, saved, after, distinct: caller !== target };
        const expected = { counts: [1, 1, 1, 1], codes: [0, 0, 1, 0, 1], retained: 1, saved: true, after: 0, distinct: true };
        ctx.recorder.event('record-seat-result', observed);
        return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'recording seat or response mismatch', diff: JSON.stringify({ observed, expected }) };
      } finally { await server.close(); }
    } finally {
      __resetRecordingStoreForTest();
      if (previous === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV]; else process.env[AUTH_OWNER_TOKEN_ENV] = previous;
      sockets.close();
    }
  },
}];