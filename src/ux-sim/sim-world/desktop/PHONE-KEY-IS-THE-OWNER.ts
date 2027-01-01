// PHONE-KEY-IS-THE-OWNER — the way the person's phone comes in: the headquarters' Tailnet gate names the device, the phone
// claims its key from a QR code there, and its chat connects with that key in the header. Its turn is the owner's: five
// everyday commands run without one question. The same key from another listed device, or by a road with no gate, is refused.
import * as acp from '@agentclientprotocol/sdk';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { runAcpServer } from '../../../acp/server.js';
import { makePhoneInvite } from '../../../auth/phone-keys.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { createWsBridge } from '../../../boot/ws-bridge.js';
import { requestDebugAudience } from '../../../nexus/api/debug-audience.js';
import { HQ_OPERATOR_SESSION_PATH } from '../../../nexus/api/tailnet-auth-contract.js';
import { PHONE_CLAIM_PATH, phoneAtGate } from '../../../nexus/api/phone-claim.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { closedPlaceAvailable } from '../../../shell-primitive/closed-place.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'PHONE-KEY-IS-THE-OWNER';
const EVERYDAY = [`python3 -c 'print(6*7)'`, 'date', 'whoami', 'ls -la', 'df -h'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'The chat of the person\'s own phone is the owner\'s chat, on that phone alone',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, id);
    const dir = join(ctx.universeRoot, 'state'), home = join(ctx.universeRoot, 'home'), owner = randomBytes(32).toString('hex');
    const before = { HOME: process.env.HOME, ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR };
    mkdirSync(dir, { recursive: true });
    mkdirSync(home, { recursive: true });
    const abort = new AbortController();
    try {
      process.env.HOME = home;
      process.env.ELANOUS_STATE_DIR = dir;
      const login = 'owner@example.test', base = 'http://hq.example.test';
      const access = { routes: [{ path: HQ_OPERATOR_SESSION_PATH, method: 'POST', logins: [login] }],
        operator: { company: 'a company', devices: ['desk'], phones: ['phoneA', 'phoneB'], member_server: 'https://members.example.test', address: 'https://hq.example.test' } };
      const devices: Record<string, string> = { '100.64.0.1': 'phoneA', '100.64.0.2': 'phoneB' };
      const ports = { tokenDir: dir, fetch: async () => new Response(null, { status: 404 }),
        whois: async (ip: string) => ({ Node: { StableID: devices[ip], ComputedName: 'a phone' }, UserProfile: { LoginName: login } }) };
      const from = (ip: string) => ({ 'tailscale-user-login': login, 'x-forwarded-for': ip });

      const claim = new Request(`${base}${PHONE_CLAIM_PATH}`, { method: 'POST', headers: from('100.64.0.1'),
        body: JSON.stringify({ code: makePhoneInvite({ dir, headquarters: true }).code, device: 'my phone' }) });
      const claimed = await phoneAtGate(claim, PHONE_CLAIM_PATH, access as never, ports);
      const key = claimed?.status === 200 ? String((await claimed.json() as { token: string }).token) : '';
      if (!key) return fail(`the phone got no key at the gate: ${claimed?.status}`);

      let ran: { command: string; said: string }[] = [], audience = '';
      let accept!: AcpConnectionHandler;
      let ready!: () => void;
      const started = new Promise<void>((resolve) => { ready = resolve; });
      const server = runAcpServer({ shutdownSignal: abort.signal,
        transportFactory: async (onPeer) => { accept = onPeer; ready(); return { kind: 'in-process', address: 'test://phone', close: async () => {} }; },
        runTurn: async (turn) => {
          audience = String(turn.audience);
          const surface = toolSurface('chat');
          const dispatch = acpApprovalGatedDispatch(turn, (name, args) => surface.dispatch(name, args as Record<string, unknown>, { cwd: home, signal: new AbortController().signal, sessionId: turn.sessionId }), new AbortController().signal);
          for (const command of EVERYDAY) {
            const result = await dispatch('Bash', { command }) as { stdout?: string; output?: string };
            ran.push({ command, said: String(result.stdout ?? result.output ?? '') });
          }
          await turn.push('done');
        } });
      await Promise.race([started, server.then(() => { throw new Error('server stopped before transport'); })]);
      const audiences = new WeakMap<Request, Awaited<ReturnType<typeof requestDebugAudience>>>();
      const bridge = createWsBridge({ hostname: '127.0.0.1', port: 45123, acpOnConnection: accept, ...buildNexusWsBridgeAuth(owner),
        acpAudienceForUpgrade: (req) => audiences.get(req) ?? 'unknown', trace: () => {} });
      // As the headquarters does it: the gate first, then who asks, then the upgrade.
      const open = async (headers: Record<string, string>, gate = true) => {
        const upgrade = new Request(`${base}/v1/acp`, { headers: { upgrade: 'websocket', authorization: `Bearer ${key}`, ...headers } });
        if (gate && await phoneAtGate(upgrade, '/v1/acp', access as never, ports)) throw new Error('the gate answered the socket itself');
        audiences.set(upgrade, await requestDebugAudience(upgrade, { bearerToken: owner } as never));
        let data: unknown;
        const refused = bridge.tryUpgrade(upgrade, { requestIP: () => ({ address: '127.0.0.1' }), upgrade: (_req, o) => { data = o?.data; return true; } });
        return { refused: refused?.status, data };
      };
      const mine = await open(from('100.64.0.1'));
      if (mine.refused || !mine.data) return fail(`the person's own phone was refused: ${mine.refused}`);
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const readable = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
      const socket = { data: mine.data, send: (chunk: string | Uint8Array) => controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk), close: () => {} };
      bridge.websocket.open!(socket);
      const writable = new WritableStream<Uint8Array>({ write(chunk) { bridge.websocket.message!(socket, chunk); } });
      const asked: string[] = [];
      const client = acp.client({ name: 'phone' }).onNotification(acp.methods.client.session.update, () => {})
        .onRequest(acp.methods.client.session.requestPermission, async ({ params }) => { asked.push(String(params.toolCall.title)); return { outcome: { outcome: 'cancelled' as const } }; })
        .connect(acp.ndJsonStream(writable, readable));
      await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
      const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: home, mcpServers: [] });
      await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: '오늘 날짜랑 남은 용량 알려 줘' }] });
      bridge.websocket.close!(socket, 1000, '');

      if (audience !== 'operator') return fail(`the phone's chat was not the owner's: ${audience}`);
      // Without a closed place (not macOS) the computation is asked about for everyone; the rest only look.
      const expected = closedPlaceAvailable() ? 0 : 1;
      if (asked.length !== expected) return fail(`questions on the phone: ${asked.length} ${asked.join(' | ').slice(0, 300)}`);
      const silent = ran.filter((one) => !one.said.trim() && (expected === 0 || !one.command.startsWith('python3')));
      if (ran.length !== EVERYDAY.length || silent.length) return fail(`an everyday command said nothing: ${ran.length} ${silent.map((one) => one.command).join(', ')}`);
      const other = await open(from('100.64.0.2'));
      if (other.refused !== 401) return fail(`the same key from another listed phone was not refused: ${other.refused}`);
      const around = await open(from('100.64.0.1'), false);
      if (around.refused !== 401) return fail(`the same key without the gate was not refused: ${around.refused}`);
      ctx.recorder.event('phone.owner-chat', { closedPlace: closedPlaceAvailable(), asked: asked.length });
      return { ok: true };
    } catch (error) { return fail(error instanceof Error ? error.message : String(error)); }
    finally {
      abort.abort();
      for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  },
}];
