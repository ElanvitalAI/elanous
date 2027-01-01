// OWN-TOOL-SERVERS — the tool servers (MCP) a person adds by name and address. The list is `mcp.servers[]` of the instance's config, the same one
// the terminal and the boot read; the key goes to the secret store and the config keeps only `ref:secret:<id>`.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { debug } from '../debug/log.js';
import type { McpClientsHandle, McpServerBootResult } from '../nexus/boot/register-mcp-clients.js';
import type { McpServerAdd, McpServerChange, McpServerRefusal, McpServersAnswer, McpServerState, McpServerView } from '../nexus/api/mcp-servers-contract.js';
import { atelierServerId } from '../kit/studio-mcp/paid-policy.js';
import { deleteSecretAsync, setSecretAsync } from '../nexus/config/secrets.js';
import { patchUserConfig } from '../nexus/config/user-config.js';
import { reloadUserConfig } from '../user-config.js';
import type { McpServerSpec } from '../user-config/types.js';

export class McpServerRefusedError extends Error {
  constructor(readonly code: McpServerRefusal) { super(code); }
}
const refuse = (code: McpServerRefusal): never => { throw new McpServerRefusedError(code); };

const PRIVATE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]] as const) PRIVATE.addSubnet(net, bits, 'ipv6');

/** This computer or a private network (home, office, tailnet). An IPv4 address inside an IPv6 one counts as that IPv4 address. */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  return family !== 0 && PRIVATE.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}

export type AddressLookup = (host: string) => Promise<string[]>;
const systemLookup: AddressLookup = async (host) => (await lookup(host, { all: true })).map((entry) => entry.address);

/** Words in an address that hold a key: such an address would put the key into the config and onto the screen. */
const SECRET_PARAM = /key|token|secret|password|passwd|auth|credential|signature/iu;

export async function checkedAddress(raw: string, confirmed: boolean, find: AddressLookup = systemLookup): Promise<string> {
  const text = raw.trim();
  if (!text) refuse('address-needed');
  const url = URL.parse(text);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return refuse('address-not-web');
  if (url.username || url.password || [...url.searchParams.keys()].some((name) => SECRET_PARAM.test(name))) refuse('address-carries-secret');
  url.hash = '';
  const host = url.hostname.replace(/^\[|\]$/gu, '');
  let ips: string[];
  try { ips = isIP(host) ? [host] : await find(host); } catch { ips = []; }
  if (ips.length === 0) refuse('address-not-found');
  if (ips.some(isPrivateAddress)) {
    if (!confirmed) refuse('confirm-private');
  } else if (url.protocol === 'http:') refuse('https-needed');
  return url.toString();
}

const RESERVED = new Set(['aside', 'elanous', 'mcp', 'functions', 'codex', atelierServerId]);
/** The id is the front of every tool name a brain sees, so it is plain letters also when the name is Korean. */
export function serverIdFor(name: string, address: string, taken: ReadonlySet<string>): string {
  const slug = (text: string): string => text.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 20).replace(/-+$/u, '');
  const host = new URL(address).hostname;
  const label = isIP(host.replace(/^\[|\]$/gu, '')) ? '' : host.split('.').filter((part) => !['www', 'mcp', 'api'].includes(part))[0] ?? '';
  const base = slug(name) || slug(label) || 'tools';
  const free = (id: string): boolean => !taken.has(id) && !RESERVED.has(id) && !id.startsWith('aside-target');
  if (free(base)) return base;
  for (let n = 2; ; n += 1) if (free(`${base}-${n}`)) return `${base}-${n}`;
}

function checkedKey(raw: string | undefined): string | undefined {
  const key = raw?.trim().replace(/^bearer\s+/iu, '');
  if (!key) return undefined;
  if (key.length > 8_192 || !/^[\x21-\x7e]+$/u.test(key)) refuse('key-invalid');
  return key;
}

const keyId = (id: string): string => `mcp.${id}.key`;
const keyRef = (id: string): string => `ref:secret:${keyId(id)}`;

type Row = Record<string, unknown> & { id?: unknown };
/** The rows as they stand in the file, so that what this module does not know is kept. */
function changeRows(change: (rows: Row[]) => Row[]): void {
  patchUserConfig((cfg) => {
    const file = cfg as unknown as { mcp?: { servers?: unknown } };
    const rows = Array.isArray(file.mcp?.servers) ? file.mcp.servers as Row[] : [];
    file.mcp = { ...file.mcp, servers: change(rows) };
  });
}

export function serverState(spec: McpServerSpec, result: McpServerBootResult | undefined): McpServerState {
  if (spec.enabled === false) return 'off';
  if (!result) return 'connecting';
  if (result.status === 'ready') return 'ready';
  if (result.status === 'disabled') return 'off';
  const keyed = spec.transport === 'http' && Boolean(spec.bearerToken || spec.bearerTokenEnv);
  if (result.reasonClass === 'auth-required' || result.reasonClass === 'invalid-token' || /HTTP 403\b/u.test(result.reason ?? '')) return keyed ? 'wrong-key' : 'needs-key';
  if (result.reasonClass === 'unreachable' || result.reasonClass === 'handshake-timeout') return 'not-answering';
  return result.reasonClass === 'not-mcp' ? 'not-a-tool-server' : 'failed';
}

export interface OwnToolServersDeps {
  /** Tool servers are switched off for this start of the daemon. */
  off(): boolean;
  handle(): McpClientsHandle | undefined;
  /** Connect this server again, or put it away when there is no `spec`. */
  connect(spec: McpServerSpec | undefined, id: string): Promise<void>;
  lookup?: AddressLookup;
}

export interface OwnToolServers {
  list(id?: string): McpServersAnswer;
  /** Ask every server now, and connect again the ones that did not answer. */
  check(): Promise<McpServersAnswer>;
  add(input: McpServerAdd): Promise<McpServersAnswer>;
  change(id: string, input: McpServerChange): Promise<McpServersAnswer>;
  remove(id: string): Promise<McpServersAnswer>;
}

export function createOwnToolServers(deps: OwnToolServersDeps): OwnToolServers {
  const config = () => reloadUserConfig().mcp;
  const specs = (): McpServerSpec[] => config()?.servers ?? [];
  const list = (id?: string): McpServersAnswer => {
    const mcp = config();
    const handle = deps.handle();
    const servers = (mcp?.servers ?? []).map((spec): McpServerView => {
      const http = spec.transport === 'http' ? spec : undefined;
      const url = http ? URL.parse(http.url) : null;
      const state = serverState(spec, handle?.perServer[spec.id]);
      return {
        id: spec.id, name: http?.name ?? spec.id, ...(url ? { address: `${url.origin}${url.pathname}` } : {}),
        hasKey: Boolean(http?.bearerToken || http?.bearerTokenEnv), enabled: spec.enabled !== false, state,
        tools: state === 'ready' ? handle?.toolNames?.(spec.id) ?? [] : [], editable: Boolean(http),
      };
    });
    return { servers, available: !deps.off() && mcp?.enabled !== false, ...(id === undefined ? {} : { id }) };
  };
  const editable = (id: string): McpServerSpec & { transport: 'http' } => {
    const spec = specs().find((row) => row.id === id) ?? refuse('not-found');
    return spec.transport === 'http' ? spec : refuse('not-editable');
  };
  const connect = async (id: string): Promise<McpServersAnswer> => {
    const spec = specs().find((row) => row.id === id);
    if (list().available) await deps.connect(spec, id);
    return list(id);
  };
  return {
    list,
    async check() {
      const handle = deps.handle();
      const asked = specs().filter((spec) => spec.transport === 'http' && spec.enabled !== false);
      await Promise.all(asked.map((spec) => handle?.checkServer?.(spec.id)));
      if (list().available) for (const spec of asked) if (deps.handle()?.perServer[spec.id]?.status !== 'ready') await deps.connect(spec, spec.id);
      return list();
    },
    async add(input) {
      const name = input.name.trim().replace(/\s+/gu, ' ').slice(0, 60);
      if (!name) refuse('name-needed');
      const key = checkedKey(input.key);
      const address = await checkedAddress(input.address, input.confirmPrivate === true, deps.lookup);
      let id = '';
      changeRows((rows) => {
        const said = (row: Row): string => String(row.name ?? row.id ?? '').toLowerCase();
        if (rows.some((row) => said(row) === name.toLowerCase())) refuse('name-taken');
        id = serverIdFor(name, address, new Set(rows.map((row) => String(row.id))));
        // Switched off until the key is stored: a start of the daemon in between does not knock without it.
        return [...rows, { id, transport: 'http', name, url: address, own: true, ...(key ? { bearerToken: keyRef(id), enabled: false } : {}) }];
      });
      if (key) {
        try { await setSecretAsync(keyId(id), key); }
        catch (error) { changeRows((rows) => rows.filter((row) => row.id !== id)); throw error; }
        changeRows((rows) => rows.map((row) => row.id === id ? { ...row, enabled: true } : row));
      }
      debug.log('mcp.own-servers', 'added', { id, hasKey: Boolean(key) });
      return connect(id);
    },
    async change(id, input) {
      const spec = editable(id);
      const key = checkedKey(input.key);
      if (key) await setSecretAsync(keyId(id), key);
      changeRows((rows) => rows.map((row) => row.id !== id ? row : {
        ...row, ...(input.enabled === undefined ? {} : { enabled: input.enabled }), ...(key ? { bearerToken: keyRef(id) } : {}),
      }));
      debug.log('mcp.own-servers', 'changed', { id, enabled: input.enabled ?? spec.enabled !== false, keyChanged: Boolean(key) });
      return connect(id);
    },
    async remove(id) {
      const spec = editable(id);
      changeRows((rows) => rows.filter((row) => row.id !== id));
      if (spec.bearerToken === keyRef(id)) await deleteSecretAsync(keyId(id));
      debug.log('mcp.own-servers', 'removed', { id });
      return connect(id);
    },
  };
}
