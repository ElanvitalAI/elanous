// Tailscale sharing hands a visitor to this computer as a plain local connection. Real listener, real sockets, real token
// check; only Tailscale's forward is a plain local connection to the door, which is exactly what it makes.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAuthVerifier, type AcpAuthVerifier } from '../../../acp/transport/auth.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { ensureAdminToken } from '../../../auth/token-store.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { HQ_OPERATOR_SESSION_PATH } from '../../../nexus/api/tailnet-auth-contract.js';
import { resetTailnetPolicyCache } from '../../../nexus/api/tailnet-auth.js';
import { visitorDoorAnswers, visitorDoorPort } from '../../../nexus/api/visitor-door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'SHARE-NEEDS-THE-KEY';
const RPC = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

/** What the socket says first: opened for work, or turned away. */
export function socketAnswer(url: string, headers: Record<string, string>, first: string | Uint8Array): Promise<string> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers } as never);
    const timer = setTimeout(() => { resolve('silent'); ws.close(); }, 1_000); // wait-reason: a local socket that says nothing for this long was let in
    const say = (what: string) => { clearTimeout(timer); resolve(what); ws.close(); };
    ws.onopen = () => ws.send(first as string);
    ws.onmessage = (m) => { if (typeof m.data === 'string') say(m.data.includes('"ok":false') ? 'refused' : 'answered'); }; // the voice line says its refusal in bytes and closes
    ws.onclose = () => say('refused');
    ws.onerror = () => say('refused');
  });
}

export async function shareWorld(root: string, verifier?: (key: string) => AcpAuthVerifier, chat?: AcpConnectionHandler, more: Record<string, unknown> = {}, parts: Record<string, unknown> = {}) {
  const before = getElanousConfigDirOverride();
  setElanousConfigDir(root);
  const key = ensureAdminToken({ configDir: root });
  let voices = 0, talks = 0;
  const server = startNexusHttpServer({
    startPort: 42_000 + (randomBytes(2).readUInt16BE() % 8_000), hostname: '127.0.0.1', visitorDoor: true, desktopSecretHome: root, ...parts,
    metaApi: { bearerToken: key, history: { summary: () => [{ id: 'private' }] }, ...more },
    wsBridge: {
      wsAuthVerifier: verifier?.(key) ?? createAuthVerifier([{ token: key, issuedAt: 0 }]),
      acpOnConnection: chat ?? (async () => { talks += 1; }),
      voiceAdapter: { available: true, openSession: async () => { voices += 1; return { onDownstream: () => () => {}, pushUpstream() {}, finalize: async () => {}, close: async () => {} }; } },
    },
  } as never);
  const own = `http://127.0.0.1:${server.port}`, shared = `http://127.0.0.1:${visitorDoorPort(server.port)}`;
  // Everything a page of the owner's own browser would say about itself.
  const claims = (base: string) => ({ origin: base, referer: `${base}/app/`, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', host: new URL(base).host });
  const stop = () => { server.stop(); if (before === undefined) resetElanousConfigDir(); else setElanousConfigDir(before); };
  return { key, server, stop, own, shared, claims, counts: () => ({ voices, talks }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHARE-NEEDS-THE-KEY', title: 'A visitor over the private network does nothing without the key; the window on the computer itself keeps working',
  async run(ctx) {
    const w = await shareWorld(ctx.universeRoot);
    const no = (what: string) => simWorldFailure(what, id);
    const read = (base: string, headers: Record<string, string>) => fetch(`${base}/v1/sessions`, { headers }).then((r) => r.status);
    const tools = (base: string, headers: Record<string, string>) => fetch(`${base}/v1/mcp`, { method: 'POST', body: RPC, headers: { 'content-type': 'application/json', ...headers } }).then((r) => r.status);
    const bearer = { authorization: `Bearer ${w.key}` };
    const hello = (token?: string) => { const p = new TextEncoder().encode(JSON.stringify(token ? { token } : {})); const f = new Uint8Array(4 + p.length); f[0] = 3; f.set(p, 4); return f; };
    const ws = w.shared.replace('http', 'ws'), ownWs = w.own.replace('http', 'ws');
    try {
      if (!await visitorDoorAnswers(w.server.port)) return no('the door for visitors is not there');
      for (const h of [{}, w.claims(w.shared), w.claims(w.own), { 'sec-fetch-site': 'same-origin' }, { authorization: 'Bearer wrong' }]) {
        const got = await read(w.shared, h as Record<string, string>);
        if (got !== 401) return no(`a visitor without the key read the conversations (${got})`);
      }
      const withKey = await read(w.shared, bearer);
      if (withKey !== 200) return no(`a visitor with the key is turned away (${withKey})`);
      const ownPage = await read(w.own, w.claims(w.own));
      if (ownPage !== 200) return no(`the owner's own window is turned away (${ownPage})`);

      if (await tools(w.shared, {}) !== 401) return no('a visitor without the key reached the tools');
      if (await tools(w.shared, bearer) !== 200) return no('a visitor with the key does not reach the tools');

      if (await socketAnswer(`${ws}/v1/acp`, w.claims(w.shared), '{}') !== 'refused') return no('a visitor without the key opened the chat line');
      if (w.counts().talks) return no('a chat began for a visitor without the key');
      if (await socketAnswer(`${ws}/v1/acp`, {}, JSON.stringify({ kind: 'auth', token: w.key })) !== 'answered' || w.counts().talks !== 1) return no('a visitor with the key gets no chat line');
      await socketAnswer(`${ownWs}/v1/acp`, w.claims(w.own), '{}');
      if (w.counts().talks !== 2) return no("the owner's own window gets no chat line");

      if (await socketAnswer(`${ws}/v1/voice/ws`, w.claims(w.shared), hello()) !== 'refused' || w.counts().voices) return no('a visitor without the key used the voice line');
      await socketAnswer(`${ws}/v1/voice/ws`, {}, hello(w.key));
      if (w.counts().voices !== 1) return no('a visitor with the key gets no voice line');
      return { ok: true };
    } finally { w.stop(); }
  },
}, {
  id: 'SHARE-LEAVES-A-HEADQUARTERS-ITS-GATE', title: 'A headquarters with an operator gate keeps its own road; the listed laptop and tablet come in with a ticket, nobody without',
  async run(ctx) {
    const login = 'owner@example.test', address = 'https://hq.example.ts.net:8443', member = 'https://api.example.test';
    const no = (what: string) => simWorldFailure(what, 'SHARE-LEAVES-A-HEADQUARTERS-ITS-GATE');
    // Two things of the outside are played: `tailscale whois` (a program on the PATH) and the member server.
    const bin = join(ctx.universeRoot, 'bin'), policy = join(ctx.universeRoot, 'policy.yaml');
    mkdirSync(bin, { recursive: true });
    const node = (id: string, name: string) => JSON.stringify({ Node: { StableID: id, ComputedName: name }, UserProfile: { LoginName: login } });
    writeFileSync(join(bin, 'tailscale'), `#!/bin/sh\ncase "$3" in\n100.64.0.1) echo '${node('nLaptop', 'laptop')}';;\n100.64.0.5) echo '${node('nTablet', 'tablet')}';;\n*) echo '${node('nOther', 'other')}';;\nesac\n`);
    chmodSync(join(bin, 'tailscale'), 0o755);
    const gatePort = 52_000 + (randomBytes(2).readUInt16BE() % 8_000);
    writeFileSync(policy, JSON.stringify({ listen: { host: '127.0.0.1', port: gatePort, passThrough: true },
      routes: ['POST', 'DELETE'].map((method) => ({ method, path: HQ_OPERATOR_SESSION_PATH, logins: [login] })),
      operator: { member_server: member, company: 'acme', address, devices: ['nLaptop'], browsers: ['nTablet'] } }));
    const before = { path: process.env.PATH, policy: process.env.ELANOUS_NEXUS_TAILNET_POLICY }, realFetch = globalThis.fetch;
    const good = new Set(['laptop', 'tablet'].map((n) => `hqt_${n.padEnd(24, '0')}`));
    process.env.PATH = `${bin}:${before.path}`; process.env.ELANOUS_NEXUS_TAILNET_POLICY = policy; resetTailnetPolicyCache();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).startsWith(member)) return realFetch(input, init);
      const asked = JSON.parse(String(init?.body)) as { ticket: string; address: string };
      return good.delete(asked.ticket) && asked.address === address ? Response.json({ ok: true, company: 'acme' }) : Response.json({}, { status: 403 });
    }) as typeof fetch;
    const w = await shareWorld(ctx.universeRoot); // asks for the visitors' door, as every start in the operating universe does
    try {
      if (await visitorDoorAnswers(w.server.port)) return no('a headquarters opened the door for visitors: its address could be led there');
      // Serve in web mode sends these and drops what the caller wrote himself.
      const from = (ip: string) => ({ 'tailscale-user-login': login, 'x-forwarded-for': ip });
      const app = { ...from('100.64.0.1'), 'x-elanous-desktop': 'hq' }, page = { ...from('100.64.0.5'), 'x-elanous-desktop': 'hq-page', origin: address, 'sec-fetch-site': 'same-origin' };
      const gate = `http://127.0.0.1:${gatePort}`;
      const enter = async (headers: Record<string, string>, ticket?: string) => {
        const r = await fetch(gate + HQ_OPERATOR_SESSION_PATH, { method: 'POST', headers, body: JSON.stringify(ticket ? { ticket: `hqt_${ticket.padEnd(24, '0')}` } : {}) });
        return (await r.json() as { token?: string }).token;
      };
      const read = (headers: Record<string, string>) => fetch(`${gate}/v1/sessions`, { headers }).then((r) => r.status);
      for (const [who, headers, ticket] of [['laptop', app, 'laptop'], ['tablet', page, 'tablet']] as const) {
        if (await enter(headers)) return no(`the ${who} came in without a ticket`);
        const key = await enter(headers, ticket);
        if (!key) return no(`the listed ${who} with a good ticket stays outside`);
        if (await read({ ...headers, authorization: `Bearer ${key}` }) !== 200) return no(`the ${who} came in but sees nothing`);
        if (await enter(headers, ticket)) return no('a ticket worked twice');
        if (await read(headers) !== 401) return no(`the ${who} reads without a key`);
      }
      if (await enter({ ...app, 'x-forwarded-for': '100.64.0.9' }, 'laptop')) return no('a device that is not listed came in');
      return { ok: true };
    } finally {
      w.stop(); globalThis.fetch = realFetch; process.env.PATH = before.path;
      if (before.policy === undefined) delete process.env.ELANOUS_NEXUS_TAILNET_POLICY; else process.env.ELANOUS_NEXUS_TAILNET_POLICY = before.policy;
      resetTailnetPolicyCache();
    }
  },
}];
