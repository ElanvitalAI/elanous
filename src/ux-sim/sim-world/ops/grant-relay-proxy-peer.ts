// GRANT-RELAY-PROXY-PEER — a public grant relay behind a TLS proxy names the caller from X-Forwarded-For only when the
// socket peer is a trusted proxy. A host-local overlay sets public_base, trusted proxies, and the per-peer redeem limit.
// Drives the real serve path (serveGrantRelay → withPeer) and loadGrantPolicy. A loopback forwarder stands in for the
// TLS proxy; an untrusted client talks to the relay socket directly. Expected peers, statuses, and the public base are
// independent literals, never values read back from the product under test.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { loadGrantPolicy, type GrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { serveGrantRelay } from '../../../kit/compute-grant/relay-peer.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const CLIENT_A = '203.0.113.10';
const CLIENT_B = '203.0.113.20';
const SPOOFED = '198.51.100.77';
const PUBLIC_BASE = 'https://relay.example.test';
const PACKAGED_PEER_LIMIT = 120;
const OVERLAY_PEER_LIMIT = 2;

interface RelayWorld {
  readonly base: string;
  readonly audit: readonly GrantAuditRow[];
  readonly code: string;
  stop(): void;
  close(): void;
}

function startRelay(dbPath: string, policy: () => GrantPolicy): RelayWorld {
  const store = new GrantStore(dbPath);
  const audit: GrantAuditRow[] = [];
  const relay = makeGrantRelay({
    store, policy, adapters: {}, keyFor: async () => null,
    peer: (req) => req.headers.get('x-eln-peer') || null,
    record: (row) => audit.push(row),
  });
  const loaded = policy();
  const server = serveGrantRelay({
    relay, hostname: loaded.relay.bind, port: 0, trustedProxies: loaded.relay.trustedProxies,
  });
  const grant = store.createGrant({
    label: 'Class credit', provider: 'runpod', secretRef: 'sim', budgetMicros: 1_000_000,
    perSeatMicros: 100_000, expiresAt: '2099-01-01T00:00:00.000Z', allow: [], runsPerHour: 1, concurrent: 1,
  });
  return {
    base: `http://127.0.0.1:${server.port}`,
    audit, code: store.share(grant.id, 40, null).code,
    stop: () => { server.stop(true); },
    close: () => { store.close(); },
  };
}

/** What Caddy does: the socket the relay sees is this loopback proxy, and it appends the client it was told. */
function proxyTo(relayBase: string): ReturnType<typeof Bun.serve> {
  return Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch: async (req) => {
      const url = new URL(req.url);
      const headers = new Headers(req.headers);
      const client = headers.get('x-test-client') ?? '';
      headers.delete('x-test-client');
      const prior = headers.get('x-forwarded-for');
      headers.set('x-forwarded-for', prior ? `${prior}, ${client}` : client);
      return fetch(`${relayBase}${url.pathname}${url.search}`, {
        method: req.method, headers, body: req.method === 'GET' ? undefined : await req.arrayBuffer(),
      });
    },
  });
}

function asClient(client: string): (url: string, init?: RequestInit) => Promise<Response> {
  return (url, init) => {
    const headers = new Headers(init?.headers);
    headers.set('x-test-client', client);
    return fetch(url, { ...init, headers });
  };
}

async function preview(base: string, code: string, fetchImpl: (url: string, init?: RequestInit) => Promise<Response>): Promise<{ status: number; code: string }> {
  const response = await fetchImpl(`${base}/v1/grant/preview`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }),
  });
  const body = await response.json() as { error?: { code?: string } };
  return { status: response.status, code: body.error?.code ?? (response.status === 200 ? 'ok' : String(response.status)) };
}

const UNTRUSTED_SOCKET = '192.0.2.9';

/** One HTTP/1.1 POST from a socket address that is not a trusted proxy. Bun fetch cannot choose a source address, and
 *  inside `unshare -rn` every fetch comes from 127.0.0.1 — which this relay trusts. */
function httpPostFrom(host: string, port: number, path: string, jsonBody: string, headers: Record<string, string>, localAddress: string): Promise<{ status: number; body: string }> {
  const payload = Buffer.from(jsonBody);
  const lines = [
    `POST ${path} HTTP/1.1`,
    `Host: ${host}:${port}`,
    'Content-Type: application/json',
    `Content-Length: ${payload.length}`,
    'Connection: close',
    ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`),
    '', '',
  ];
  return new Promise((resolve, reject) => {
    const head = Buffer.from(lines.join('\r\n'));
    const socket = connect({ host, port, localAddress }, () => socket.end(Buffer.concat([head, payload])));
    const chunks: Uint8Array[] = [];
    socket.on('data', (chunk: Uint8Array) => chunks.push(chunk));
    socket.on('error', reject);
    socket.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const split = raw.indexOf('\r\n\r\n');
      const head = split >= 0 ? raw.slice(0, split) : raw;
      const body = split >= 0 ? raw.slice(split + 4) : '';
      const status = Number(/^HTTP\/\d\.\d (\d+)/.exec(head)?.[1] ?? 0);
      resolve({ status, body });
    });
  });
}

function fail(diff: string): SimWorldScenarioOutcome {
  return { ok: false, diff };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRANT-RELAY-PROXY-PEER',
    title: 'Trusted proxy yields distinct client peers; untrusted XFF is ignored; overlay sets public_base and per-peer limit',
    async run(ctx) {
      // `unshare -rn` starts with the loopback interface down, so a real socket on 127.0.0.1 is unreachable until `lo` is up.
      // Bring it up for this scene only; the OS network namespace still has no route anywhere else.
      let loopbackRaised = false;
      try {
        execFileSync('ip', ['link', 'set', 'lo', 'up'], { stdio: 'ignore' });
        loopbackRaised = true;
      } catch { /* already up, or this host has no `ip` — the fetch below reports that */ }
      const overlayDir = join(ctx.universeRoot, 'relay-overlay');
      mkdirSync(overlayDir, { recursive: true });
      const overlayPath = join(overlayDir, 'relay.local.yaml');
      writeFileSync(overlayPath, [
        'relay:',
        `  public_base: ${PUBLIC_BASE}`,
        '  trusted_proxies: ["127.0.0.1"]',
        `  redeem_fail_per_peer_per_min: ${OVERLAY_PEER_LIMIT}`,
        '',
      ].join('\n'));
      const previous = process.env.ELANOUS_GRANT_RELAY_LOCAL;
      process.env.ELANOUS_GRANT_RELAY_LOCAL = overlayPath;
      const worlds: RelayWorld[] = [];
      const proxies: ReturnType<typeof Bun.serve>[] = [];
      const stopAll = () => {
        for (const proxy of proxies) proxy.stop(true);
        for (const world of worlds) { world.stop(); world.close(); }
      };
      try {
        const policy = loadGrantPolicy();
        if (policy.relay.publicBase !== PUBLIC_BASE) return fail(`overlay public_base is ${String(policy.relay.publicBase)}, expected ${PUBLIC_BASE}`);
        if (policy.relay.trustedProxies.join(',') !== '127.0.0.1') return fail(`overlay trusted proxies ${policy.relay.trustedProxies.join(',') || '(none)'}, expected 127.0.0.1`);
        if (policy.relay.redeemFailPerPeerPerMin !== OVERLAY_PEER_LIMIT) {
          return fail(`overlay per-peer limit ${policy.relay.redeemFailPerPeerPerMin}, expected ${OVERLAY_PEER_LIMIT} (packaged default is ${PACKAGED_PEER_LIMIT})`);
        }

        const proxied = startRelay(join(ctx.universeRoot, 'proxied.sqlite'), () => loadGrantPolicy());
        worlds.push(proxied);
        const proxy = proxyTo(proxied.base);
        proxies.push(proxy);
        const via = `http://127.0.0.1:${proxy.port}`;
        const wrong = proxied.code === 'ELN-2222-2222' ? 'ELN-3333-3333' : 'ELN-2222-2222';

        const firstA = await preview(via, wrong, asClient(CLIENT_A));
        const firstB = await preview(via, proxied.code, asClient(CLIENT_B));
        const secondA = await preview(via, wrong, asClient(CLIENT_A));
        const thirdA = await preview(via, wrong, asClient(CLIENT_A));
        const stillB = await preview(via, proxied.code, asClient(CLIENT_B));
        ctx.recorder.event('proxy-peers', {
          statuses: [firstA.status, firstB.status, secondA.status, thirdA.status, stillB.status],
          codes: [firstA.code, firstB.code, secondA.code, thirdA.code, stillB.code],
        });
        if (firstA.status !== 404 || firstA.code !== 'unknown-code') return fail(`client A first miss: HTTP ${firstA.status} ${firstA.code}`);
        if (firstB.status !== 200 || firstB.code !== 'ok') return fail(`client B valid preview: HTTP ${firstB.status} ${firstB.code}`);
        if (secondA.status !== 404 || secondA.code !== 'unknown-code') return fail(`client A second miss: HTTP ${secondA.status} ${secondA.code}`);
        if (thirdA.status !== 429 || thirdA.code !== 'rate-limited') return fail(`client A third miss: HTTP ${thirdA.status} ${thirdA.code}, expected 429 rate-limited`);
        if (stillB.status !== 200 || stillB.code !== 'ok') return fail(`client B after A's limit: HTTP ${stillB.status} ${stillB.code}`);
        const peers = new Set(proxied.audit.map((row) => row.peer));
        ctx.recorder.event('distinct-peers', { peers: [...peers] });
        if (!peers.has(CLIENT_A) || !peers.has(CLIENT_B) || peers.has('127.0.0.1')) {
          return fail(`proxy peers ${[...peers].join(',')}, expected ${CLIENT_A} and ${CLIENT_B}`);
        }

        const html = await (await asClient(CLIENT_A)(`${via}/g/${proxied.code}`)).text();
        ctx.recorder.event('public-base', { hasPublic: html.includes(encodeURIComponent(PUBLIC_BASE)) });
        if (!html.includes(encodeURIComponent(PUBLIC_BASE))) return fail(`landing page does not point at ${PUBLIC_BASE}`);
        if (html.includes(encodeURIComponent(proxied.base))) return fail(`landing page points at the loopback origin ${proxied.base}`);

        try { execFileSync('ip', ['addr', 'add', `${UNTRUSTED_SOCKET}/32`, 'dev', 'lo'], { stdio: 'ignore' }); }
        catch { /* already assigned on a rerun in the same namespace */ }
        const direct = startRelay(join(ctx.universeRoot, 'direct.sqlite'), () => loadGrantPolicy());
        worlds.push(direct);
        const directPort = Number(new URL(direct.base).port);
        const directWrong = direct.code === 'ELN-2222-2222' ? 'ELN-3333-3333' : 'ELN-2222-2222';
        const spoofedRaw = await httpPostFrom('127.0.0.1', directPort, '/v1/grant/preview', JSON.stringify({ code: directWrong }), {
          'X-Forwarded-For': SPOOFED, 'X-Eln-Peer': SPOOFED,
        }, UNTRUSTED_SOCKET);
        const spoofedBody = JSON.parse(spoofedRaw.body || '{}') as { error?: { code?: string } };
        const spoofedCode = spoofedBody.error?.code ?? (spoofedRaw.status === 200 ? 'ok' : String(spoofedRaw.status));
        const recorded = direct.audit.at(-1)?.peer ?? null;
        ctx.recorder.event('untrusted-xff', { status: spoofedRaw.status, code: spoofedCode, peer: recorded });
        if (spoofedRaw.status !== 404 || spoofedCode !== 'unknown-code') return fail(`untrusted socket miss: HTTP ${spoofedRaw.status} ${spoofedCode}`);
        if (recorded !== UNTRUSTED_SOCKET) return fail(`untrusted socket peer ${String(recorded)}, expected ${UNTRUSTED_SOCKET} (X-Forwarded-For ${SPOOFED} ignored)`);
        return { ok: true };
      } finally {
        stopAll();
        if (loopbackRaised) { try { execFileSync('ip', ['link', 'set', 'lo', 'down'], { stdio: 'ignore' }); } catch { /* namespace teardown drops it */ } }
        if (previous === undefined) delete process.env.ELANOUS_GRANT_RELAY_LOCAL;
        else process.env.ELANOUS_GRANT_RELAY_LOCAL = previous;
      }
    },
  },
];
