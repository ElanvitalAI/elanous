// GRAPH-VOCAB-TERMINAL (0.4.12 P1):
// Declarative terminal alias vocabulary (`vocab:`) loaded from policy YAML and
// optional per-graph declarations — eliminates hardcoded terminal alias strings
// in the graph runner and enforces collision-free, fail-closed alias resolution.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface TerminalVocabPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly rejectUnknownTerminal: boolean;
  readonly caseInsensitiveLookup: boolean;
  readonly terminals: Readonly<Record<string, readonly string[]>>;
}

export interface GraphTerminalVocabDeclaration {
  readonly terminals?: Readonly<Record<string, readonly string[]>>;
}

export interface CompiledTerminalVocab {
  readonly policyId: string;
  readonly cellId: string;
  readonly rejectUnknownTerminal: boolean;
  readonly caseInsensitiveLookup: boolean;
  readonly canonicalClasses: readonly string[];
  readonly aliasToCanonical: ReadonlyMap<
    string,
    { readonly canonical: string; readonly source: 'policy_default' | 'graph_vocab' }
  >;
  readonly canonicalDigest: string;
}

export interface TerminalResolutionOk {
  readonly ok: true;
  readonly input: string;
  readonly canonical: string;
  readonly source: 'policy_default' | 'graph_vocab';
}

export interface TerminalResolutionErr {
  readonly ok: false;
  readonly input: string;
  readonly code: 'empty_terminal_alias' | 'unknown_terminal_alias';
  readonly message: string;
}

export type TerminalResolutionResult = TerminalResolutionOk | TerminalResolutionErr;

export class TerminalVocabCollisionError extends Error {
  readonly code = 'terminal_vocab_collision';
  readonly alias: string;
  readonly existingCanonical: string;
  readonly conflictingCanonical: string;

  constructor(alias: string, existingCanonical: string, conflictingCanonical: string) {
    super(
      `terminal vocab collision: alias '${alias}' maps to both '${existingCanonical}' and '${conflictingCanonical}'`,
    );
    this.name = 'TerminalVocabCollisionError';
    this.alias = alias;
    this.existingCanonical = existingCanonical;
    this.conflictingCanonical = conflictingCanonical;
  }
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/graph-vocab-terminal.yaml',
);

export function loadTerminalVocabPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): TerminalVocabPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<TerminalVocabPolicy> | null;
  if (!raw || typeof raw !== 'object' || !raw.terminals || typeof raw.terminals !== 'object') {
    throw new Error(`graph-vocab-terminal policy invalid at ${policyPath}`);
  }
  const terminals: Record<string, readonly string[]> = {};
  for (const [canonical, aliases] of Object.entries(raw.terminals)) {
    const key = canonical.trim();
    if (!key || !Array.isArray(aliases)) {
      throw new Error(`graph-vocab-terminal invalid class entry '${canonical}'`);
    }
    terminals[key] = aliases
      .filter((a): a is string => typeof a === 'string')
      .map((a) => a.trim())
      .filter(Boolean);
  }
  if (Object.keys(terminals).length === 0) {
    throw new Error(`graph-vocab-terminal policy defines zero terminal classes at ${policyPath}`);
  }
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId: typeof raw.policyId === 'string' ? raw.policyId : 'graph-vocab-terminal',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'GRAPH-VOCAB-TERMINAL',
    rejectUnknownTerminal: raw.rejectUnknownTerminal !== false,
    caseInsensitiveLookup: raw.caseInsensitiveLookup !== false,
    terminals,
  };
}

function normalizeAlias(value: string, caseInsensitive: boolean): string {
  const trimmed = value.trim();
  return caseInsensitive ? trimmed.toLowerCase() : trimmed;
}

/**
 * Compile policy default terminal aliases together with an optional graph-level `vocab:` override.
 * Throws `TerminalVocabCollisionError` fail-closed if any alias maps to two different classes.
 */
export function compileTerminalVocab(
  graphVocab?: GraphTerminalVocabDeclaration,
  basePolicy: TerminalVocabPolicy = loadTerminalVocabPolicy(),
): CompiledTerminalVocab {
  const map = new Map<
    string,
    { readonly canonical: string; readonly source: 'policy_default' | 'graph_vocab' }
  >();
  const classes = new Set<string>();

  const register = (
    canonicalRaw: string,
    aliases: readonly string[],
    source: 'policy_default' | 'graph_vocab',
  ): void => {
    const canonical = canonicalRaw.trim();
    if (!canonical) return;
    classes.add(canonical);

    const allTokens = [canonical, ...aliases];
    for (const token of allTokens) {
      const key = normalizeAlias(token, basePolicy.caseInsensitiveLookup);
      if (!key) continue;
      const existing = map.get(key);
      if (existing && existing.canonical !== canonical) {
        throw new TerminalVocabCollisionError(token, existing.canonical, canonical);
      }
      if (!existing) {
        map.set(key, { canonical, source });
      }
    }
  };

  for (const [canonical, aliases] of Object.entries(basePolicy.terminals)) {
    register(canonical, aliases, 'policy_default');
  }

  if (graphVocab?.terminals) {
    for (const [canonical, aliases] of Object.entries(graphVocab.terminals)) {
      register(canonical, aliases, 'graph_vocab');
    }
  }

  const canonicalClasses = [...classes].sort();
  const sortedEntries = [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const canonicalDigest = createHash('sha256')
    .update(JSON.stringify(sortedEntries))
    .digest('hex');

  return {
    policyId: basePolicy.policyId,
    cellId: basePolicy.cellId,
    rejectUnknownTerminal: basePolicy.rejectUnknownTerminal,
    caseInsensitiveLookup: basePolicy.caseInsensitiveLookup,
    canonicalClasses,
    aliasToCanonical: map,
    canonicalDigest,
  };
}

/**
 * Resolve a terminal alias using the compiled declarative vocabulary (fail-closed on unknown aliases).
 */
export function resolveTerminalAlias(
  rawAlias: string,
  vocab: CompiledTerminalVocab = compileTerminalVocab(),
): TerminalResolutionResult {
  const key = normalizeAlias(rawAlias, vocab.caseInsensitiveLookup);
  if (!key) {
    return {
      ok: false,
      input: rawAlias,
      code: 'empty_terminal_alias',
      message: 'terminal alias must be non-empty',
    };
  }
  const hit = vocab.aliasToCanonical.get(key);
  if (hit) {
    return {
      ok: true,
      input: rawAlias,
      canonical: hit.canonical,
      source: hit.source,
    };
  }
  return {
    ok: false,
    input: rawAlias,
    code: 'unknown_terminal_alias',
    message: `undeclared terminal alias '${rawAlias}' (not present in declarative vocab)`,
  };
}

export function isDeclaredTerminal(
  rawAlias: string,
  vocab: CompiledTerminalVocab = compileTerminalVocab(),
): boolean {
  return resolveTerminalAlias(rawAlias, vocab).ok;
}
