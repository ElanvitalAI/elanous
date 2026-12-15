// CLI-WORKER-SOCKET-COMMANDS (0.4.17 P1 · goal contract CLI-WORKER-SOCKET-COMMANDS). After #46610 the ELS socket could open a
// structured CLI worker (`new {cli}`) but not drive it. Scene (test universe · a fake codex app-server behind the ELS spawn boundary):
//   C1/U1 · `new {cli:'codex'}` → `cli-worker send` → approval request → `cli-worker answer` → `cli-worker steer` mid-turn → done,
//           and every step is a row on the shared worker event stream (registry watch: steer send · answer · steer, state transitions);
//   E1 · after done every command answers «worker gone» and the fake CLI sees nothing new · an answer with no open question is
//        refused · a PTY pane is refused by `cli-worker` while its own `send` still types into the PTY.
//   r1 · a ledger-verified OP seat caller (the owner connection lifted to an OP peer · the role door's peer path) drives a
//        second CLI worker through send · answer to done — the role door hands `cli-worker` to dispatch for every pane role.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { requestEls } from '../../../els/client.js';
import type { ElsRequest } from '../../../els/protocol.js';
import { elsSocketPath, startElsServer } from '../../../els/server.js';
import { shortSocketDir } from '../../world.js';
import type { SimWorldScenario } from '../types.js';
import { createFakeCodexAppServer } from '../worker/cli-worker-devices.js';

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 4000; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 1)); }
  throw new Error(`timed out waiting for ${what}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLI-WORKER-SOCKET-COMMANDS-PROOF',
  title: 'drive a socket-opened CLI worker with send · answer · steer to done; gone, no-question and PTY edges',
  async run(ctx) {
    const priorTmp = process.env.TMPDIR;
    if (process.platform === 'darwin' && priorTmp?.includes('/simkit/')) process.env.TMPDIR = priorTmp.split('/simkit/')[0];
    const sockets = (() => {
      try { return shortSocketDir(ctx.universeRoot, 'cliw'); }
      finally { if (priorTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = priorTmp; }
    })();
    const root = sockets.dir;
    const oldToken = process.env.ELANOUS_ELS_OWNER_TOKEN;
    const secret = `fake-credential-${ctx.seed}`;
    const codex = createFakeCodexAppServer(secret, undefined, { holdTurnAfterApproval: true });
    const opCodex = createFakeCodexAppServer(secret);
    const clients = [codex.client, opCodex.client];
    let peerSeat: { seat: string; pane: string } | undefined;
    const typed: string[] = [];
    try {
      const server = await startElsServer({
        stateRoot: root, stall: false, mailWake: false, shellWorkerSession: false, seatLookup: async () => peerSeat,
        spawn: () => ({ id: 'fake-pty', isAlive: () => true, write: (bytes: string) => { typed.push(bytes); }, renderScreen: async () => '', onExit: () => {}, kill: () => {} }),
        spawnCliWorker: engine => {
          if (engine !== 'codex') throw new Error('this scene opens a codex worker only');
          const client = clients.shift();
          if (!client) throw new Error('this scene opens two codex workers only');
          return { engine, client };
        },
      });
      if ('exitCode' in server) throw new Error(server.message);
      try {
        const token = readFileSync(join(root, 'els', 'owner-token'), 'utf8').trim();
        const ask = (request: ElsRequest) => requestEls(elsSocketPath(root), request, 5_000, token);
        const opened = await ask({ op: 'new', cli: 'codex', ws: 'Workers', cwd: ctx.universeRoot, command: [] });
        if (opened.exitCode !== 0) throw new Error(`new cli: ${opened.message}`);
        const pane = (JSON.parse(opened.message) as { pane: string }).pane;
        const state = () => server.workerRegistry.list().find(row => row.id === pane)?.state;
        const drive = (request: { action: 'send' | 'steer' | 'answer'; text?: string; allow?: boolean }) => ask({ op: 'cli-worker', pane, ...request });

        const earlyAnswer = await drive({ action: 'answer', allow: true });
        const sent = await drive({ action: 'send', text: 'work' });
        await until(() => state() === 'needs-approval', 'needs-approval');
        const answered = await drive({ action: 'answer', allow: true });
        await until(() => state() === 'working', 'working after the answer');
        const steered = await drive({ action: 'steer', text: 'redirect' });
        await until(() => state() === 'done', 'done');
        const device = () => JSON.stringify([codex.device.sends, codex.device.steers, codex.device.approvals, codex.device.interrupts]);
        const beforeGone = device();
        const gone = [await drive({ action: 'send', text: 'late' }), await drive({ action: 'steer', text: 'late' }), await drive({ action: 'answer', allow: true })];
        const goneSideEffects = device() === beforeGone ? 0 : 1;

        const pty = await ask({ op: 'new', ws: 'Workers', cwd: ctx.universeRoot, command: ['sh'], title: 'shell' });
        if (pty.exitCode !== 0) throw new Error(`new pty: ${pty.message}`);
        const ptyPane = (JSON.parse(pty.message) as { pane: string }).pane;
        const ptyRefused = await ask({ op: 'cli-worker', action: 'send', pane: ptyPane, text: 'not for a pty' });
        const ptySent = await ask({ op: 'send', pane: ptyPane, text: 'echo ok' });

        // r1: an OP seat caller (peer path through the role door) drives a second worker to done.
        const opened2 = await ask({ op: 'new', cli: 'codex', ws: 'Workers', cwd: ctx.universeRoot, command: [] });
        if (opened2.exitCode !== 0) throw new Error(`new cli (second): ${opened2.message}`);
        const opPane = (JSON.parse(opened2.message) as { pane: string }).pane;
        const opState = () => server.workerRegistry.list().find(row => row.id === opPane)?.state;
        peerSeat = { seat: 'OP', pane: 'scene-op-pane' };
        const opSent = await ask({ op: 'cli-worker', pane: opPane, action: 'send', text: 'op work' });
        if (opSent.exitCode === 0) await until(() => opState() === 'needs-approval', 'op worker needs-approval');
        const opAnswered = await ask({ op: 'cli-worker', pane: opPane, action: 'answer', allow: true });
        if (opAnswered.exitCode === 0) await until(() => opState() === 'done', 'op worker done');
        peerSeat = undefined;

        const stream = (server.workerRegistry.watchEvents?.(0) ?? []).filter(event => event.workerId === pane);
        const observed = {
          earlyAnswer: [earlyAnswer.exitCode, earlyAnswer.message],
          accepted: [sent.exitCode, answered.exitCode, steered.exitCode],
          device: { sends: codex.device.sends, steers: codex.device.steers, approvals: codex.device.approvals },
          steps: stream.filter(event => event.type === 'steer').map(event => event.detail ?? null),
          states: stream.filter(event => event.type === 'state').map(event => event.toState),
          gone: gone.map(result => [result.exitCode, result.message]),
          goneSideEffects,
          pty: { refused: [ptyRefused.exitCode, ptyRefused.message], sent: ptySent.exitCode, typed: typed.some(bytes => bytes.includes('echo ok')) },
          opSeat: { sent: [opSent.exitCode, opSent.exitCode === 0 ? 'accepted' : opSent.message], answered: [opAnswered.exitCode, opAnswered.exitCode === 0 ? 'accepted' : opAnswered.message], state: opState(), sends: opCodex.device.sends },
          credentialValuePrinted: JSON.stringify(stream).split(secret).length - 1,
        };
        const expected = {
          earlyAnswer: [1, 'els cli-worker: no open question'],
          accepted: [0, 0, 0],
          device: { sends: ['work'], steers: ['redirect'], approvals: ['accept'] },
          steps: ['send', 'answer:allow', 'steer'],
          states: ['working', 'needs-approval', 'working', 'done'],
          gone: [[1, 'els cli-worker: worker gone'], [1, 'els cli-worker: worker gone'], [1, 'els cli-worker: worker gone']],
          goneSideEffects: 0,
          pty: { refused: [1, `els cli-worker: ${ptyPane} is not a CLI worker`], sent: 0, typed: true },
          opSeat: { sent: [0, 'accepted'], answered: [0, 'accepted'], state: 'done', sends: ['op work'] },
          credentialValuePrinted: 0,
        };
        ctx.recorder.event('cli-worker-socket:result', { ...observed, line: `credential value printed ${observed.credentialValuePrinted}` });
        return JSON.stringify(observed) === JSON.stringify(expected)
          ? { ok: true }
          : { ok: false, reason: 'socket-driven CLI worker mismatch', diff: JSON.stringify({ observed, expected }) };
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
