import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import type { SupervisorLoopRef } from '../../supervision/incident-claim.js';

export type SupervisorRoleV1 = 'primary' | 'healer' | 'observer' | 'watcher';
export type SupervisorSignalActor = 'final' | 'observer';

export interface SupervisorSignalBinding {
  readonly signal: string;
  readonly actor: SupervisorSignalActor;
}

export interface SupervisorMemoryLayerScope {
  readonly read: boolean | 'card-bound-only';
  readonly write: boolean | 'gated-promotion' | 'none';
  readonly promote: string;
  readonly retention?: string;
}

export interface SupervisorMemoryScopesV1 {
  readonly instance: SupervisorMemoryLayerScope;
  readonly template: SupervisorMemoryLayerScope;
  readonly global: SupervisorMemoryLayerScope;
  readonly provenance: 'required';
}

export interface SupervisorDefinitionV1 {
  readonly apiVersion: 'elanous.dev/supervisor/v1';
  readonly kind: 'supervisor';
  readonly ref: SupervisorLoopRef;
  readonly role: SupervisorRoleV1;
  readonly supervises: readonly string[];
  readonly signals: readonly SupervisorSignalBinding[];
  readonly authority: readonly string[];
  readonly reportsTo: SupervisorLoopRef;
  readonly escalation: {
    readonly to: SupervisorLoopRef;
    readonly silenceAfter: string;
  };
  readonly memory: SupervisorMemoryScopesV1;
}

export interface SupervisorDefinitionRegistry {
  readonly definitions: readonly SupervisorDefinitionV1[];
  readonly byRef: ReadonlyMap<SupervisorLoopRef, SupervisorDefinitionV1>;
  readonly finalActorBySignal: ReadonlyMap<string, SupervisorLoopRef>;
}

const LOOP_REF_RE = /^loop:[a-z][a-z0-9-]*@[1-9][0-9]*$/u;
const SLUG_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const SIGNAL_RE = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/u;
const ISO_DURATION_RE = /^P(?=.)(?:[0-9]+D)?(?:T(?=[0-9])(?:[0-9]+H)?(?:[0-9]+M)?(?:[0-9]+S)?)?$/u;
const VALID_ROLES: ReadonlySet<string> = new Set(['primary', 'healer', 'observer', 'watcher']);
const EXECUTION_AUTHORITIES: ReadonlySet<string> = new Set([
  'repair',
  'cleanup',
  'reroute',
  'rewire-edge',
  'add-node',
  'skip-node',
  'gate-waiver',
  'emergency-release',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate a single `elanous.dev/supervisor/v1` definition object and return human-readable schema errors. */
export function validateSupervisorDefinitionV1(raw: unknown, label = '<inline>'): {
  readonly definition: SupervisorDefinitionV1 | null;
  readonly errors: readonly string[];
} {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { definition: null, errors: [`${label}: supervisor definition must be an object`] };
  }

  if (raw.apiVersion !== 'elanous.dev/supervisor/v1') {
    errors.push(`${label}: apiVersion must be 'elanous.dev/supervisor/v1'`);
  }
  if (raw.kind !== 'supervisor') {
    errors.push(`${label}: kind must be 'supervisor'`);
  }
  if (typeof raw.ref !== 'string' || !LOOP_REF_RE.test(raw.ref)) {
    errors.push(`${label}: ref must match loop:<id>@<n>`);
  }
  if (typeof raw.role !== 'string' || !VALID_ROLES.has(raw.role)) {
    errors.push(`${label}: role must be one of primary, healer, observer, watcher`);
  }
  if (!Array.isArray(raw.supervises) || raw.supervises.length === 0 ||
      raw.supervises.some((item) => typeof item !== 'string' || !SLUG_RE.test(item))) {
    errors.push(`${label}: supervises must be a non-empty list of lowercase slugs`);
  }
  if (!Array.isArray(raw.signals) || raw.signals.length === 0) {
    errors.push(`${label}: signals must be a non-empty list`);
  } else {
    for (const [idx, item] of raw.signals.entries()) {
      if (!isRecord(item) || typeof item.signal !== 'string' || !SIGNAL_RE.test(item.signal) ||
          (item.actor !== 'final' && item.actor !== 'observer')) {
        errors.push(`${label}: signals[${idx}] must have valid signal and actor ('final' | 'observer')`);
      }
    }
  }
  if (!Array.isArray(raw.authority) || raw.authority.length === 0 ||
      raw.authority.some((item) => typeof item !== 'string' || !SLUG_RE.test(item))) {
    errors.push(`${label}: authority must be a non-empty list of verbs`);
  } else if (raw.role === 'observer') {
    const forbidden = raw.authority.filter((verb) => typeof verb === 'string' && EXECUTION_AUTHORITIES.has(verb));
    if (forbidden.length > 0) {
      errors.push(`${label}: observer role cannot declare execution authority (${forbidden.join(', ')})`);
    }
  }
  if (typeof raw.reportsTo !== 'string' || !LOOP_REF_RE.test(raw.reportsTo)) {
    errors.push(`${label}: reportsTo must match loop:<id>@<n>`);
  }
  if (!isRecord(raw.escalation) || typeof raw.escalation.to !== 'string' || !LOOP_REF_RE.test(raw.escalation.to) ||
      typeof raw.escalation.silenceAfter !== 'string' || !ISO_DURATION_RE.test(raw.escalation.silenceAfter)) {
    errors.push(`${label}: escalation must declare valid to (loop ref) and silenceAfter (ISO duration)`);
  }
  if (!isRecord(raw.memory) || raw.memory.provenance !== 'required' ||
      !isRecord(raw.memory.instance) || !isRecord(raw.memory.template) || !isRecord(raw.memory.global)) {
    errors.push(`${label}: memory must satisfy GRAPH-MEMORY-SCOPES (instance, template, global, provenance: required)`);
  }

  if (errors.length > 0) return { definition: null, errors };
  return { definition: raw as unknown as SupervisorDefinitionV1, errors: [] };
}

/** Parse either a standalone `supervisor/v1` YAML document or a loop manifest embedding a `supervisor:` section. */
export function parseSupervisorDefinitionYaml(source: string, label = '<inline>'): {
  readonly definition: SupervisorDefinitionV1 | null;
  readonly errors: readonly string[];
} {
  let doc: unknown;
  try {
    doc = parseYaml(source);
  } catch (error) {
    return {
      definition: null,
      errors: [`${label}: YAML parse error: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
  if (!isRecord(doc)) {
    return { definition: null, errors: [`${label}: YAML root must be a map`] };
  }
  const candidate = isRecord(doc.supervisor) ? doc.supervisor : doc;
  return validateSupervisorDefinitionV1(candidate, label);
}

/** Load and cross-validate a set of supervisor/v1 definitions, refusing duplicate refs or conflicting final actors. */
export function buildSupervisorRegistry(
  entries: readonly { readonly label: string; readonly definition: SupervisorDefinitionV1 }[],
): {
  readonly ok: boolean;
  readonly registry: SupervisorDefinitionRegistry | null;
  readonly errors: readonly string[];
} {
  const errors: string[] = [];
  const byRef = new Map<SupervisorLoopRef, SupervisorDefinitionV1>();
  const finalActorBySignal = new Map<string, SupervisorLoopRef>();
  const definitions: SupervisorDefinitionV1[] = [];

  for (const { label, definition } of entries) {
    const check = validateSupervisorDefinitionV1(definition, label);
    if (check.errors.length > 0 || !check.definition) {
      errors.push(...check.errors);
      continue;
    }
    const valid = check.definition;
    if (byRef.has(valid.ref)) {
      errors.push(`${label}: duplicate supervisor ref '${valid.ref}'`);
      continue;
    }
    byRef.set(valid.ref, valid);
    definitions.push(valid);

    for (const binding of valid.signals) {
      if (binding.actor !== 'final') continue;
      const existingOwner = finalActorBySignal.get(binding.signal);
      if (existingOwner && existingOwner !== valid.ref) {
        errors.push(
          `${label}: final-actor conflict for signal '${binding.signal}' — already owned by '${existingOwner}', refused '${valid.ref}'`,
        );
      } else {
        finalActorBySignal.set(binding.signal, valid.ref);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, registry: null, errors };
  }
  return {
    ok: true,
    registry: { definitions, byRef, finalActorBySignal },
    errors: [],
  };
}

/** Load supervisor/v1 definitions from disk paths and enforce single final-actor ownership across all files. */
export function loadSupervisorDefinitionsFromFiles(paths: readonly string[]): {
  readonly ok: boolean;
  readonly registry: SupervisorDefinitionRegistry | null;
  readonly errors: readonly string[];
} {
  const parseErrors: string[] = [];
  const parsed: Array<{ label: string; definition: SupervisorDefinitionV1 }> = [];

  for (const path of paths) {
    const raw = readFileSync(path, 'utf8');
    const result = parseSupervisorDefinitionYaml(raw, path);
    if (result.errors.length > 0 || !result.definition) {
      parseErrors.push(...result.errors);
    } else {
      parsed.push({ label: path, definition: result.definition });
    }
  }

  if (parseErrors.length > 0) {
    return { ok: false, registry: null, errors: parseErrors };
  }
  return buildSupervisorRegistry(parsed);
}
