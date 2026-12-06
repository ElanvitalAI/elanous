// Exercise actual els socket ownership in the isolated universe, not the host service.
import { mkdirSync } from 'node:fs';
import { shortSocketDir } from '../../world.js';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { startElsServer } from '../../../els/server.js';
import { elsSocketTaken } from '../../../els/protocol.js';
import type { SimWorldScenario } from '../types.js';

const noPty = (): never => { throw new Error('unexpected PTY'); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-STALE-SOCKET-TAKEOVER',
  title: 'Prove safe live socket ownership, stale recovery, and no restart loop',
  async run(ctx) {
    // Keep Unix socket paths short without creating anything outside the universe.
    const short = shortSocketDir(ctx.universeRoot, 'els');
    const root = join(short.dir, 'els-test');
    mkdirSync(root, { recursive: true });
    const socket = join(root, 'els', 'els.sock');
    const servers: Array<{ close(): Promise<void> }> = [];
    try {
      const owner = await startElsServer({ stateRoot: root, spawn: noPty });
      if ('exitCode' in owner) return { ok: false, reason: 'normal startup failed', diff: owner.message };
      servers.push(owner);
      const second = await startElsServer({ stateRoot: root, spawn: noPty });
      if (!('exitCode' in second)) servers.push(second);
      const ownerLive = await elsSocketTaken(socket);
      ctx.recorder.event('els.live-owner', { result: 'exitCode' in second ? second : 'started', ownerLive });
      // Under systemd Restart=on-failure, a nonzero refusal is retried. A clean one-line
      // refusal is the minimal stop contract (or a successful takeover keeping service live).
      const safeRefusal = 'exitCode' in second && second.exitCode === 0 && !second.message.includes('\n') && ownerLive === 'live';
      const takeover = !('exitCode' in second) && ownerLive === 'live';
      const liveDiff = `expected clean refusal or takeover with live socket; got ${JSON.stringify('exitCode' in second ? second : 'started')}, socket=${ownerLive}`;
      for (const server of servers.splice(0).reverse()) await server.close();
      // A child exiting without closing its listener leaves a genuine dead Unix socket.
      const stale = spawnSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(socket)}, () => process.exit(0))`], { encoding: 'utf8' });
      if (stale.status !== 0) return { ok: false, reason: 'stale socket fixture failed', diff: stale.stderr };
      const before = await elsSocketTaken(socket);
      const recovered = await startElsServer({ stateRoot: root, spawn: noPty });
      if (!('exitCode' in recovered)) servers.push(recovered);
      const after = await elsSocketTaken(socket);
      ctx.recorder.event('els.stale-recovery', { before, after, started: !('exitCode' in recovered) });
      if (!safeRefusal && !takeover) return { ok: false, reason: 'live owner refusal exits nonzero and can restart-loop', diff: liveDiff };
      if (before !== 'dead' || 'exitCode' in recovered || after !== 'live') return { ok: false, reason: 'dead socket recovery failed', diff: `expected dead -> live; got ${before} -> ${after}` };
      return { ok: true };
    } finally {
      for (const server of servers.reverse()) await server.close();
      short.close();
    }
  },
}];
