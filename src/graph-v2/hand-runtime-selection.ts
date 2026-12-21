import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/** A graph hand-mission node selects a capability by its hand runtime and verb. */
export interface HandRuntimeSelection {
  readonly runtime: string;
  readonly verb: string;
}

const policyUrl = new URL('../../graphs/policies/hand-runtime-selection.yaml', import.meta.url);
const contractId = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*@[1-9]\d*$/;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

let rows: ReadonlyMap<string, ReadonlyMap<string, string>> | undefined;

function loadRows() {
  const policy = record(parse(readFileSync(policyUrl, 'utf8')));
  const runtimes = record(policy?.runtimes);
  if (policy?.version !== 1 || !runtimes || !Object.keys(runtimes).length) {
    throw new Error('hand-runtime-selection.yaml requires version 1 and runtime rows');
  }
  const parsed = new Map<string, ReadonlyMap<string, string>>();
  for (const [runtime, row] of Object.entries(runtimes)) {
    const verbs = Object.entries(record(row) ?? {});
    if (!verbs.length) throw new Error(`Hand runtime "${runtime}" requires verb bindings`);
    const bindings = new Map<string, string>();
    for (const [verb, handler] of verbs) {
      if (typeof handler !== 'string' || !contractId.test(handler)) {
        throw new Error(`Hand runtime "${runtime}" verb "${verb}" requires a capability contract ID`);
      }
      bindings.set(verb, handler);
    }
    parsed.set(runtime, bindings);
  }
  return parsed;
}

export function resolveHandRuntimeHandler({ runtime, verb }: HandRuntimeSelection): string {
  const verbs = (rows ??= loadRows()).get(runtime);
  if (!verbs) throw new Error(`Unknown hand runtime "${runtime}"`);
  const handler = verbs.get(verb);
  if (!handler) throw new Error(`Hand runtime "${runtime}" does not declare verb "${verb}"`);
  return handler;
}

export function handRuntimeNames(): string[] {
  return [...(rows ??= loadRows()).keys()];
}
