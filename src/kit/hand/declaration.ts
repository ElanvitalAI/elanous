// HAND-CONTRACT-SPEC (내부 문서 `HAND-CONTRACT` §1b) — YAML capability declaration
// validator compiled directly from graphs/hands/hand.schema.json (Draft 2020-12).
// Orchestrators query capabilities only; zero provider-name branching.
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { parse as parseYaml } from 'yaml';
import handSchema from '../../../graphs/hands/hand.schema.json';

export type HandTransport = 'claude-stream-json' | 'codex-app-server' | 'acp' | 'pty';
export type HandAuthMode = 'own-login' | 'api-key';
export type HandApprovalDecision = 'allow' | 'deny' | 'allow-always';
export type HandLimitSignal = 'structured' | 'none';
export type HandLimitWindow = 'five_hour' | 'weekly';

export interface HandCapabilities {
  readonly sessions: { readonly resume: boolean; readonly fork: boolean };
  readonly turns: { readonly steer: boolean; readonly interrupt: boolean; readonly rollback: boolean };
  readonly approvals: { readonly runtimeRequests: boolean; readonly decisions: readonly HandApprovalDecision[] };
  readonly streaming: { readonly textDelta: boolean; readonly toolEvents: boolean; readonly commandOutput: boolean };
  readonly subagents: boolean;
  readonly context: { readonly window: 'model'; readonly compaction: 'provider' };
  readonly usage: { readonly tokens: boolean; readonly limitSignal: HandLimitSignal; readonly resetAt: boolean };
}

export interface HandDeclaration {
  readonly kind: string;
  readonly transport: HandTransport;
  readonly binary: { readonly name: string; readonly unmodified: true };
  readonly auth: { readonly mode: HandAuthMode; readonly relay: 'never' };
  readonly capabilities: HandCapabilities;
  readonly limits: { readonly windows: readonly HandLimitWindow[] };
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateSchema = ajv.compile(handSchema);

/** Format Ajv errors into deterministic path-prefixed messages. */
export function handDeclarationErrors(value: unknown): string[] {
  if (validateSchema(value)) return [];
  return (validateSchema.errors ?? []).map((err) => {
    const base = err.instancePath ? `hand${err.instancePath.replace(/\//g, '.')}` : 'hand';
    const missing = err.keyword === 'required' && typeof err.params?.missingProperty === 'string'
      ? `.${err.params.missingProperty}`
      : '';
    const extra = err.keyword === 'additionalProperties' && typeof err.params?.additionalProperty === 'string'
      ? `.${err.params.additionalProperty}`
      : '';
    return `${base}${missing}${extra}: ${err.message ?? err.keyword}`;
  });
}

/** Validate a parsed declaration object against graphs/hands/hand.schema.json. */
export function validateHandDeclaration(value: unknown): asserts value is HandDeclaration {
  const errors = handDeclarationErrors(value);
  if (errors.length > 0) {
    throw new Error(errors.join('; '));
  }
}

/** Parse and validate a YAML hand declaration without branching on kind/provider name. */
export function parseHandDeclaration(yamlText: string): HandDeclaration {
  const parsed: unknown = parseYaml(yamlText);
  validateHandDeclaration(parsed);
  return parsed;
}

/** Load and validate a graphs/hands/<kind>.yaml file from disk. */
export function loadHandDeclarationFile(filePath: string): HandDeclaration {
  return parseHandDeclaration(readFileSync(filePath, 'utf8'));
}

/** Query a boolean capability by dotted path (e.g. 'turns.steer', 'approvals.runtimeRequests', 'subagents'). */
export function supportsHandCapability(decl: HandDeclaration, capabilityPath: string): boolean {
  const parts = capabilityPath.split('.');
  let current: unknown = decl.capabilities;
  for (const part of parts) {
    if (typeof current !== 'object' || current === null || !(part in current)) return false;
    current = (current as Record<string, unknown>)[part];
  }
  return current === true;
}
