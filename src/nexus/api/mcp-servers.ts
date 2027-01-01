import { debug } from '../../debug/log.js';
import { McpServerRefusedError, type OwnToolServers } from '../../mcp/own-tool-servers.js';
import { MCP_SERVERS_PATH, type McpServerAdd, type McpServerChange, type McpServerRefusal, type McpServerRefused } from './mcp-servers-contract.js';
import { checkAuth, ownerCredentialAuth, type MetaAuthOpts } from './meta-auth.js';
import { corsPreflight, jsonResponse } from './json-response.js';

const STATUS: Partial<Record<McpServerRefusal, number>> = { unauthorized: 401, 'not-found': 404, 'not-editable': 409, 'name-taken': 409, 'confirm-private': 409, failed: 500 };
const refused = (error: McpServerRefusal): Response => jsonResponse({ error } satisfies McpServerRefused, STATUS[error] ?? 400);

const BODY_LIMIT = 16_384; // not-policy: a name, an address and a key; longer is no such request
async function bodyOf(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  let value: unknown;
  try { value = text.length > BODY_LIMIT ? undefined : JSON.parse(text); } catch { value = undefined; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new McpServerRefusedError('bad-request');
  return value as Record<string, unknown>;
}
/** A field the contract does not know is refused: a page that speaks another dialect must not believe it was heard. */
function onlyThese(body: Record<string, unknown>, types: Record<string, 'string' | 'boolean'>, needed: readonly string[]): void {
  if (Object.entries(body).some(([key, value]) => !Object.hasOwn(types, key) || typeof value !== types[key]) || needed.some((key) => !Object.hasOwn(body, key))) {
    throw new McpServerRefusedError('bad-request');
  }
}

/** `undefined`: not this door. Only the owner's own credential opens it — a member's, a visitor's or a set-up pass does not. */
export async function tryHandleMcpServers(req: Request, pathname: string, auth: MetaAuthOpts | undefined, servers: OwnToolServers | undefined): Promise<Response | undefined> {
  if (pathname !== MCP_SERVERS_PATH && !pathname.startsWith(`${MCP_SERVERS_PATH}/`)) return undefined;
  if (req.method === 'OPTIONS') return corsPreflight('GET, POST, PATCH, DELETE, OPTIONS');
  if (!auth || !checkAuth(req, auth) || !ownerCredentialAuth(req)) return refused('unauthorized');
  if (!servers) return refused('failed');
  try {
    const id = decodeURIComponent(pathname.slice(MCP_SERVERS_PATH.length + 1));
    if (!id && req.method === 'GET') return jsonResponse(servers.list());
    if (id === 'check' && req.method === 'POST') return jsonResponse(await servers.check());
    if (!id && req.method === 'POST') {
      const body = await bodyOf(req);
      onlyThese(body, { name: 'string', address: 'string', key: 'string', confirmPrivate: 'boolean' }, ['name', 'address']);
      return jsonResponse(await servers.add(body as unknown as McpServerAdd), 201);
    }
    if (id && req.method === 'PATCH') {
      const body = await bodyOf(req);
      onlyThese(body, { enabled: 'boolean', key: 'string' }, []);
      return jsonResponse(await servers.change(id, body as McpServerChange));
    }
    if (id && req.method === 'DELETE') return jsonResponse(await servers.remove(id));
    return jsonResponse({ error: 'method-not-allowed' }, 405);
  } catch (error) {
    if (error instanceof URIError) return refused('not-found');
    if (error instanceof McpServerRefusedError) return refused(error.code);
    debug.log('mcp.own-servers', 'failed', { reason: error instanceof Error ? error.name : 'unknown' }, { level: 'error' });
    return refused('failed');
  }
}
