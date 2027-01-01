// PHONE-RELAY-PASEO — 실제 `phone link` 경로: 신원 파일 → 페어링 → 링크 → (링크만 읽는) 폰 → 릴레이 → 호스트.
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { createPublicKey } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { matchTempToken } from '../../../auth/temp-tokens.js';
import { ensureAdminToken } from '../../../auth/token-store.js';
import { registerPwaInstance } from '../../../cli/pwa-registry.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createPhoneChannel } from '../../../relay/channel.js';
import { connectRelayHost, loadOrCreateRelayHostIdentity } from '../../../relay/host-connector.js';
import { MuxDecoder, MuxEncoder, MuxStreamState } from '../../../relay/mux.js';
import { startRelayServer } from '../../../relay/relay-server.js';

function next(socket: WebSocket, accept: (e: MessageEvent) => boolean): Promise<MessageEvent> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timed out waiting for relay frame')), 3000);
    const on = (e: MessageEvent) => { if (!accept(e)) return; clearTimeout(t); socket.removeEventListener('message', on); resolve(e); };
    socket.addEventListener('message', on);
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'phone-relay-paseo',
  title: 'No tailnet: the phone link rides the relay with the host key pinned',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'phone-relay-paseo-'));
    const configDir = join(root, '.elanous');
    setElanousConfigDir(configDir);
    let relay: ReturnType<typeof startRelayServer> | undefined;
    let host: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
    let socket: WebSocket | undefined;
    try {
      const identity = await loadOrCreateRelayHostIdentity();
      const hostKey = (createPublicKey(identity.hostSigningKey).export({ format: 'der', type: 'spki' }) as Buffer)
        .subarray(-32).toString('base64url');
      relay = startRelayServer({ port: 0, hostname: '127.0.0.1', trustedHostKeys: new Map([[identity.serverId, hostKey]]) });
      if (!relay.port) return { ok: false, diff: 'relay did not bind a TCP port' };
      let seenAuth: string | undefined;
      host = await connectRelayHost({
        relayUrl: `ws://127.0.0.1:${relay.port}/host`,
        daemonKeys: identity.daemonKeys,
        hostSigningKey: identity.hostSigningKey,
        handleRequest(request) { seenAuth = request.headers.get('authorization') ?? undefined; return new Response('ok-from-host'); },
      });

      const owner = ensureAdminToken({ configDir });
      writeFileSync(join(configDir, 'config.json'), JSON.stringify({
        nexus: { relay: { enabled: true, url: `ws://127.0.0.1:${relay.port}` } },
      }));
      registerPwaInstance({
        pid: process.pid, ports: [relay.port], mode: 'static', kind: 'test', cwd: process.cwd(),
        daemonDir: configDir, shareMounted: false, https: false, startedAt: new Date().toISOString(),
      }, { registryPath: join(configDir, 'pwa-registry.json') });
      const issue = (...flags: string[]) => spawnElanousSync([
        '--config-dir', configDir, 'phone', 'link', '--no-qr', ...flags,
      ], { stateDir: configDir, env: { NODE_ENV: 'test', HOME: join(root, 'home'), PATH: process.env.PATH }, encoding: 'utf8', timeout: 10000 });
      const issued = issue('--relay'); // whatever this test computer has of a private network
      const line = issued.stdout?.toString().split(/\r?\n/).find(s => s.startsWith('elanous://connect?'));
      if (issued.status !== 0 || !line) return { ok: false, diff: `phone link failed (exit ${issued.status}): ${issued.stderr?.toString().trim().split('\n')[0]?.slice(0, 200)}` };
      const link = new URL(line).searchParams;
      const token = link.get('token');
      if (!token || !link.get('relay') || !link.get('key')) return { ok: false, diff: 'incomplete CLI relay link' };
      // The phone gets a key that ends within a day, never the key of the owner.
      if (token === owner || !matchTempToken(token)) return { ok: false, diff: 'the relay link does not carry a key of its own' };
      const expectedAuth = `Bearer ${token}`;
      const conflict = issue('--simulator', '--relay');
      if (conflict.status !== 1 || !conflict.stderr.includes('--simulator') || !conflict.stderr.includes('--relay')
        || conflict.stdout.includes('elanous://connect?')) return { ok: false, diff: 'expected simulator/relay conflict' };
      ctx.recorder.event('desktop.phone-relay-paseo.link', { route: 'relay', seed: ctx.seed });

      // 폰 쪽: 링크에 든 것만 쓴다.
      const pinned = new Uint8Array(Buffer.from(link.get('key')!, 'base64'));
      socket = new WebSocket(link.get('relay')!);
      socket.binaryType = 'arraybuffer';
      await next(socket, e => typeof e.data === 'string' && JSON.parse(e.data).type === 'connected');
      const wrong = await createPhoneChannel(pinned, new Uint8Array(32).fill(1));
      const phone = await createPhoneChannel(pinned, identity.daemonKeys.publicKey, new Uint8Array(32).fill(9));
      if (!phone.ok) return { ok: false, diff: `pinned key refused: ${phone.reason}` };
      const streams = new MuxStreamState();
      const enc = new MuxEncoder(streams);
      const dec = new MuxDecoder(streams);
      const send = (frame: Parameters<typeof enc.encode>[0]) => {
        const e = enc.encode(frame); if (!e.ok) throw new Error(e.reason);
        const s = phone.value.channel.seal(e.value); if (!s.ok) throw new Error(s.reason);
        socket!.send(s.value);
      };
      socket.send(new Uint8Array(phone.value.phonePublicKey));
      send({ streamId: 1, kind: 'open', protocol: 'http', method: 'GET', path: '/v1/health', headers: { host: 'nexus.local', authorization: `Bearer ${token}` } });
      send({ streamId: 1, kind: 'end' });
      const reply = await next(socket, e => typeof e.data !== 'string');
      const opened = phone.value.channel.open(new Uint8Array(reply.data as ArrayBuffer));
      const muxed = opened.ok ? dec.decode(opened.value) : undefined;
      const body = muxed?.ok && muxed.value.kind === 'data'
        ? JSON.parse(new TextDecoder().decode(muxed.value.data)) as { status: number; body: string } : undefined;
      const served = body?.status === 200 && Buffer.from(body.body, 'base64').toString() === 'ok-from-host';
      ctx.recorder.event('desktop.phone-relay-paseo.outcome', { served, authReachedHost: seenAuth === expectedAuth, wrongKeyRefused: !wrong.ok });
      const checks = [served, seenAuth === expectedAuth, !wrong.ok];
      return checks.every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(checks), reason: 'phone relay link did not carry an authenticated request' };
    } finally {
      socket?.close();
      host?.close();
      relay?.stop();
      resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
