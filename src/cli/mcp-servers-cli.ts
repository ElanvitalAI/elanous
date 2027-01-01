// `elanous mcp servers` — the person's tool servers, through the same door of the daemon as the settings page: one list, one set of rules.
import type { Command } from 'commander';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { MCP_SERVERS_PATH, type McpServerAdd, type McpServerRefusal, type McpServerRefused, type McpServersAnswer } from '../nexus/api/mcp-servers-contract.js';
import { resolveDaemonEndpoint } from '../nexus/daemon-endpoint.js';
import { readPipedStdin } from './piped-stdin.js';

export interface McpServersCliDeps {
  baseUrl?: string;
  token?: string;
  out?: (line: string) => void;
  readKey?: () => Promise<string>;
}

const HINT: Partial<Record<McpServerRefusal, string>> = {
  'confirm-private': 'this address is on this computer or a private network; add --private if you know this server',
  'https-needed': 'http works only on a private network; use https',
  'address-carries-secret': 'take the key out of the address and give it with --key-stdin',
};

async function ask(deps: McpServersCliDeps, method: string, suffix = '', body?: McpServerAdd): Promise<McpServersAnswer> {
  const base = deps.baseUrl ?? resolveDaemonEndpoint()?.baseUrl;
  if (!base) throw new Error('the daemon is not running — start it with `elanous nexus run`');
  const file = join(getElanousConfigDir(), 'acp-token');
  const token = deps.token ?? (existsSync(file) ? readFileSync(file, 'utf8').trim() : '');
  const response = await fetch(`${base}${MCP_SERVERS_PATH}${suffix}`, {
    method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const said = await response.json() as McpServersAnswer | McpServerRefused;
  if ('servers' in said) return said;
  throw new Error(HINT[said.error] ?? said.error);
}

export function registerMcpServersCommands(mcp: Command, deps: McpServersCliDeps = {}): void {
  const out = deps.out ?? ((line: string) => { console.log(line); });
  const show = (answer: McpServersAnswer): void => {
    if (!answer.available) out('Tool servers are switched off on this computer (mcp.enabled or --no-mcp).');
    if (answer.servers.length === 0) out('No tool server yet.');
    for (const server of answer.servers) out(`${server.id}\t${server.name}\t${server.state}\t${server.tools.length} tools\t${server.hasKey ? 'key stored' : 'no key'}\t${server.address ?? 'program of this computer'}`);
  };
  const safely = async (work: () => Promise<void>): Promise<void> => {
    try { await work(); } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
  };
  const servers = mcp.command('servers').description('Your tool servers — the same list as «My tools» in the app')
    .option('--json', 'Emit JSON')
    .action((options: { json?: boolean }) => safely(async () => {
      const answer = await ask(deps, 'POST', '/check');
      if (options.json) out(JSON.stringify(answer)); else show(answer);
    }));
  servers.command('add <name> <address>').description('Connect a tool server by its web address')
    .option('--key-stdin', 'Read its key from stdin; it goes to the secret store only')
    .option('--private', 'Yes, this address is on my computer or my own network')
    .action((name: string, address: string, options: { keyStdin?: boolean; private?: boolean }) => safely(async () => {
      const key = options.keyStdin ? await (deps.readKey ?? (() => readPipedStdin()))() : '';
      if (options.keyStdin && !key) throw new Error('no key came in on stdin');
      show(await ask(deps, 'POST', '', { name, address, ...(key ? { key } : {}), ...(options.private ? { confirmPrivate: true } : {}) }));
    }));
  servers.command('remove <id>').description('Remove a tool server and its stored key')
    .action((id: string) => safely(async () => { show(await ask(deps, 'DELETE', `/${encodeURIComponent(id)}`)); }));
}
