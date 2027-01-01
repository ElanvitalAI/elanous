import { join } from 'node:path';
import { callDaemonMcpTool } from '../cli/mcp-call.js';
import { debug } from '../debug/log.js';
import type { NodeKindEntry, NodeKindRun } from '../graph-kinds/registry.js';
import { pluginEnv } from '../plugins/install/plugin-credentials.js';
import { listInstalledPlugins } from '../plugins/install/plugin-install.js';
import { executeBashNode } from '../workflow-runtime/nodes/bash.js';
import { executeCftNode } from '../workflow-runtime/nodes/cft.js';
import { executeSkillNodeEnvelope, type GraphSkillRunner } from '../workflow-runtime/nodes/skill.js';
import { pluginKindRunName, shellSingleQuote } from '../workflow-runtime/plugin-kind-node.js';
import type { BashNode, NodeExecContext, WorkflowDeps } from '../workflow-runtime/types.js';
import type { InProcessHandlerResult } from './in-process-registry.js';
import { executeKitNode } from './kit-node-kinds.js';

const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
const INPUT_REF = /^inputs\.([A-Za-z_][A-Za-z0-9_]*)$/;
const SECRET_REF = /^secrets\.([A-Za-z_][A-Za-z0-9_]*)$/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_REDIRECT_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'x-api-key']);

export type ToolEgressErrorCode =
  | 'EGRESS_ALLOWLIST_REQUIRED'
  | 'EGRESS_INVALID_URL'
  | 'EGRESS_PROTOCOL_DENIED'
  | 'EGRESS_HOST_DENIED'
  | 'EGRESS_REDIRECT_DENIED'
  | 'EGRESS_REDIRECT_LOOP'
  | 'EGRESS_REDIRECT_LIMIT';

export type ToolEgressCheckResult =
  | { readonly ok: true; readonly url: URL; readonly host: string }
  | { readonly ok: false; readonly code: ToolEgressErrorCode; readonly reason: string };

export interface GraphToolMcpInvocation {
  readonly server: string;
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  readonly pluginKind: string;
  readonly secrets?: Readonly<Record<string, string>>;
}

export type GraphToolFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface GraphToolNodeDeps {
  /** Replace a plugin invocation at the boundary (used by Play, never by normal runs). */
  simulate?: (input: ExecuteGraphToolNodeInput) => Promise<InProcessHandlerResult>;
  readonly receiptRollupAfterArchive?: (day: string) => void;
  readonly fetch?: GraphToolFetch;
  readonly runBash?: WorkflowDeps['runBash'];
  readonly runSkill?: GraphSkillRunner;
  readonly callMcp?: (input: GraphToolMcpInvocation) => Promise<unknown>;
  readonly runCft?: (
    method: string,
    config: Record<string, unknown>,
    context?: { readonly secrets?: Readonly<Record<string, string>> },
  ) => Promise<unknown>;
  /** Host-enforced egress allowlist. When also declared on the node kind, both must permit the target host. */
  readonly egressAllowlist?: readonly string[];
  /** Injectable plugin-scoped credential lookup; defaults to `pluginEnv(pluginId, root)`. */
  readonly resolvePluginSecrets?: (
    pluginId: string,
  ) => Promise<Readonly<Record<string, string>>> | Readonly<Record<string, string>>;
}

export interface ExecuteGraphToolNodeInput {
  readonly entry: NodeKindEntry;
  readonly nodeId: string;
  readonly nodeInput: unknown;
  readonly nodeSecrets: Readonly<Record<string, string>>;
  readonly declaredCredentialEnvNames?: Iterable<string>;
  readonly root: string;
  readonly stateRoot?: string;
  readonly artifactsDir: string;
  readonly signal?: AbortSignal;
  readonly assertSkillAllowed?: (skill: string) => void;
  readonly onSecretValues?: (values: readonly string[]) => void;
  readonly deps?: GraphToolNodeDeps;
}

function normalizeEgressPattern(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!trimmed || trimmed === '*' || trimmed.includes('://') || trimmed.includes('/') || trimmed.includes('@') || /\s/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function egressPatternMatches(pattern: string, url: URL): boolean {
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  const port = url.port;
  const hostWithPort = port ? `${hostname}:${port}` : hostname;
  if (pattern.startsWith('*.')) {
    const rest = pattern.slice(2);
    const colon = rest.lastIndexOf(':');
    const suffix = colon >= 0 ? rest.slice(0, colon) : rest;
    const expectedPort = colon >= 0 ? rest.slice(colon + 1) : '';
    if (!suffix) return false;
    if (expectedPort && port !== expectedPort) return false;
    return hostname.endsWith(`.${suffix}`) && hostname.length > suffix.length + 1;
  }
  if (pattern.includes(':')) return hostWithPort === pattern;
  return hostname === pattern;
}

/** Fail-closed egress check for a single allowlist. Empty or absent allowlist denies all outbound requests. */
export function checkToolEgressUrl(rawUrl: string, allowlist: readonly string[] | undefined): ToolEgressCheckResult {
  if (!allowlist || allowlist.length === 0) {
    return {
      ok: false,
      code: 'EGRESS_ALLOWLIST_REQUIRED',
      reason: 'egress allowlist is required before outbound HTTP execution',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      code: 'EGRESS_INVALID_URL',
      reason: `invalid outbound URL: ${rawUrl}`,
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      code: 'EGRESS_PROTOCOL_DENIED',
      reason: `disallowed outbound protocol "${parsed.protocol}" (only http/https permitted)`,
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: 'EGRESS_INVALID_URL',
      reason: 'embedded URL credentials are not permitted',
    };
  }
  const normalized = allowlist
    .map(normalizeEgressPattern)
    .filter((entry): entry is string => entry !== null);
  if (normalized.length === 0) {
    return {
      ok: false,
      code: 'EGRESS_ALLOWLIST_REQUIRED',
      reason: 'egress allowlist contains no valid host patterns',
    };
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (normalized.some((pattern) => egressPatternMatches(pattern, parsed))) {
    return { ok: true, url: parsed, host };
  }
  return {
    ok: false,
    code: 'EGRESS_HOST_DENIED',
    reason: `egress host "${parsed.host}" is not in allowlist`,
  };
}

function checkEffectiveEgress(
  rawUrl: string,
  nodeAllowlist: readonly string[] | undefined,
  policyAllowlist: readonly string[] | undefined,
): ToolEgressCheckResult {
  if (nodeAllowlist === undefined && policyAllowlist === undefined) {
    return checkToolEgressUrl(rawUrl, undefined);
  }
  if (policyAllowlist !== undefined) {
    const policyCheck = checkToolEgressUrl(rawUrl, policyAllowlist);
    if (!policyCheck.ok) return policyCheck;
  }
  if (nodeAllowlist !== undefined) {
    const nodeCheck = checkToolEgressUrl(rawUrl, nodeAllowlist);
    if (!nodeCheck.ok) return nodeCheck;
  }
  return checkToolEgressUrl(rawUrl, policyAllowlist ?? nodeAllowlist);
}

/** Expand raw secret values into raw + base64 + URL-encoded redaction variants (longest first). */
export function collectToolSecretVariants(secrets: Readonly<Record<string, string>>): string[] {
  const variants = new Set<string>();
  for (const raw of Object.values(secrets)) {
    if (typeof raw !== 'string' || raw.length === 0) continue;
    variants.add(raw);
    if (raw.length >= 4) {
      const b64 = Buffer.from(raw, 'utf8').toString('base64');
      if (b64) variants.add(b64);
    }
    const encoded = encodeURIComponent(raw);
    if (encoded && encoded !== raw) variants.add(encoded);
  }
  return [...variants].sort((a, b) => b.length - a.length);
}

export function redactToolText(text: string, variants: readonly string[]): string {
  if (!text || variants.length === 0) return text;
  let safe = text;
  for (const variant of variants) {
    if (variant && safe.includes(variant)) {
      safe = safe.replaceAll(variant, '[REDACTED]');
    }
  }
  return safe;
}

export function redactToolValue<T>(value: T, variants: readonly string[]): T {
  if (variants.length === 0) return value;
  if (typeof value === 'string') return redactToolText(value, variants) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => redactToolValue(item, variants)) as unknown as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        redactToolText(k, variants),
        redactToolValue(v, variants),
      ]),
    ) as unknown as T;
  }
  return value;
}

function substituteToolTemplate(
  template: string,
  inputs: Readonly<Record<string, unknown>>,
  secrets: Readonly<Record<string, string>>,
  quote: boolean,
): { readonly text: string; readonly usedSecret: boolean } {
  let usedSecret = false;
  const text = template.replace(PLACEHOLDER, (whole, raw: string) => {
    const expr = raw.trim();
    const inputMatch = INPUT_REF.exec(expr);
    if (inputMatch) {
      const name = inputMatch[1]!;
      if (!Object.prototype.hasOwnProperty.call(inputs, name) || inputs[name] === undefined) {
        throw new Error(`missing input '${name}'`);
      }
      const value = inputs[name];
      const rendered = typeof value === 'string' ? value : JSON.stringify(value);
      return quote ? shellSingleQuote(rendered) : rendered;
    }
    const secretMatch = SECRET_REF.exec(expr);
    if (secretMatch) {
      const name = secretMatch[1]!;
      if (!Object.prototype.hasOwnProperty.call(secrets, name) || !secrets[name]) {
        throw new Error(`SECRET_UNDECLARED: secret '${name}' is not declared or available for this tool node`);
      }
      usedSecret = true;
      const rendered = secrets[name]!;
      return quote ? shellSingleQuote(rendered) : rendered;
    }
    throw new Error(`unsupported template '${whole}' — only {{inputs.<name>}} and {{secrets.<name>}} are allowed`);
  });
  return { text, usedSecret };
}

function substituteStructuredValue(
  value: unknown,
  inputs: Readonly<Record<string, unknown>>,
  secrets: Readonly<Record<string, string>>,
): unknown {
  if (Array.isArray(value)) return value.map((item) => substituteStructuredValue(item, inputs, secrets));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        substituteStructuredValue(item, inputs, secrets),
      ]),
    );
  }
  if (typeof value !== 'string') return value;
  const full = /^\{\{([^{}]*)\}\}$/.exec(value);
  if (full) {
    const expr = full[1]!.trim();
    const inputMatch = INPUT_REF.exec(expr);
    if (inputMatch) {
      const name = inputMatch[1]!;
      if (!Object.prototype.hasOwnProperty.call(inputs, name) || inputs[name] === undefined) {
        throw new Error(`missing input '${name}'`);
      }
      return inputs[name];
    }
    const secretMatch = SECRET_REF.exec(expr);
    if (secretMatch) {
      const name = secretMatch[1]!;
      if (!Object.prototype.hasOwnProperty.call(secrets, name) || !secrets[name]) {
        throw new Error(`SECRET_UNDECLARED: secret '${name}' is not declared or available for this tool node`);
      }
      return secrets[name];
    }
    throw new Error(`unsupported template '${value}' — only {{inputs.<name>}} and {{secrets.<name>}} are allowed`);
  }
  return substituteToolTemplate(value, inputs, secrets, false).text;
}

function missingRequiredInputs(entry: NodeKindEntry, inputs: Readonly<Record<string, unknown>>): string[] {
  const schema = entry.schema;
  const required = schema && Array.isArray(schema['required']) ? schema['required'] : [];
  return required.filter(
    (name): name is string => typeof name === 'string' && (inputs[name] === undefined || inputs[name] === null),
  );
}

async function resolveScopedSecrets(
  entry: NodeKindEntry,
  nodeSecrets: Readonly<Record<string, string>>,
  root: string,
  deps?: GraphToolNodeDeps,
): Promise<{ readonly ok: true; readonly secrets: Record<string, string> } | { readonly ok: false; readonly error: string }> {
  const scoped: Record<string, string> = Object.create(null);
  let pluginCredentials: Readonly<Record<string, string>> = Object.create(null);
  if (entry.plugin) {
    if (deps?.resolvePluginSecrets) {
      try {
        pluginCredentials = await deps.resolvePluginSecrets(entry.plugin);
      } catch (cause) {
        return {
          ok: false,
          error: `SECRET_LOOKUP_FAILED: ${cause instanceof Error ? cause.message : String(cause)}`,
        };
      }
    } else {
      try {
        pluginCredentials = pluginEnv(entry.plugin, root);
      } catch {
        // Registered harness kinds may run with graph-declared secrets without an installed connector ledger.
      }
    }
  }

  const declaredAllowlist = entry.secrets ? new Set(entry.secrets) : undefined;
  for (const [key, value] of Object.entries(pluginCredentials)) {
    if (typeof value !== 'string' || value.length === 0) continue;
    if (declaredAllowlist && !declaredAllowlist.has(key)) continue;
    scoped[key] = value;
  }
  for (const [key, value] of Object.entries(nodeSecrets)) {
    if (typeof value !== 'string' || value.length === 0) continue;
    if (declaredAllowlist && !declaredAllowlist.has(key)) {
      return {
        ok: false,
        error: `SECRET_UNDECLARED: node secret '${key}' is not in declared secrets for ${entry.kind}`,
      };
    }
    scoped[key] = value;
  }

  if (declaredAllowlist) {
    for (const requiredName of declaredAllowlist) {
      if (!Object.prototype.hasOwnProperty.call(scoped, requiredName) || !scoped[requiredName]) {
        return {
          ok: false,
          error: `SECRET_MISSING: required secret '${requiredName}' is unavailable for ${entry.kind}`,
        };
      }
    }
  }
  return { ok: true, secrets: scoped };
}

async function executeDeclarativeHttpTool(
  spec: Extract<NodeKindRun, { http: unknown }>['http'],
  entry: NodeKindEntry,
  inputs: Readonly<Record<string, unknown>>,
  secrets: Readonly<Record<string, string>>,
  signal: AbortSignal | undefined,
  deps?: GraphToolNodeDeps,
): Promise<InProcessHandlerResult> {
  const method = substituteToolTemplate(spec.method, inputs, secrets, false).text.trim().toUpperCase();
  const initialUrl = substituteToolTemplate(spec.url, inputs, secrets, false).text.trim();
  const body = spec.body !== undefined ? substituteToolTemplate(spec.body, inputs, secrets, false).text : undefined;

  const headers: Record<string, string> = {};
  const secretHeaderKeys = new Set<string>();
  for (const [headerName, headerTemplate] of Object.entries(spec.headers ?? {})) {
    const rendered = substituteToolTemplate(headerTemplate, inputs, secrets, false);
    headers[headerName] = rendered.text;
    if (rendered.usedSecret) secretHeaderKeys.add(headerName.toLowerCase());
  }

  const initialEgress = checkEffectiveEgress(initialUrl, entry.egress?.hosts, deps?.egressAllowlist);
  if (!initialEgress.ok) {
    return {
      ok: false,
      outcome: 'fail',
      error: `${initialEgress.code}: ${initialEgress.reason}`,
      evidence: { executor: 'http', code: initialEgress.code, kind: entry.kind },
    };
  }

  const fetchFn: GraphToolFetch = deps?.fetch ?? ((url, init) => globalThis.fetch(url, init));
  let currentUrl = initialEgress.url;
  let currentMethod = method;
  let currentBody = body;
  let currentHeaders = { ...headers };
  const visited = new Set<string>([currentUrl.toString()]);
  const redirectChain: string[] = [];

  for (;;) {
    const response = await fetchFn(currentUrl.toString(), {
      method: currentMethod,
      headers: currentHeaders,
      redirect: 'manual',
      ...(currentBody !== undefined && currentMethod !== 'GET' && currentMethod !== 'HEAD' ? { body: currentBody } : {}),
      ...(signal ? { signal } : {}),
    });

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      if (location) {
        if (redirectChain.length >= 5) {
          return {
            ok: false,
            outcome: 'fail',
            error: 'EGRESS_REDIRECT_LIMIT: HTTP tool exceeded redirect hop allowance',
            evidence: { executor: 'http', code: 'EGRESS_REDIRECT_LIMIT', hops: redirectChain.length },
          };
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          return {
            ok: false,
            outcome: 'fail',
            error: `EGRESS_INVALID_URL: invalid redirect location "${location}"`,
            evidence: { executor: 'http', code: 'EGRESS_INVALID_URL' },
          };
        }
        const nextEgress = checkEffectiveEgress(nextUrl.toString(), entry.egress?.hosts, deps?.egressAllowlist);
        if (!nextEgress.ok) {
          return {
            ok: false,
            outcome: 'fail',
            error: `EGRESS_REDIRECT_DENIED: ${nextEgress.reason}`,
            evidence: { executor: 'http', code: 'EGRESS_REDIRECT_DENIED', host: nextUrl.host },
          };
        }
        const nextStr = nextEgress.url.toString();
        if (visited.has(nextStr)) {
          return {
            ok: false,
            outcome: 'fail',
            error: 'EGRESS_REDIRECT_LOOP: redirect cycle detected',
            evidence: { executor: 'http', code: 'EGRESS_REDIRECT_LOOP' },
          };
        }
        if (nextEgress.url.origin !== currentUrl.origin) {
          currentHeaders = Object.fromEntries(
            Object.entries(currentHeaders).filter(([key]) => {
              const lower = key.toLowerCase();
              return !SENSITIVE_REDIRECT_HEADERS.has(lower) && !secretHeaderKeys.has(lower);
            }),
          );
        }
        if (response.status === 303) {
          currentMethod = 'GET';
          currentBody = undefined;
        }
        visited.add(nextStr);
        redirectChain.push(nextStr);
        currentUrl = nextEgress.url;
        continue;
      }
    }

    const contentType = response.headers.get('content-type') ?? '';
    const rawText = await response.text();
    let parsedBody: unknown = rawText;
    if (contentType.includes('application/json') && rawText.trim().length > 0) {
      try {
        parsedBody = JSON.parse(rawText);
      } catch {
        parsedBody = rawText;
      }
    }
    if (!response.ok) {
      return {
        ok: false,
        outcome: 'fail',
        result: { status: response.status, contentType, body: parsedBody, redirects: redirectChain },
        error: `HTTP ${response.status}: ${rawText.slice(0, 400)}`,
        evidence: { executor: 'http', status: response.status, host: currentUrl.host, kind: entry.kind },
      };
    }
    return {
      ok: true,
      outcome: 'ok',
      result: { status: response.status, contentType, body: parsedBody, redirects: redirectChain },
      evidence: { executor: 'http', status: response.status, host: currentUrl.host, kind: entry.kind },
    };
  }
}

/**
 * Execute one declarative harness plugin tool node (`bash | http | skill | mcp | cft`).
 * Enforces fail-closed egress allowlists on HTTP, plugin-scoped secret injection, and
 * universal raw/base64/URL-encoded secret redaction across outputs, evidence, and errors.
 */
export async function executeGraphToolNode(input: ExecuteGraphToolNodeInput): Promise<InProcessHandlerResult> {
  const { entry, nodeId, root, artifactsDir, signal, deps } = input;
  if (!entry || entry.core || !entry.run) {
    return { ok: false, outcome: 'fail', error: `unknown declarative tool kind '${entry?.kind ?? ''}'` };
  }

  if (deps?.simulate) return deps.simulate(input);

  const inputs: Record<string, unknown> =
    input.nodeInput && typeof input.nodeInput === 'object' && !Array.isArray(input.nodeInput)
      ? (input.nodeInput as Record<string, unknown>)
      : {};
  const missing = missingRequiredInputs(entry, inputs);
  const isSkill = 'skill' in entry.run;
  const failure = isSkill ? { outcome: 'failed', result: '', evidence: { files: [] } } : { outcome: 'fail' };
  if (missing.length > 0) {
    return { ok: false, ...failure, error: `missing required input '${missing[0]}'` };
  }

  const secretScope = await resolveScopedSecrets(entry, input.nodeSecrets, root, deps);
  if (!secretScope.ok) {
    return { ok: false, ...failure, error: secretScope.error };
  }
  const secrets = secretScope.secrets;
  const variants = collectToolSecretVariants(secrets);
  if (variants.length > 0) {
    input.onSecretValues?.(variants);
  }

  const runName = pluginKindRunName(entry.run);
  debug.log('graph.tool-node', 'dispatch', {
    nodeId,
    kind: entry.kind,
    plugin: entry.plugin ?? null,
    executor: runName,
    secretCount: Object.keys(secrets).length,
  });

  const scrubResult = (result: InProcessHandlerResult): InProcessHandlerResult => ({
    ...result,
    ...(result.result !== undefined ? { result: redactToolValue(result.result, variants) } : {}),
    ...(result.evidence !== undefined ? { evidence: redactToolValue(result.evidence, variants) } : {}),
    ...(result.error !== undefined ? { error: redactToolText(result.error, variants) } : {}),
  });

  try {
    if ('kit' in entry.run) {
      return scrubResult(await executeKitNode({
        kitName: entry.run.kit.name,
        ...(entry.run.kit.action ? { action: entry.run.kit.action } : {}),
        inputs,
        root,
        stateRoot: input.stateRoot,
        receiptRollupAfterArchive: deps?.receiptRollupAfterArchive,
        artifactsDir,
      }));
    }

    if ('http' in entry.run) {
      return scrubResult(await executeDeclarativeHttpTool(entry.run.http, entry, inputs, secrets, signal, deps));
    }

    if ('bash' in entry.run) {
      if (!deps?.runBash) {
        return scrubResult({
          ok: false,
          outcome: 'fail',
          error: 'bash tool node requires `deps.runBash`',
          evidence: { executor: 'bash', kind: entry.kind },
        });
      }
      const command = substituteToolTemplate(entry.run.bash, inputs, secrets, true).text;
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const key of input.declaredCredentialEnvNames ?? []) {
        delete env[key];
      }
      Object.assign(env, secrets);
      const ctx = {
        arguments: '',
        artifactsDir,
        outputs: {},
        resolvedProvider: undefined,
        resolvedModel: undefined,
        toolPolicy: {},
        env,
        ...(signal ? { signal } : {}),
      } as NodeExecContext;
      const res = await executeBashNode(
        { id: nodeId, type: 'bash', bash: command } as BashNode,
        ctx,
        { runBash: deps.runBash } as WorkflowDeps,
      );
      return scrubResult({
        ok: res.ok,
        outcome: res.ok ? 'ok' : 'fail',
        result: res.output,
        ...(res.error ? { error: res.error } : {}),
        evidence: { executor: 'bash', kind: entry.kind },
      });
    }

    if ('skill' in entry.run) {
      const { name, prompt } = entry.run.skill;
      const skillName = substituteToolTemplate(name, inputs, secrets, false).text;
      input.assertSkillAllowed?.(skillName);
      const slash = skillName.indexOf('/');
      const plugin = slash === -1 ? entry.plugin : skillName.slice(0, slash);
      const slug = slash === -1 ? skillName : skillName.slice(slash + 1);
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(slug)) {
        throw new Error(`invalid skill name '${skillName}'`);
      }
      const installed = plugin ? listInstalledPlugins(root).find(item => item.name === plugin) : undefined;
      if (inputs.ask !== undefined && typeof inputs.ask !== 'string') {
        throw new Error('skill ask must be a string');
      }
      const withArgs = inputs.with === undefined ? {} : inputs.with;
      if (!withArgs || typeof withArgs !== 'object' || Array.isArray(withArgs)) {
        throw new Error('skill with must be an object');
      }
      const ask = typeof inputs.ask === 'string'
        ? inputs.ask
        : prompt === undefined ? '' : substituteToolTemplate(prompt, inputs, secrets, false).text;
      const result = await executeSkillNodeEnvelope(slug, ask, {
        with: withArgs as Record<string, unknown>,
        artifactsDir,
        ...(installed ? { skillsDir: join(installed.path, 'skills') } : {}),
        ...(slash === -1 ? {} : { pluginScoped: true }),
        ...(signal ? { signal } : {}),
      }, deps?.runSkill);
      return scrubResult({
        ok: result.outcome !== 'failed',
        outcome: result.outcome,
        result: result.result,
        evidence: { ...result.evidence, executor: 'skill', skill: skillName, kind: entry.kind },
      });
    }

    if ('mcp' in entry.run) {
      const spec = entry.run.mcp;
      const args = Object.fromEntries(
        Object.entries(spec.args ?? {}).map(([key, value]) => [key, substituteStructuredValue(value, inputs, secrets)]),
      );
      const raw = deps?.callMcp
        ? await deps.callMcp({
            server: spec.server,
            tool: spec.tool,
            arguments: args,
            pluginKind: entry.kind,
            ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
          })
        : await callDaemonMcpTool({
            tool: `${spec.server}.${spec.tool}`,
            arguments: args,
            pluginKind: entry.kind,
          });
      const record = raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as { content?: unknown; structuredContent?: unknown })
        : {};
      if (record.structuredContent !== undefined) {
        return scrubResult({
          ok: true,
          outcome: 'ok',
          result: record.structuredContent,
          evidence: { executor: 'mcp', server: spec.server, tool: spec.tool, kind: entry.kind },
        });
      }
      if (
        !Array.isArray(record.content)
        || record.content.length === 0
        || record.content.some(
          (item: unknown) =>
            !item || typeof item !== 'object'
            || (item as { type?: unknown }).type !== 'text'
            || typeof (item as { text?: unknown }).text !== 'string',
        )
      ) {
        return scrubResult({
          ok: false,
          outcome: 'fail',
          error: 'unsupported MCP tool result: expected text content or structuredContent',
          evidence: { executor: 'mcp', server: spec.server, tool: spec.tool, kind: entry.kind },
        });
      }
      const text = (record.content as Array<{ text: string }>).map((item) => item.text).join('\n');
      return scrubResult({
        ok: true,
        outcome: 'ok',
        result: text,
        evidence: { executor: 'mcp', server: spec.server, tool: spec.tool, kind: entry.kind },
      });
    }

    if ('code' in entry.run) {
      return scrubResult({
        ok: false,
        outcome: 'fail',
        error: 'code tool node must execute via code-node-sandbox',
        evidence: { executor: 'code', kind: entry.kind },
      });
    }

    // cft executor
    const spec = entry.run.cft;
    if (!deps?.runCft) {
      return scrubResult({
        ok: false,
        outcome: 'fail',
        error: 'cft tool node requires `deps.toolNode.runCft`',
        evidence: { executor: 'cft', kind: entry.kind },
      });
    }
    const method = substituteToolTemplate(spec.method, inputs, secrets, false).text;
    const config = Object.fromEntries(
      Object.entries(spec.config ?? {}).map(([key, value]) => [key, substituteStructuredValue(value, inputs, secrets)]),
    );
    const ctx = {
      arguments: '',
      artifactsDir,
      outputs: {},
      resolvedProvider: undefined,
      resolvedModel: undefined,
      toolPolicy: {},
      ...(signal ? { signal } : {}),
    } as NodeExecContext;
    const res = await executeCftNode(
      { id: nodeId, cft: method, config },
      ctx,
      { runCft: (m, cfg) => deps.runCft!(m, cfg, Object.keys(secrets).length > 0 ? { secrets } : undefined) } as WorkflowDeps,
    );
    return scrubResult({
      ok: res.ok,
      outcome: res.ok ? 'ok' : 'fail',
      result: res.output,
      ...(res.error ? { error: res.error } : {}),
      evidence: { executor: 'cft', method, kind: entry.kind },
    });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return scrubResult({
      ok: false,
      ...failure,
      error: message,
      evidence: { ...failure.evidence, executor: runName, kind: entry.kind },
    });
  }
}
