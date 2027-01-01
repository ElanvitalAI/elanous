import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createControlledBackend, createElsMcpSession, type ElsMcpBackend } from '../../../els/mcp-serve.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62599-PROOF',
  title: 'MCP requests respect explicit grants even without a local seat',
  async run(ctx) {
    const stateDir = join(ctx.universeRoot, 'els');
    mkdirSync(stateDir, { recursive: true });
    const allowFile = join(stateDir, 'control-allow.json');
    writeFileSync(allowFile, JSON.stringify({ rules: [
      { principal: 'mcp-stdio:allowed', workspace: 'project', pane: '*', actions: ['read'] },
    ] }));
    const calls: string[] = [];
    const inner: ElsMcpBackend = {
      ls: async () => ({ exitCode: 0, message: '{"panes":[]}' }),
      read: async (_principal, address) => { calls.push(address); return { exitCode: 0, message: 'visible screen' }; },
      do: async () => ({ exitCode: 0, message: 'unexpected' }),
      input: async () => ({ exitCode: 0, message: 'unexpected' }),
      newPane: async () => ({ exitCode: 0, message: 'unexpected' }),
      status: async () => ({ exitCode: 0, message: 'unexpected' }),
    };
    const backend = createControlledBackend({ stateDir, inner, lookup: async pane => ({ workspace: pane === 'p1' ? 'project' : 'private', pane, shell: false }) });
    const session = createElsMcpSession(backend);
    const request = async (id: number, method: string, params: object) => JSON.parse((await session.handleLine(JSON.stringify({ jsonrpc: '2.0', id, method, params })))!);
    await request(1, 'initialize', { clientInfo: { name: 'allowed' } });
    const read = (id: number, address: string) => request(id, 'tools/call', { name: 'els_read', arguments: { address } });
    const allowed = await read(2, 'p1');
    const refusedWorkspace = await read(3, 'p2');
    await request(4, 'initialize', { clientInfo: { name: 'stranger' } });
    const refusedPrincipal = await read(5, 'p1');
    await request(6, 'initialize', { clientInfo: { name: 'allowed' } });
    writeFileSync(allowFile, '{broken');
    const refusedBroken = await read(7, 'p1');
    const audit = readFileSync(join(stateDir, 'control-audit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const observation = {
      allowed: allowed.result?.content?.[0]?.text,
      refusedWorkspace: refusedWorkspace.error?.code,
      refusedPrincipal: refusedPrincipal.error?.code,
      refusedBroken: refusedBroken.error?.code,
      calls,
      results: audit.map(row => row.result),
    };
    ctx.recorder.event('mcp-explicit-grants', observation);
    const ok = observation.allowed === 'visible screen' && observation.refusedWorkspace === -32001
      && observation.refusedPrincipal === -32001 && observation.refusedBroken === -32001
      && JSON.stringify(calls) === '["p1"]'
      && JSON.stringify(observation.results) === '["executing","executed","denied","denied","denied"]';
    return ok ? { ok: true } : { ok: false, reason: 'MCP explicit grants not enforced', diff: JSON.stringify(observation) };
  },
}];
