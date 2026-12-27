// Isolated process: fake only the authority file and external processes, then walk the shipped TC body.
import { mock } from 'bun:test';
import * as fs from 'node:fs';
import * as childProcess from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';

const [root, authority, repository] = process.argv.slice(2);
if (!root || !authority || !repository) throw new Error('expected state root, fixture authority and repository');
process.env.ELANOUS_STATE_DIR = root;
process.env.ELANOUS_CONFIG_DIR = root;
const shippedAuthority = join(repository, 'graphs/policies/coordinator-authority.yaml');
const realRead = fs.readFileSync;
const installInfo = join(homedir(), '.local/share/elanous/current/install.json');
mock.module('node:fs', () => ({ ...fs, readFileSync: ((path: fs.PathOrFileDescriptor, options?: any) => {
  if (typeof path === 'string' && path === installInfo) return '{"commit":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","installedAt":"2026-12-24T00:00:00Z"}';
  return realRead(typeof path === 'string' && path === shippedAuthority ? authority : path, options);
}) as typeof fs.readFileSync }));
const calls: string[][] = [];
const realSpawnSync = childProcess.spawnSync;
mock.module('node:child_process', () => ({ ...childProcess, spawnSync: ((command: string, args: readonly string[], options: unknown) => {
  if (command.endsWith('git') && args.includes('--first-parent') && args.includes('--format=%ct')) {
    return { pid: 0, status: 0, signal: null, stdout: '1798070400\n', stderr: '', output: [null, '1798070400\n', ''] };
  }
  if (args.some(arg => arg.includes('elanous.mjs')) && ((args.includes('release') && args.includes('checklist')) || (args.includes('trigger') && args.includes('rail.now')))) {
    calls.push([...args]);
    return { pid: 0, status: 0, signal: null, stdout: '', stderr: '', output: [null, '', ''] };
  }
  return realSpawnSync(command, args, options as never);
}) as typeof childProcess.spawnSync }));
const spawn = Bun.spawn;
Bun.spawn = ((options: { cmd: string[] }) => {
  if (options.cmd.includes('board') && options.cmd.includes('--write')) return { unref() {}, exited: Promise.resolve(0) };
  throw new Error(`unexpected external process: ${JSON.stringify(options.cmd)}`);
}) as typeof Bun.spawn;
try {
  const { MsgStore } = await import('../../../msg/msg-store.js');
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  store.post({ from: 'LAND-GRAPH', to: 'OTHER', body: 'incident' });
  store.close();
  const { parse } = await import('yaml');
  await import('../../../kit/resource-facts/get.js');
  const { runAgentBody } = await import('../../../loop-agent/v3/kind-runners.js');
  const { observationPath } = await import('../../../kit/elan-organ/coordinator-observe.js');
  const y = parse(realRead(join(repository, 'graphs/loop-agents/tc-super-agent/agent.yaml'), 'utf8')) as { body: {
    entry_node: string; terminal_nodes: string[]; nodes: { node_id: string; kind: string }[]; edges: { from: string; map: Record<string, string> }[] } };
  // Stop after the shipped organ node: later nodes are outside this observation event.
  const body = { entry: y.body.entry_node, terminal: [...y.body.terminal_nodes, 'dispatch'], nodes: y.body.nodes, edges: y.body.edges };
  const observations: unknown[] = [], runs: unknown[] = [];
  for (let look = 0; look < 2; look++) {
    const result = await runAgentBody({ agentId: 'tc-super-agent', stateRoot: root, nowMs: Date.parse('2026-12-25T00:00:00Z'), body });
    runs.push({ failed: result.failed?.message ?? null, nodes: result.runs.map(r => ({ kind: r.kind, error: r.error })) });
    observations.push(JSON.parse(realRead(observationPath(root, 'tc-super-agent'), 'utf8')));
  }
  console.log('ENTRY_RESULT ' + JSON.stringify({ observations, runs, calls }));
} finally { Bun.spawn = spawn; mock.restore(); }
