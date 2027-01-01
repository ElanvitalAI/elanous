// ACP-LLM-PR2-MCP-TOOLS — stdio MCP server the ACP agent spawns when it only
// takes stdio MCP servers (agy). It forwards each JSON-RPC line to the
// in-process loopback bridge (mcp-bridge.ts) and writes the answer back.
// Holds no tools itself; the route token comes from the env, never argv.
//
//   <bun> mcp-stdio-relay.ts <bridge url>      env ELANOUS_ACP_LLM_MCP_TOKEN=<token>
const url = process.argv[2] ?? '';
const token = process.env.ELANOUS_ACP_LLM_MCP_TOKEN ?? '';

function write(frame: unknown): void {
  try { process.stdout.write(`${JSON.stringify(frame)}\n`); } catch { process.exit(1); }
}

async function forward(line: string): Promise<void> {
  let id: unknown = null;
  try { id = (JSON.parse(line) as { id?: unknown }).id ?? null; } catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); return; }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
      body: line,
      timeout: false, // Bun drops a silent connection on its own clock; the turn's own limit or abort ends it.
    } as RequestInit);
    if (res.status === 202) return;
    const text = await res.text();
    if (!res.ok) { if (id !== null) write({ jsonrpc: '2.0', id, error: { code: -32603, message: `bridge answered ${res.status}` } }); return; }
    if (text.trim()) {
      try { process.stdout.write(`${text.trim()}\n`); } catch { process.exit(1); }
    }
  } catch (error) {
    if (id !== null) write({ jsonrpc: '2.0', id, error: { code: -32603, message: `bridge unreachable: ${(error as Error).message}` } });
  }
}

// Lines being forwarded now: the helper ends between them, never in the middle of an answer.
let forwarding = 0;
let over = false;
const endWhenIdle = (): void => { if (over && !forwarding) process.exit(0); };

/** The agent may leave this process running after the conversation is closed. The bridge says when it is over (204), or no longer knows
 *  this route (401: it closed before we asked). Any other answer says nothing about the conversation: stay, stdin's end is still the end. */
async function endWithConversation(): Promise<void> {
  try {
    const res = await fetch(`${url}/closed`, { headers: { Authorization: `Bearer ${token}` }, timeout: false } as RequestInit); // held open on purpose
    over = res.status === 204 || res.status === 401;
    endWhenIdle();
  } catch { /* the bridge is gone; the agent closes stdin */ }
}

let buffer = '';
process.stdin.on('error', () => process.exit(1));
process.stdout.on('error', () => process.exit(1));
process.stdin.on('data', (chunk: Buffer) => {
  buffer += chunk.toString('utf8');
  let index = buffer.indexOf('\n');
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\n');
    // Calls may overlap (parallel tool calls): each is forwarded on its own.
    if (line) { forwarding++; void forward(line).finally(() => { forwarding--; endWhenIdle(); }); }
  }
});
process.stdin.on('end', () => process.exit(0));
if (url) void endWithConversation();

export {};
