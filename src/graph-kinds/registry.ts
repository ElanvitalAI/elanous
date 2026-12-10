import { debug } from '../debug/log.js';

export type GraphKind = 'harness' | 'workflow';

export type CodeRunLang = 'javascript' | 'typescript' | 'python';

export interface CodeNodeRunSpec {
  readonly lang: CodeRunLang;
  /** Relative file path inside the workspace or signed bundle (inline code is forbidden · D6). */
  readonly file: string;
  readonly timeoutMs?: number;
  /** Explicit domain allowlist; omitted/empty means network OFF by default (D6a). */
  readonly egress?: readonly string[];
}

/** Declarative body a workflow or harness plugin kind reuses (tool node `run:` · no new kind added for code). */
export type NodeKindRun =
  | { bash: string }
  | { http: { method: string; url: string; headers?: Record<string, string>; body?: string; timeout_ms?: number } }
  | { skill: { name: string; prompt?: string } }
  | { mcp: { server: string; tool: string; args?: Record<string, unknown> } }
  | { cft: { method: string; config?: Record<string, unknown> } }
  | { code: CodeNodeRunSpec }
  | { kit: { name: string; action?: string } };

export interface NodeKindEgressPolicy {
  readonly hosts: readonly string[];
}

export interface NodeKindEntry {
  graph: GraphKind;
  kind: string;
  plugin?: string;
  description: string;
  schema?: Record<string, unknown>;
  core: boolean;
  /** Declarative tool body for plugin kinds (both workflow and harness). Absent on core kinds. */
  run?: NodeKindRun;
  /** Explicit egress host allowlist declared by the plugin node. */
  egress?: NodeKindEgressPolicy;
  /** Explicit secret names/env keys this plugin node may consume. */
  secrets?: readonly string[];
}

export const HARNESS_CORE_KINDS = ['agent', 'gate', 'git', 'judge', 'observe', 'hitl', 'subgraph', 'prompt', 'classify', 'capability', 'memory', 'decision'] as const;

// Workflow validation, the palette, and executor variant labels read the same keys.
export const WORKFLOW_CORE_KINDS = ['prompt', 'bash', 'skill', 'cft', 'approval', 'if', 'switch', 'iteration', 'classify', 'extract', 'set', 'filter', 'template', 'http', 'showroom', 'task', 'scheduleTrigger', 'webhookTrigger', 'discordTrigger', 'telegramTrigger', 'manualTrigger', 'chatTrigger', 'subworkflow', 'knowledge'] as const;

const descriptions: Record<GraphKind, readonly string[]> = {
  harness: ['Run an agent', 'Check an execution gate', 'Perform git operations', 'Judge an outcome', 'Observe a result', 'Request human input', 'Run a child graph', 'Run an LLM prompt', 'Classify input', 'Invoke a registered generic capability', 'Read, write, or promote scoped graph memory', 'Evaluate a rule or LLM decision node'],
  workflow: ['Run an LLM prompt', 'Run a shell command', 'Invoke a skill', 'Invoke a CFT method', 'Request approval', 'Branch on a condition', 'Select a case', 'Iterate items', 'Classify input', 'Extract structured data', 'Assign variables', 'Filter items', 'Render a template', 'Make an HTTP request', 'Run a showroom', 'Create a task', 'Start on a schedule', 'Start on a webhook', 'Start on Discord', 'Start on Telegram', 'Start manually', 'Start on chat', 'Call another workflow', 'Search the vault for context'],
};

const kinds = new Map<GraphKind, Map<string, NodeKindEntry>>();
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function registerNodeKind(entry: NodeKindEntry): { ok: true } | { ok: false; reason: 'core-kind' | 'bad-name' | 'duplicate' } {
  if (entry.graph !== 'harness' && entry.graph !== 'workflow') return { ok: false, reason: 'bad-name' };
  const graphKinds = kinds.get(entry.graph) ?? new Map<string, NodeKindEntry>();
  const existing = graphKinds.get(entry.kind);
  if (existing?.core || (!entry.core && (entry.graph === 'harness' ? HARNESS_CORE_KINDS : WORKFLOW_CORE_KINDS).some((kind) => kind === entry.kind))) return { ok: false, reason: 'core-kind' };
  if (!entry.core && (!entry.plugin || !NAME.test(entry.plugin) || !NAME.test(entry.kind.split(':')[1] ?? '') || entry.kind !== `${entry.plugin}:${entry.kind.split(':')[1]}`)) {
    return { ok: false, reason: 'bad-name' };
  }
  if (entry.core && (entry.plugin !== undefined || entry.run !== undefined || entry.egress !== undefined || entry.secrets !== undefined || !(entry.graph === 'harness' ? HARNESS_CORE_KINDS : WORKFLOW_CORE_KINDS).some((kind) => kind === entry.kind))) return { ok: false, reason: 'bad-name' };
  if (entry.run !== undefined && !isNodeKindRun(entry.run)) return { ok: false, reason: 'bad-name' };
  if (entry.egress !== undefined && !isNodeKindEgressPolicy(entry.egress)) return { ok: false, reason: 'bad-name' };
  if (entry.secrets !== undefined && !isNodeKindSecretsList(entry.secrets)) return { ok: false, reason: 'bad-name' };
  if (existing) return { ok: false, reason: 'duplicate' };
  graphKinds.set(entry.kind, { ...entry });
  kinds.set(entry.graph, graphKinds);
  debug.log('graph.kinds', 'register', { graph: entry.graph, kind: entry.kind, plugin: entry.plugin });
  return { ok: true };
}

/** Internal ownership handle; unlike the public snapshot, this is the registered object itself. */
export function getNodeKindRegistration(graph: GraphKind, kind: string): NodeKindEntry | undefined {
  return kinds.get(graph)?.get(kind);
}

/** Remove a plugin registration only when it is still the same registered object; core kinds are immutable. */
export function unregisterPluginNodeKind(graph: GraphKind, kind: string, plugin: string, registered: NodeKindEntry): boolean {
  const graphKinds = kinds.get(graph);
  const entry = graphKinds?.get(kind);
  if (!entry || entry.core || entry.plugin !== plugin || entry !== registered) return false;
  graphKinds!.delete(kind);
  debug.log('graph.kinds', 'unregister', { graph, kind, plugin });
  return true;
}

/** First-class built-in kit node kinds registered under `kit:<name>` (KIT-AS-NODE-KIND · zero shell). */
export const BUILTIN_KIT_KINDS: readonly Readonly<{
  readonly kind: string;
  readonly kit: string;
  readonly description: string;
}>[] = [
  { kind: 'kit:receipt', kit: 'receipt', description: 'Record or read pregate/gate/land receipts via src/kit/receipt (in-process, no shell)' },
  { kind: 'kit:host-pick', kit: 'host-pick', description: 'Pick an eligible host for a purpose via src/kit/resource-facts pickHost (in-process, no shell)' },
  { kind: 'kit:reap', kit: 'reap', description: 'Plan or execute exact-PID orphan reaping with receipt via src/kit/reap (in-process, no shell)' },
  { kind: 'kit:mail-route', kit: 'mail-route', description: 'Route hand blocks/mail via src/kit/mail-route (in-process, no shell)' },
  { kind: 'kit:trigger-lock', kit: 'trigger-lock', description: 'Acquire/verify exclusive O_EXCL PID-fenced tick lock via src/kit/tick-lock (in-process, no shell)' },
  { kind: 'kit:secret-lease', kit: 'secret-lease', description: 'Evaluate host-lease policy and credential refresh metadata via src/kit/guard + src/kit/credential-keeper (no token values exposed)' },
  { kind: 'kit:cos-capacity', kit: 'cos-capacity', description: 'Verify COS intake deadlines and send OP escalation cards' },
  { kind: 'kit:brain-supply', kit: 'brain-supply', description: 'Probe brain sign-in/health on this host and the world hosts and survey which (host, role) has a brain now via src/kit/brain-door (in-process, no shell)' },
  { kind: 'kit:bottleneck-doctor', kit: 'bottleneck-doctor', description: 'Rank measured causes in the first red stage' },
  { kind: 'kit:chaos-drill', kit: 'chaos-drill', description: 'Run chaos monkeys through the shared drill executor and report who healed' },
  { kind: 'kit:git-ref-hygiene', kit: 'git-ref-hygiene', description: 'Converge managed Git refs on the registered fleet and record ref counts and fetch time' },
  { kind: 'kit:phase-guard', kit: 'phase-guard', description: 'Read or publish world.phase ledger fact and enforce graph phase-guard with logs.db audit (in-process, no shell)' },
];

export function registerCoreKinds(): void {
  for (const graph of ['harness', 'workflow'] as const) {
    const names = graph === 'harness' ? HARNESS_CORE_KINDS : WORKFLOW_CORE_KINDS;
    names.forEach((kind, index) => {
      if (!kinds.get(graph)?.has(kind)) registerNodeKind({ graph, kind, description: descriptions[graph][index]!, core: true });
    });
    for (const item of BUILTIN_KIT_KINDS) {
      if (!kinds.get(graph)?.has(item.kind)) {
        registerNodeKind({
          graph,
          kind: item.kind,
          plugin: 'kit',
          description: item.description,
          core: false,
          run: { kit: { name: item.kit } },
        });
      }
    }
  }
}

export function listNodeKinds(graph?: GraphKind): NodeKindEntry[] {
  registerCoreKinds();
  return (graph ? [graph] : ['harness', 'workflow'] as const).flatMap((g) => [...(kinds.get(g)?.values() ?? [])].map((entry) => ({ ...entry })));
}

export function hasNodeKind(graph: GraphKind, kind: string): boolean {
  registerCoreKinds();
  return kinds.get(graph)?.has(kind) ?? false;
}

/** The registered entry, or undefined. Core kinds are ensured first. */
export function getNodeKind(graph: GraphKind, kind: string): NodeKindEntry | undefined {
  registerCoreKinds();
  const entry = kinds.get(graph)?.get(kind);
  return entry ? { ...entry } : undefined;
}

function isSafeRelativeCodeFile(file: unknown): file is string {
  if (typeof file !== 'string') return false;
  const trimmed = file.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[A-Za-z]:/u.test(trimmed)) return false;
  const parts = trimmed.replaceAll('\\', '/').split('/');
  return parts.length > 0 && parts.every((seg) => seg !== '..');
}

const NODE_SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CFT_METHOD_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EGRESS_HOST_PATTERN = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::[1-9]\d{0,4})?$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNodeKindEgressPolicy(policy: NodeKindEgressPolicy): boolean {
  if (!isPlainRecord(policy) || !Array.isArray(policy.hosts)) return false;
  return policy.hosts.every((host) => typeof host === 'string' && EGRESS_HOST_PATTERN.test(host.trim().toLowerCase()));
}

function isNodeKindSecretsList(secrets: readonly string[]): boolean {
  if (!Array.isArray(secrets)) return false;
  return secrets.every((name) => typeof name === 'string' && NODE_SECRET_NAME.test(name));
}

function isNodeKindRun(run: NodeKindRun): boolean {
  if (!isPlainRecord(run)) return false;
  const keys = Object.keys(run);
  if (keys.length !== 1) return false;
  if ('bash' in run) return typeof run.bash === 'string' && run.bash.trim().length > 0;
  if ('http' in run) {
    if (!isPlainRecord(run.http)) return false;
    const spec = run.http;
    const headersOk = spec.headers === undefined
      || (isPlainRecord(spec.headers) && Object.entries(spec.headers).every(([k, v]) => k.trim().length > 0 && typeof v === 'string'));
    const timeoutOk = spec.timeout_ms === undefined
      || (typeof spec.timeout_ms === 'number' && Number.isFinite(spec.timeout_ms) && spec.timeout_ms > 0);
    return typeof spec.method === 'string' && spec.method.trim().length > 0
      && typeof spec.url === 'string' && spec.url.trim().length > 0
      && (spec.body === undefined || typeof spec.body === 'string')
      && headersOk && timeoutOk;
  }
  if ('skill' in run) {
    return isPlainRecord(run.skill)
      && typeof run.skill.name === 'string' && run.skill.name.trim().length > 0
      && (run.skill.prompt === undefined || typeof run.skill.prompt === 'string');
  }
  if ('mcp' in run) {
    const spec = run.mcp;
    return isPlainRecord(spec)
      && typeof spec.server === 'string' && /^[a-z0-9_-]+$/.test(spec.server)
      && typeof spec.tool === 'string' && /^[a-z0-9_-]+$/.test(spec.tool)
      && (spec.args === undefined || isPlainRecord(spec.args));
  }
  if ('cft' in run) {
    const spec = run.cft;
    return isPlainRecord(spec)
      && typeof spec.method === 'string' && CFT_METHOD_NAME.test(spec.method)
      && (spec.config === undefined || isPlainRecord(spec.config));
  }
  if ('code' in run) {
    const spec = run.code as unknown;
    if ('prompt' in run || !spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
    const rec = spec as Record<string, unknown>;
    const allowed = new Set(['lang', 'file', 'timeoutMs', 'egress']);
    if (Object.keys(rec).some((k) => !allowed.has(k))) return false;
    if (rec.lang !== 'javascript' && rec.lang !== 'typescript' && rec.lang !== 'python') return false;
    if (!isSafeRelativeCodeFile(rec.file)) return false;
    if (rec.timeoutMs !== undefined && (typeof rec.timeoutMs !== 'number' || !Number.isSafeInteger(rec.timeoutMs) || rec.timeoutMs <= 0)) return false;
    if (rec.egress !== undefined) {
      const hostRe = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
      if (!Array.isArray(rec.egress) || !rec.egress.every((h) => typeof h === 'string' && hostRe.test(h))) return false;
    }
    return true;
  }
  if ('kit' in run) {
    const spec = run.kit;
    return isPlainRecord(spec)
      && typeof spec.name === 'string' && NAME.test(spec.name)
      && (spec.action === undefined || (typeof spec.action === 'string' && /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(spec.action)));
  }
  return false;
}

registerCoreKinds();
