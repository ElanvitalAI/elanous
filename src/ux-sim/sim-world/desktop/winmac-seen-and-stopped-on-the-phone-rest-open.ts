import * as acp from '@agentclientprotocol/sdk';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import { runAcpServer } from '../../../acp/server.js';
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import { claimPhoneInvite, makePhoneInvite } from '../../../auth/phone-keys.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-SEEN-AND-STOPPED-ON-THE-PHONE-REST-OPEN',
  title: 'A paired phone watches and stops without starting screen control',
  async run(ctx) {
    const abort = new AbortController();
    const phoneKey = claimPhoneInvite(makePhoneInvite({ dir: ctx.universeRoot }).code, 'Owner phone', { dir: ctx.universeRoot });
    if (!phoneKey) return simWorldFailure('phone claim failed', 'phone claim failed');
    const proof = buildNexusWsBridgeAuth('owner-token', { configDir: ctx.universeRoot }).wsAuthVerifier!.verify({ kind: 'auth', token: phoneKey.key });
    if (!proof.ok || !proof.phone) return simWorldFailure('phone key was refused', 'phone key was refused');
    const bridges = [createInProcessAcpBridge(), createInProcessAcpBridge(), createInProcessAcpBridge()];
    let release!: () => void, started!: () => void;
    const holding = new Promise<void>(resolve => { release = resolve; });
    const running = new Promise<void>(resolve => { started = resolve; });
    const server = runAcpServer({ shutdownSignal: abort.signal, extMethodAllowlist: ['elanous/screen'],
      screenEntryDeps: { stateRoot: () => ctx.universeRoot, platform: () => 'darwin', stopHand: () => {}, stopApp: async () => ({ stopped: true }),
        askModel: async () => JSON.stringify({ rows: [['Item', 'Total']] }),
        twoComputerRun: async (_parts, _call, plan) => { started(); if (!plan.signal.aborted) await new Promise<void>(resolve => plan.signal.addEventListener('abort', () => resolve(), { once: true })); await holding; return { ok: false, reason: 'stopped' }; },
      },
      transportFactory: async (accept) => {
        for (const [i, bridge] of bridges.entries()) void accept({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: `scene-${i}`, audience: i === 2 ? 'member' : 'operator', localDesktop: i === 0, ...(i === 1 ? { phone: proof.phone } : {}), close: async () => {} });
        return { kind: 'in-process', address: 'test://screen', close: async () => {} };
      },
    });
    const clients = bridges.map(bridge => acp.client({ name: 'scene' }).onNotification(acp.methods.client.session.update, () => {}).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable)));
    const fail = (message: string, value: unknown) => simWorldFailure(`${message}: ${JSON.stringify(value)}`, message);
    try {
      for (const client of clients) await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
      const [desktop, phone, member] = clients;
      const { sessionId } = await desktop!.agent.request(acp.methods.agent.session.new, { cwd: ctx.universeRoot, mcpServers: [] });
      await phone!.agent.request(acp.methods.agent.session.load, { sessionId, cwd: ctx.universeRoot, mcpServers: [] });
      await member!.agent.request(acp.methods.agent.session.load, { sessionId, cwd: ctx.universeRoot, mcpServers: [] });
      const ask = (client: typeof desktop, action: string, extra: Record<string, unknown> = {}) => client!.agent.request('elanous/screen', { sessionId, action, ...extra }) as Promise<any>;
      const params = { app: 'Excel', say: 'on Windows total the office sheet and put the result into Mac Keynote' };
      for (const action of ['prepare', 'run']) { const result = await ask(phone, action, params); if (result.ok !== false || result.reason !== 'unauthorized') return fail(`phone ${action} refused`, result); }
      const other = await ask(member, 'state'); if (other.ok !== false || other.reason !== 'unauthorized') return fail('member refused', other);
      const prepared = await ask(desktop, 'prepare', params); if (!prepared.ok) return fail('desktop prepare', prepared);
      const job = ask(desktop, 'run', { ...params, approvalId: prepared.approvalId, planHash: prepared.planHash });
      await running;
      const state = await ask(phone, 'state');
      if (JSON.stringify(state) !== JSON.stringify({ ok: true, state: 'running', computers: ['mac', 'windows'] })) return fail('phone sees running computers', state);
      const stop = ask(phone, 'stop');
      release();
      const stopped = await stop; await job;
      if (stopped.ok !== true || stopped.stopped !== true) return fail('phone stop', stopped);
      const idle = await ask(phone, 'state'); if (JSON.stringify(idle) !== JSON.stringify({ ok: true, state: 'idle', computers: [] })) return fail('phone sees idle', idle);
      const unconfirmed = createScreenEntryService({ stateRoot: () => ctx.universeRoot, stopHand: () => {}, stopApp: async () => ({ stopped: false }) });
      const result = await unconfirmed.stop({ sessionId: 'owner', isLocalDesktop: true, isOperator: true });
      if (result.ok || result.reason !== 'stop_unconfirmed') return fail('desktop stop unconfirmed', result);
      ctx.recorder.event('screen.phone', { checks: ['state', 'stop', 'prepare refused', 'run refused', 'member refused', 'unconfirmed'] });
      return { ok: true };
    } finally { release(); abort.abort(); await server; }
  },
}];
