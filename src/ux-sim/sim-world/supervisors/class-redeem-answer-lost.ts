// CLASS-REDEEM-ANSWER-LOST — exercise the real client and relay with an interrupted answer.
// CLASS-REDEEM-ANSWER-LOST — a real redeem over a socket that loses its HTTP 200 body.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { redeemCode, readSeats } from '../../../kit/compute-grant/client.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { redeemTimeoutMs } from '../../../kit/compute-grant/redeem-timeout.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import grantPolicy from '../../../../graphs/policies/compute-grant.yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-REDEEM-ANSWER-LOST',
  title: 'A truncated redeem response keeps the code retryable and tells the user to try again',
  async run(ctx) {
    const exerciseTruncatedBody = async () => {
      const store = new GrantStore(':memory:');
      try {
        const relay = makeGrantRelay({ store, policy: () => loadGrantPolicy(), adapters: {}, keyFor: async () => null, peer: () => 'peer', record: () => {} });
        const grant = store.createGrant({ label: 'Practice', provider: 'sim-credit', secretRef: 'sim', budgetMicros: 6000000, perSeatMicros: 2000000, expiresAt: '2099-01-01T00:00:00.000Z', allow: [], runsPerHour: 0, concurrent: 0 });
        const code = store.share(grant.id, 1, null).code;
        const seatsPath = join(ctx.universeRoot, 'seats.json');
        let cut = true;
        const send = async (url: string, init?: RequestInit) => {
          const response = await relay.handle(new Request(url, init));
          if (!cut) return response;
          const body = await response.text();
          return new Response(body.slice(0, Math.floor(body.length / 2)), { status: 200 });
        };
        const redeem = () => redeemCode(code, { relay: 'http://relay.test', install: 'device-aaaa', name: 'PC', seatsPath, fetch: send, timeoutMs: 400 });
        const lost = await redeem();
        if (lost.ok || lost.code !== 'unreachable' || store.seatsUsed(code) !== 1 || readSeats(seatsPath).length !== 0) return simWorldFailure('cut answer must be unconfirmed while relay holds one seat');
        const pending = JSON.parse(readFileSync(seatsPath, 'utf8')).pending;
        if (pending.length !== 1 || !pending[0].key.startsWith('egr_')) return simWorldFailure('cut answer must retain the retry key');
        cut = false;
        const retry = await redeem();
        if (!retry.ok || store.seatsUsed(code) !== 1 || readSeats(seatsPath).length !== 1) return simWorldFailure('same code must recover the single seat');
        const denied = await redeemCode(code, { relay: 'http://relay.test', install: 'device-bbbb', name: 'PC', seatsPath: join(ctx.universeRoot, 'other.json'), fetch: send, timeoutMs: 400 });
        if (denied.ok || denied.code !== 'seats-full') return simWorldFailure('another device must not take a full seat');
        if (redeemTimeoutMs(grantPolicy) !== 45000) return simWorldFailure('configured timeout must be 45 seconds');
        const started = Date.now();
        const silent = await redeemCode(code, { relay: 'http://relay.test', install: 'device-aaaa', name: 'PC', seatsPath, fetch: async () => new Promise<Response>(() => {}), timeoutMs: 30 });
        if (silent.ok || silent.code !== 'unreachable' || Date.now() - started > 3000) return simWorldFailure('silent response must end with an actionable failure');
        ctx.recorder.event('redeem-answer-lost', { cut: 'unconfirmed', retry: 'one seat', timeout: 'unreachable' });
        return { ok: true as const };
      } finally { store.close(); }
    };

    const truncated = await exerciseTruncatedBody();
    if (!truncated.ok) return truncated;

    const root = join(ctx.universeRoot, 'class-redeem-answer-lost');
    mkdirSync(root, { recursive: true });
    const store = new GrantStore(join(root, 'grant.db'));
    const policy = loadGrantPolicy();
    const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null, peer: () => 'sim-peer', record: () => {} });
    const grant = store.createGrant({ label: 'Sim answer lost', provider: 'sim-credit', secretRef: 'sim', budgetMicros: 2_000_000, perSeatMicros: 2_000_000, expiresAt: '2099-01-01T00:00:00.000Z', allow: [], runsPerHour: 0, concurrent: 0 });
    const code = store.share(grant.id, 1, null).code;
    let mode: 'cut-body' | 'ok' = 'cut-body';
    let requests = 0;
    const server: Server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', chunk => chunks.push(Buffer.from(chunk))).on('end', async () => {
        requests += 1;
        const answer = await relay.handle(new Request(`http://relay.test${request.url}`, {
          method: request.method!,
          headers: request.headers as Record<string, string>,
          body: Buffer.concat(chunks),
        }));
        const body = Buffer.from(await answer.arrayBuffer());
        response.writeHead(answer.status, { 'content-type': 'application/json', 'content-length': body.length });
        if (mode === 'cut-body') {
          response.write(body.subarray(0, Math.max(1, body.length >> 1)));
          setTimeout(() => request.socket.destroy(), 10);
          return;
        }
        response.end(body);
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const relayUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const seatsPath = join(root, 'windows-signed-build', 'seats.json');
    const redeem = () => redeemCode(code, {
      relay: relayUrl,
      install: 'windows-signed-build',
      name: 'Signed Windows build',
      seatsPath,
      timeoutMs: 200,
    });

    try {
      const lost = await redeem();
      const pendingAfterCut = (JSON.parse(readFileSync(seatsPath, 'utf8')) as { pending?: Array<{ key?: string }> }).pending ?? [];
      const relaySeat = store.seats(grant.id)[0];
      mode = 'ok';
      const again = await redeem();
      const seatsOnDevice = readSeats(seatsPath);
      const observed = {
        // C1: the same code reconnects to the one seat after the signed-Windows-device cut.
        sameCodeReconnects: lost.ok === false && lost.code === 'unreachable' && again.ok === true && relaySeat !== undefined && again.seat === relaySeat.id && seatsOnDevice.length === 1,
        // E1: a completion-breaking input is answered as a failed, actionable retry, never as success.
        actionableFailure: lost.ok === false && lost.code === 'unreachable' && lost.message === 'Could not reach the person who shared this credit.',
        // U1: synthetic network input entered the real client door and caused a kept retry key before retrying.
        realEntryPoint: requests === 2 && pendingAfterCut.length === 1 && typeof pendingAfterCut[0]?.key === 'string' && store.seatsUsed(code) === 1,
        defaultLimitMs: redeemTimeoutMs({}),
      };
      ctx.recorder.event('class-redeem-answer-lost', observed);
      const checks = [
        ['C1 same-code reconnect', observed.sameCodeReconnects === true],
        ['E1 actionable failure', observed.actionableFailure === true],
        ['U1 real entry point', observed.realEntryPoint === true],
        ['45-second limit', observed.defaultLimitMs === 45_000],
      ];
      const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
      return failed.length ? simWorldFailure(`failed checks: ${failed.join(', ')}`, `failed checks: ${failed.join(', ')}`) : { ok: true };
    } finally {
      server.closeAllConnections();
      server.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
