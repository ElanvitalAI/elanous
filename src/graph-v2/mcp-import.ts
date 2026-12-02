import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

export type McpTransport = 'stdio' | 'sse' | 'streamable-http';
export type McpToolMode = 'read-only' | 'workspace-write';

export interface McpImportPolicy {
  readonly version: number;
  readonly apiVersion: string;
  readonly graphVersion: string;
  readonly layer: string;
  readonly maxServersPerGraph: number;
  readonly allowedTransports: readonly McpTransport[];
  readonly defaultTransport: McpTransport;
  readonly allowedToolModes: readonly McpToolMode[];
  readonly defaultToolMode: McpToolMode;
  readonly defaultInputs: readonly string[];
  readonly defaultOutputs: readonly string[];
  readonly reservedTerminals: readonly string[];
}

export interface McpUnitTarget {
  readonly call: string;
  readonly budget: number;
  readonly exits: readonly string[];
  readonly tools?: McpToolMode;
}

export interface McpImportOptions {
  /** Override graph id when importing standalone .mcp.json without a plugin name. */
  readonly graphId?: string;
  /** Override graph purpose description. */
  readonly purpose?: string;
  /** Maps each MCP server name to an installed graph unit declaration. */
  readonly units: Readonly<Record<string, McpUnitTarget>>;
  readonly policy?: McpImportPolicy;
  readonly policyPath?: string;
}

export class McpImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpImportError';
  }
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/graph-import-mcp-cc.yaml',
);

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CONTRACT_FIELD_RE = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const ENV_PLACEHOLDER_RE = /^\$\{[A-Z][A-Z0-9_]*\}$/;
const SHELL_META_RE = /[;&|`$<>()\n\r]/;
const ALLOWED_MCP_SERVER_KEYS = new Set([
  'type',
  'transport',
  'command',
  'args',
  'url',
  'env',
  'headers',
  'contract',
  'disabled',
]);
const ALLOWED_PLUGIN_KEYS = new Set([
  'name',
  'version',
  'description',
  'author',
  'mcpServers',
  'commands',
  'skills',
  'agents',
]);

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new McpImportError(`graph-import-mcp-cc policy invalid ${field}`);
  }
  return value.trim();
}

function asPositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new McpImportError(`graph-import-mcp-cc policy invalid ${field}`);
  }
  return value;
}

function asStringList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new McpImportError(`graph-import-mcp-cc policy invalid ${field}`);
  }
  return Object.freeze(
    value.map((entry) => {
      if (typeof entry !== 'string' || !entry.trim()) {
        throw new McpImportError(`graph-import-mcp-cc policy invalid ${field} entry`);
      }
      return entry.trim();
    }),
  );
}

export function parseMcpImportPolicy(raw: unknown): McpImportPolicy {
  const obj = asObject(raw);
  if (!obj) throw new McpImportError('graph-import-mcp-cc policy must be an object');
  const version = asPositiveInt(obj.version, 'version');
  const apiVersion = asNonEmptyString(obj.api_version, 'api_version');
  const graphVersion = asNonEmptyString(obj.graph_version, 'graph_version');
  const layer = asNonEmptyString(obj.layer, 'layer');
  const maxServersPerGraph = asPositiveInt(obj.max_servers_per_graph, 'max_servers_per_graph');
  const allowedTransports = asStringList(obj.allowed_transports, 'allowed_transports') as readonly McpTransport[];
  const defaultTransport = asNonEmptyString(obj.default_transport, 'default_transport') as McpTransport;
  if (!allowedTransports.includes(defaultTransport)) {
    throw new McpImportError('graph-import-mcp-cc policy default_transport not in allowed_transports');
  }
  const allowedToolModes = asStringList(obj.allowed_tool_modes, 'allowed_tool_modes') as readonly McpToolMode[];
  const defaultToolMode = asNonEmptyString(obj.default_tool_mode, 'default_tool_mode') as McpToolMode;
  if (!allowedToolModes.includes(defaultToolMode)) {
    throw new McpImportError('graph-import-mcp-cc policy default_tool_mode not in allowed_tool_modes');
  }
  const defaultInputs = asStringList(obj.default_inputs, 'default_inputs');
  const defaultOutputs = asStringList(obj.default_outputs, 'default_outputs');
  const reservedTerminals = asStringList(obj.reserved_terminals, 'reserved_terminals');
  if (!reservedTerminals.includes('done') || !reservedTerminals.includes('failed')) {
    throw new McpImportError('graph-import-mcp-cc policy reserved_terminals must include done and failed');
  }

  return Object.freeze({
    version,
    apiVersion,
    graphVersion,
    layer,
    maxServersPerGraph,
    allowedTransports,
    defaultTransport,
    allowedToolModes,
    defaultToolMode,
    defaultInputs,
    defaultOutputs,
    reservedTerminals,
  });
}

let cachedPolicy: McpImportPolicy | undefined;

export function loadMcpImportPolicy(policyPath: string = DEFAULT_POLICY_PATH): McpImportPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseMcpImportPolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

export function resolveMcpImportPolicyPath(repoRoot: string): string {
  return join(repoRoot, 'graphs/policies/graph-import-mcp-cc.yaml');
}

function validateEnvPlaceholdersOnly(value: unknown, label: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  const record = asObject(value);
  if (!record) throw new McpImportError(`${label} must be an object`);
  const refs: Record<string, string> = {};
  for (const [key, val] of Object.entries(record)) {
    if (typeof val !== 'string' || !ENV_PLACEHOLDER_RE.test(val)) {
      throw new McpImportError(
        `${label}.${key} must use an environment reference placeholder (inline credential literals are forbidden)`,
      );
    }
    refs[key] = val;
  }
  return refs;
}

function validContractFields(value: unknown): value is string[] {
  return (
    Array.isArray(value)
    && value.length > 0
    && value.every((item) => typeof item === 'string' && CONTRACT_FIELD_RE.test(item))
  );
}

interface NormalizedServerNode {
  readonly id: string;
  readonly call: string;
  readonly budget: number;
  readonly exits: readonly string[];
  readonly tools: McpToolMode;
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly metadata: Record<string, unknown>;
}

function normalizeServerEntry(
  serverName: string,
  rawServer: unknown,
  options: McpImportOptions,
  policy: McpImportPolicy,
): NormalizedServerNode {
  if (!SAFE_ID_RE.test(serverName)) {
    throw new McpImportError(`MCP server id must be a safe graph node id: ${serverName}`);
  }
  if (policy.reservedTerminals.includes(serverName)) {
    throw new McpImportError(`MCP server id is reserved by graph terminals: ${serverName}`);
  }
  const server = asObject(rawServer);
  if (!server) {
    throw new McpImportError(`MCP server "${serverName}" declaration must be an object`);
  }
  const unknownKeys = Object.keys(server).filter((key) => !ALLOWED_MCP_SERVER_KEYS.has(key));
  if (unknownKeys.length > 0) {
    throw new McpImportError(`unsupported MCP server fields on "${serverName}": ${unknownKeys.join(', ')}`);
  }
  if (server.disabled === true) {
    throw new McpImportError(`MCP server "${serverName}" is disabled and must be excluded before import`);
  }

  const rawTransport = server.type ?? server.transport ?? policy.defaultTransport;
  if (typeof rawTransport !== 'string' || !policy.allowedTransports.includes(rawTransport as McpTransport)) {
    throw new McpImportError(`unsupported MCP transport on "${serverName}": ${String(rawTransport)}`);
  }
  const transport = rawTransport as McpTransport;

  if (transport === 'stdio') {
    if (typeof server.command !== 'string' || !server.command.trim() || SHELL_META_RE.test(server.command)) {
      throw new McpImportError(`MCP stdio server "${serverName}" requires a safe literal command without shell metacharacters`);
    }
    if (server.args !== undefined) {
      if (
        !Array.isArray(server.args)
        || server.args.some((arg) => typeof arg !== 'string' || SHELL_META_RE.test(arg))
      ) {
        throw new McpImportError(`MCP stdio server "${serverName}" args must be safe literal strings`);
      }
    }
  } else {
    if (typeof server.url !== 'string' || !/^https?:\/\/[^\s]+$/.test(server.url)) {
      throw new McpImportError(`MCP ${transport} server "${serverName}" requires a valid http(s) url`);
    }
  }

  const envRefs = validateEnvPlaceholdersOnly(server.env, `mcpServers.${serverName}.env`);
  const headerRefs = validateEnvPlaceholdersOnly(server.headers, `mcpServers.${serverName}.headers`);

  const target = options.units[serverName];
  if (!target) {
    throw new McpImportError(`MCP server "${serverName}" is not mapped to an installed unit`);
  }
  if (!Number.isSafeInteger(target.budget) || target.budget < 1 || target.exits.length === 0) {
    throw new McpImportError(`MCP server "${serverName}" has an invalid installed unit declaration`);
  }
  const tools = target.tools ?? policy.defaultToolMode;
  if (!policy.allowedToolModes.includes(tools)) {
    throw new McpImportError(`MCP server "${serverName}" tool mode is not allowed: ${tools}`);
  }

  const declaredContract = asObject(server.contract);
  if (
    server.contract !== undefined
    && (!declaredContract || Object.keys(declaredContract).some((k) => k !== 'inputs' && k !== 'outputs'))
  ) {
    throw new McpImportError(`MCP server "${serverName}" contract may contain only inputs and outputs`);
  }
  if (declaredContract && (!validContractFields(declaredContract.inputs) || !validContractFields(declaredContract.outputs))) {
    throw new McpImportError(`MCP server "${serverName}" contract inputs/outputs must be non-empty lists of safe field names`);
  }

  const inputs = declaredContract ? (declaredContract.inputs as string[]) : [...policy.defaultInputs];
  const outputs = declaredContract ? (declaredContract.outputs as string[]) : [...policy.defaultOutputs];

  // Keep ext strictly declarative (no executable command/args payloads in graph-v2 ext).
  const metadata: Record<string, unknown> = {
    server: serverName,
    transport,
    ...(typeof server.url === 'string' ? { url: server.url } : {}),
    ...(envRefs ? { envRefKeys: Object.keys(envRefs) } : {}),
    ...(headerRefs ? { headerRefKeys: Object.keys(headerRefs) } : {}),
  };

  return {
    id: serverName,
    call: target.call,
    budget: target.budget,
    exits: target.exits,
    tools,
    inputs,
    outputs,
    metadata,
  };
}

function buildGraphYaml(
  id: string,
  purpose: string,
  servers: readonly NormalizedServerNode[],
  graphExt: Record<string, unknown>,
  policy: McpImportPolicy,
): string {
  if (!SAFE_ID_RE.test(id)) {
    throw new McpImportError(`graph id must be safe: ${id}`);
  }
  if (servers.length === 0) {
    throw new McpImportError('MCP import requires at least one server declaration');
  }
  if (servers.length > policy.maxServersPerGraph) {
    throw new McpImportError(
      `MCP import exceeds max_servers_per_graph (${servers.length} > ${policy.maxServersPerGraph})`,
    );
  }

  const nodes = servers.map((server) => ({
    id: server.id,
    type: 'execute',
    call: server.call,
    budget: { inner_steps: server.budget },
    contract: {
      inputs: [...server.inputs],
      tools: server.tools,
      outputs: [...server.outputs],
    },
    ext: {
      'mcp.server': server.metadata,
    },
  }));

  const edges = servers.map((server, idx) => {
    const nextTarget = idx + 1 < servers.length ? servers[idx + 1]!.id : 'done';
    const edgeMap = Object.fromEntries(
      server.exits.map((exit) => [exit, exit === 'done' ? nextTarget : 'failed']),
    );
    return {
      from: server.id,
      on: 'outcome',
      map: edgeMap,
    };
  });

  return stringifyYaml({
    apiVersion: policy.apiVersion,
    graph: {
      id,
      version: policy.graphVersion,
      layer: policy.layer,
      purpose,
      ext: graphExt,
    },
    entry: servers[0]!.id,
    nodes,
    edges,
    terminal: [...policy.reservedTerminals],
  });
}

function parseJsonObject(source: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (err) {
    throw new McpImportError(`invalid ${label} JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const obj = asObject(parsed);
  if (!obj) throw new McpImportError(`${label} root must be a JSON object`);
  return obj;
}

/** Import a `.mcp.json` server config into graph-v2 authoring YAML. Fails closed on inline secrets, unsafe commands, or unmapped servers. */
export function importMcpServerConfig(source: string, options: McpImportOptions): string {
  const policy = options.policy ?? loadMcpImportPolicy(options.policyPath);
  const doc = parseJsonObject(source, 'MCP config');
  const unknownTop = Object.keys(doc).filter((key) => key !== 'mcpServers');
  if (unknownTop.length > 0) {
    throw new McpImportError(`unsupported .mcp.json top-level fields: ${unknownTop.join(', ')}`);
  }
  const serversMap = asObject(doc.mcpServers);
  if (!serversMap || Object.keys(serversMap).length === 0) {
    throw new McpImportError('.mcp.json requires a non-empty mcpServers object');
  }

  const normalized = Object.entries(serversMap).map(([name, spec]) =>
    normalizeServerEntry(name, spec, options, policy),
  );
  const id = options.graphId ?? `mcp-${normalized[0]!.id}`;
  const purpose = options.purpose ?? `Imported MCP servers (${normalized.map((s) => s.id).join(', ')})`;

  return buildGraphYaml(
    id,
    purpose,
    normalized,
    { 'mcp.manifest': { source: 'mcp-json', servers: normalized.map((s) => s.id) } },
    policy,
  );
}

/** Import a Claude Code plugin manifest (`plugin.json` with `mcpServers`) into graph-v2 authoring YAML. */
export function importClaudeCodePlugin(source: string, options: McpImportOptions): string {
  const policy = options.policy ?? loadMcpImportPolicy(options.policyPath);
  const manifest = parseJsonObject(source, 'Claude Code plugin manifest');
  const unknownTop = Object.keys(manifest).filter((key) => !ALLOWED_PLUGIN_KEYS.has(key));
  if (unknownTop.length > 0) {
    throw new McpImportError(`unsupported Claude Code plugin fields: ${unknownTop.join(', ')}`);
  }
  if (typeof manifest.name !== 'string' || !SAFE_ID_RE.test(manifest.name)) {
    throw new McpImportError('Claude Code plugin manifest requires a safe name');
  }
  const serversMap = asObject(manifest.mcpServers);
  if (!serversMap || Object.keys(serversMap).length === 0) {
    throw new McpImportError('Claude Code plugin manifest requires a non-empty mcpServers object');
  }
  for (const listField of ['commands', 'skills', 'agents'] as const) {
    const val = manifest[listField];
    if (val !== undefined && (!Array.isArray(val) || val.some((entry) => typeof entry !== 'string' || !entry.trim()))) {
      throw new McpImportError(`Claude Code plugin ${listField} must be an array of non-empty strings`);
    }
  }

  const normalized = Object.entries(serversMap).map(([name, spec]) =>
    normalizeServerEntry(name, spec, options, policy),
  );
  const id = options.graphId ?? manifest.name;
  const purpose =
    options.purpose
    ?? (typeof manifest.description === 'string' && manifest.description.trim()
      ? manifest.description.trim()
      : `Imported Claude Code plugin ${manifest.name}`);

  const pluginMeta: Record<string, unknown> = {
    name: manifest.name,
    ...(typeof manifest.version === 'string' ? { version: manifest.version } : {}),
    ...(Array.isArray(manifest.commands) ? { slashActions: manifest.commands } : {}),
    ...(Array.isArray(manifest.skills) ? { skills: manifest.skills } : {}),
    ...(Array.isArray(manifest.agents) ? { agents: manifest.agents } : {}),
  };

  return buildGraphYaml(id, purpose, normalized, { 'claude-code.plugin': pluginMeta }, policy);
}
