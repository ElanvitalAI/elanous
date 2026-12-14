/** Shared node-kind vocabulary. Types only — registration and run-spec checks live in sibling modules. */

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

/**
 * WEAVE-PALETTE-NO-HQ-KITS-1213 — who a node kind is for (the organ words · graphs/loop-agents/_organs/*: `audience`).
 * `product` = every person's Weave palette (the default) · `hq` = the operating organization's own machinery (kit:* · the
 * fleet's organs); a normal user's palette leaves it out and Settings → Advanced brings it back.
 */
export type NodeKindAudience = 'product' | 'hq';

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
  /** Who the kind is for · absent = `product` (core kinds never declare it). */
  audience?: NodeKindAudience;
}
