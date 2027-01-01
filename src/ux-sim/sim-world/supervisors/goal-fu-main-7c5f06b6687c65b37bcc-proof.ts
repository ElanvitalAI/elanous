// GOAL-FU-MAIN-7C5F06B6687C65B37BCC-PROOF — MCP inbox and ack stay bound to the authenticated seat
// 칸: FU-MAIN-7C5F06B6687C65B37BCC · SCENE-AUTHOR-FDEA09693B377FBD054A17B8
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleMcpRequest } from '../../../mcp/server.js';
import { MsgStore, openMsgStoreReadOnly } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const focusedTest = 'src/mcp/server.test.ts';
const focusedName = 'MsgInbox and MsgAck are seat-bound on MCP and ack advances only that seat unread cursor';
const repair = "new MsgStore(join(stateDir, 'msg', 'messages.db'), { readers: null, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null })";

type Tool = { name: string; inputSchema?: { properties?: Record<string, unknown> } };
type Rpc = { error?: { code?: number }; result?: { tools?: Tool[]; structuredContent?: { count?: number; messages?: Array<{ body?: string }> } } };

const fail = (message: string) => simWorldFailure(message, message);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-7C5F06B6687C65B37BCC-PROOF',
  title: 'MCP inbox and ack stay bound to the authenticated seat',
  async run(ctx) {
    const stateDir = ctx.universeRoot;
    const previousStateDir = process.env.ELANOUS_STATE_DIR;
    const previousConfig = getElanousConfigDirOverride();
    const previousConfigSource = getElanousConfigDirOverrideSource();
    const mutationCopy = join(root, 'src/mcp', `.sim-mcp-seat-binding-${crypto.randomUUID()}.test.ts`);
    try {
      process.env.ELANOUS_STATE_DIR = stateDir;
      setElanousConfigDir(stateDir, 'flag');
      const store = new MsgStore(join(stateDir, 'msg', 'messages.db'), {
        readers: null, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null,
      });
      const tcMessage = store.post({ from: 'OP', to: 'TC', body: 'for TC' });
      store.post({ from: 'OP', to: 'MK', body: 'private for MK' });
      store.close();

      const anonymous = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) as Rpc;
      const anonymousNames = (anonymous.result?.tools ?? []).map(tool => tool.name);
      if (anonymousNames.includes('MsgInbox') || anonymousNames.includes('MsgAck')) return fail('anonymous MCP exposed seat-bound MsgInbox or MsgAck');
      const denied = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'MsgInbox', arguments: { to: 'MK' } } }) as Rpc;
      if (denied.error?.code !== -32601) return fail(`anonymous MsgInbox was not denied with -32601: ${JSON.stringify(denied)}`);

      const ctxSeat = { authenticatedSeat: 'TC' };
      const listed = await handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, ctxSeat) as Rpc;
      const tools = listed.result?.tools ?? [];
      const inbox = tools.find(tool => tool.name === 'MsgInbox');
      const ack = tools.find(tool => tool.name === 'MsgAck');
      const ackProperties = Object.keys(ack?.inputSchema?.properties ?? {}).sort();
      if (!inbox || !ack || ackProperties.join(',') !== 'id,ids,receipted') return fail(`authenticated MCP tools/schema mismatch: ${JSON.stringify({ inbox: Boolean(inbox), ack: Boolean(ack), ackProperties })}`);

      const listedInbox = await handleMcpRequest({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'MsgInbox', arguments: {} } }, ctxSeat) as Rpc;
      const initialMessages = listedInbox.result?.structuredContent?.messages ?? [];
      if (initialMessages.map(message => message.body).join('|') !== 'for TC') return fail(`TC inbox literal mismatch: ${JSON.stringify(initialMessages)}`);
      const wrongSeatAck = await handleMcpRequest({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'MsgAck', arguments: { id: tcMessage.id, to: 'MK' } } }, ctxSeat) as Rpc;
      if (wrongSeatAck.error?.code !== -32000) return fail(`wrong-seat ack was not refused with -32000: ${JSON.stringify(wrongSeatAck)}`);
      const acknowledged = await handleMcpRequest({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'MsgAck', arguments: { id: tcMessage.id } } }, ctxSeat) as Rpc;
      if (acknowledged.error) return fail(`TC ack failed: ${JSON.stringify(acknowledged)}`);
      const afterAck = await handleMcpRequest({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'MsgInbox', arguments: {} } }, ctxSeat) as Rpc;
      if (afterAck.result?.structuredContent?.count !== 0) return fail(`TC unread cursor did not advance to literal 0: ${JSON.stringify(afterAck)}`);
      const untouched = openMsgStoreReadOnly(join(stateDir, 'msg', 'messages.db'));
      const mkBodies = untouched.list('MK').map(message => message.body);
      untouched.close();
      if (mkBodies.join('|') !== 'private for MK') return fail(`MK ledger changed while TC acknowledged: ${JSON.stringify(mkBodies)}`);
      ctx.recorder.event('mcp.seat-binding', {
        anonymousDenied: true, authenticatedSeat: 'TC', tcInbox: 'for TC', wrongSeatAck: -32000, tcUnreadAfterAck: 0, mkInbox: 'private for MK',
      });

      const source = readFileSync(join(root, focusedTest), 'utf8');
      if (source.split(repair).length !== 2) return fail('mutation fixture could not find the isolated MsgStore repair');
      writeFileSync(mutationCopy, source.replace(repair, 'new MsgStore(join(stateDir, \'msg\', \'messages.db\'))'));
      const mutated = spawnSync(process.execPath, ['test', mutationCopy, '-t', focusedName], { cwd: root, encoding: 'utf8', timeout: 120000 });
      const mutationOutput = `${mutated.stdout ?? ''}${mutated.stderr ?? ''}`;
      if (mutated.error || mutated.signal || mutated.status === 0 || !/\b1 fail\b/.test(mutationOutput) || !/\+\s+\[\]/.test(mutationOutput))
        return fail(`disabling the repair did not fail the pinned test: ${mutated.error?.message ?? mutated.signal ?? mutationOutput.slice(-2000)}`);
      ctx.recorder.event('mcp.seat-binding.mutation', { repairDisabled: true, result: '1 fail', observed: 'MsgInbox returned [] instead of for TC' });
      return { ok: true };
    } finally {
      if (previousStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousStateDir;
      if (previousConfig === undefined) resetElanousConfigDir();
      else setElanousConfigDir(previousConfig, previousConfigSource);
      rmSync(mutationCopy, { force: true });
    }
  },
}];
