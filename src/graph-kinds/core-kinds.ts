import type { GraphKind } from './node-kind-types.js';

export const HARNESS_CORE_KINDS = ['agent', 'gate', 'git', 'judge', 'observe', 'hitl', 'subgraph', 'prompt', 'classify', 'capability', 'memory', 'decision'] as const;

// Workflow validation, the palette, and executor variant labels read the same keys.
export const WORKFLOW_CORE_KINDS = ['prompt', 'bash', 'skill', 'cft', 'approval', 'if', 'switch', 'iteration', 'classify', 'extract', 'set', 'filter', 'template', 'http', 'showroom', 'task', 'scheduleTrigger', 'webhookTrigger', 'discordTrigger', 'telegramTrigger', 'manualTrigger', 'chatTrigger', 'subworkflow', 'knowledge'] as const;

export const CORE_KIND_DESCRIPTIONS: Record<GraphKind, readonly string[]> = {
  harness: ['Run an agent', 'Check an execution gate', 'Perform git operations', 'Judge an outcome', 'Observe a result', 'Request human input', 'Run a child graph', 'Run an LLM prompt', 'Classify input', 'Invoke a registered generic capability', 'Read, write, or promote scoped graph memory', 'Evaluate a rule or LLM decision node'],
  workflow: ['Run an LLM prompt', 'Run a shell command', 'Invoke a skill', 'Invoke a CFT method', 'Request approval', 'Branch on a condition', 'Select a case', 'Iterate items', 'Classify input', 'Extract structured data', 'Assign variables', 'Filter items', 'Render a template', 'Make an HTTP request', 'Run a showroom', 'Create a task', 'Start on a schedule', 'Start on a webhook', 'Start on Discord', 'Start on Telegram', 'Start manually', 'Start on chat', 'Call another workflow', 'Search the vault for context'],
};

/** First-class built-in kit node kinds registered under `kit:<name>` (KIT-AS-NODE-KIND · zero shell).
 *  Unless explicitly product-facing, a kit runs the operating organization's own machinery (receipts · host picks · reaping · fleet mail · drills), so they
 *  register with `audience: 'hq'` (WEAVE-PALETTE-NO-HQ-KITS-1213) — graphs still run them; only a normal palette hides them. */
export const BUILTIN_KIT_KINDS: readonly Readonly<{
  readonly kind: string;
  readonly kit: string;
  readonly audience?: 'product' | 'hq';
  readonly description: string;
}>[] = [
  { kind: 'perceive:av', kit: 'perceive-av', audience: 'product', description: 'Understand owned or consenting audio/video/frames with a shared spend cap' },
  { kind: 'kit:motion-lecture', kit: 'motion-lecture', description: 'Deliver consented lecture chapters, Korean subtitles and summary through perceive.av' },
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
  { kind: 'kit:land-enqueue', kit: 'land-enqueue', description: 'OP emergency land-train enqueue: the train\'s own verdict (facts) · queue line under its flock (enqueue) · read back (verify) · refusal row (autopsy)' },
  { kind: 'kit:phase-guard', kit: 'phase-guard', description: 'Read or publish world.phase ledger fact and enforce graph phase-guard with logs.db audit (in-process, no shell)' },
];

export function coreKindNames(graph: GraphKind): readonly string[] {
  return graph === 'harness' ? HARNESS_CORE_KINDS : WORKFLOW_CORE_KINDS;
}
