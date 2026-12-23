import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { ensureCliChildProducer } from '../../../els/cli-child-producer.js';
import { createChildTabs } from '../../../els/child-tabs.js';
import { createFederation } from '../../../els/federation.js';
import { dispatchChild, type ElsRequest } from '../../../els/server.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-SUBAGENT-REMOTE-TAB-PROOF',
  title: 'A CLI subagent in a remote tab gets one child tab and a terminal receipt',
  async run(ctx) {
    // Synthetic world facts; only the external host transport and virtual renderer are substituted.
    const host = { name: 'sim-worker', baseUrl: 'http://remote.invalid' };
    const ws = 'SIM-REMOTE';
    // The simulation universe can exceed the Unix socket path limit; keep the real socket short and private.
    const socketDir = mkdtempSync('/tmp/m5-tab-');
    const socketPath = join(socketDir, 'remote.sock');
    const opened: { title: string; ws: string }[] = [];
    const requests: ElsRequest[] = [];
    const receipts: string[] = [];
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const tabs = createChildTabs({
      notifyParent: (_ws, line) => receipts.push(line),
      setTimer: (fn, ms) => { const timer = setTimeout(fn, ms); timers.add(timer); return timer; },
      clearTimer: timer => { clearTimeout(timer as ReturnType<typeof setTimeout>); },
      core: {
        openVirtual: input => { opened.push({ title: input.title, ws: input.ws }); return { exitCode: 0, message: JSON.stringify({ pane: 'child-pane' }) }; },
        patchVirtual: () => ({ exitCode: 0, message: 'patched' }),
        closeVirtual: () => ({ exitCode: 0, message: 'closed' }),
      },
    });
    const server = createServer(socket => {
      let pending = '';
      socket.on('data', chunk => {
        pending += chunk.toString();
        let end: number;
        while ((end = pending.indexOf('\n')) >= 0) {
          const request = JSON.parse(pending.slice(0, end)) as ElsRequest;
          pending = pending.slice(end + 1);
          if (request.op === 'auth') { socket.write(JSON.stringify({ exitCode: 0, message: 'authenticated' }) + '\n'); continue; }
          requests.push(request);
          const result = request.op === 'child' ? dispatchChild(tabs, request) : { exitCode: 2, message: 'unexpected request' };
          socket.end(JSON.stringify(result) + '\n');
        }
      });
    });
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
    } catch (error) {
      rmSync(socketDir, { recursive: true, force: true });
      throw error;
    }
    const saved = [process.env.ELANOUS_ELS_WS, process.env.ELANOUS_ELS_SOCKET];
    try {
      const federation = createFederation({
        localHost: 'sim-parent', registry: { hosts: [host], rejected: [] },
        askLocal: async () => { throw new Error('Remote placement must not use the local owner'); },
        fetchJson: async () => { throw new Error('No discovery needed'); },
        postJson: async (target, path, payload) => {
          if (target.name !== host.name || path !== '/els/new' || (payload as { ws: string }).ws !== ws) throw new Error('Wrong remote owner');
          return { status: 200, body: { ws, tab: 't1', pane: 'p1', address: `${ws}/t1/p1` } };
        },
      });
      const placed = await federation.new({ host }, { ws, cwd: ctx.universeRoot, command: ['eln', 'agent', 'inspect'] }, 'SIM');
      if (placed.exitCode !== 0 || JSON.parse(placed.message).host !== host.name) throw new Error('Remote tab placement failed');
      // The remote owner supplies these to its CLI process. Exercise the shipped tool-catalog entry twice.
      process.env.ELANOUS_ELS_WS = ws;
      process.env.ELANOUS_ELS_SOCKET = socketPath;
      buildCliAgentTools();
      buildCliAgentTools();
      const task = globalAgentRegistry.register({ name: 'remote-probe', systemPrompt: '' }, 'Inspect remote tab');
      task.background = true;
      await globalAgentRegistry.runManaged(task.id, async () => 'remote receipt');
      const deadline = Date.now() + 2000;
      while (receipts.length === 0 && Date.now() < deadline) await Bun.sleep(10);
      const actions = requests.map(request => request.op === 'child' ? request.action : request.op);
      const rows = tabs.tree(ws);
      if (opened.length !== 1 || opened[0]?.ws !== ws || !opened[0]?.title.includes('remote-probe')
        || actions.join(',') !== 'start,end' || rows.length !== 1 || rows[0]?.state !== 'done'
        || receipts.length !== 1 || !receipts[0]?.includes('remote receipt')) {
        return { ok: false, reason: 'Remote subagent tab lifecycle missing or duplicated', diff: JSON.stringify({ opened, actions, rows, receipts }) };
      }
      ctx.recorder.event('remote-subagent-tab', { host: host.name, tabs: opened.length, actions, state: rows[0].state });
      return { ok: true };
    } finally {
      ensureCliChildProducer({});
      for (const [index, key] of ['ELANOUS_ELS_WS', 'ELANOUS_ELS_SOCKET'].entries()) {
        if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index];
      }
      for (const timer of timers) clearTimeout(timer);
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(socketDir, { recursive: true, force: true });
    }
  },
}];
