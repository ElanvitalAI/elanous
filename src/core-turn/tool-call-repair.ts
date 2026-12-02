import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface ToolCallRepairPolicy {
  readonly version: number;
  readonly maxAutoRepairDistance: number;
  readonly maxSuggestionDistance: number;
  readonly maxSuggestions: number;
  readonly minFuzzyLength: number;
  readonly editSnippetMaxLines: number;
  readonly editSnippetMinSimilarity: number;
  readonly namespacePrefixes: readonly string[];
  readonly sensitiveExactNames: readonly string[];
  readonly sensitiveKeywords: readonly string[];
}

export type ToolCallRepairOutcome =
  | { readonly kind: 'exact'; readonly name: string }
  | {
      readonly kind: 'repaired';
      readonly originalName: string;
      readonly repairedName: string;
      readonly strategy: 'normalized' | 'fuzzy';
      readonly distance: number;
    }
  | {
      readonly kind: 'blocked-sensitive';
      readonly originalName: string;
      readonly candidates: readonly string[];
      readonly message: string;
    }
  | {
      readonly kind: 'ambiguous';
      readonly originalName: string;
      readonly candidates: readonly string[];
      readonly message: string;
    }
  | {
      readonly kind: 'unknown';
      readonly originalName: string;
      readonly candidates: readonly string[];
      readonly message: string;
    };

export type EditSnippetSuggestion =
  | { readonly found: false }
  | {
      readonly found: true;
      readonly startLine: number;
      readonly endLine: number;
      readonly score: number;
      readonly snippet: string;
    };

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/harness-tool-call-repair.yaml',
);

const MCP_NAMESPACE_RE = /^mcp__[a-z0-9_-]+__/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asPositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`harness-tool-call-repair policy invalid ${field}`);
  }
  return value;
}

function asUnitFloat(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
    throw new Error(`harness-tool-call-repair policy invalid ${field}`);
  }
  return value;
}

function asStringList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`harness-tool-call-repair policy invalid ${field}`);
  }
  return Object.freeze(
    value.map((item) => {
      if (typeof item !== 'string' || !item.trim()) {
        throw new Error(`harness-tool-call-repair policy invalid ${field} entry`);
      }
      return item.trim().toLowerCase();
    }),
  );
}

export function parseToolCallRepairPolicy(raw: unknown): ToolCallRepairPolicy {
  if (!isRecord(raw)) {
    throw new Error('harness-tool-call-repair policy must be an object');
  }
  const version = asPositiveInt(raw.version, 'version');
  const maxAutoRepairDistance = asPositiveInt(raw.max_auto_repair_distance, 'max_auto_repair_distance');
  const maxSuggestionDistance = asPositiveInt(raw.max_suggestion_distance, 'max_suggestion_distance');
  const maxSuggestions = asPositiveInt(raw.max_suggestions, 'max_suggestions');
  const minFuzzyLength = asPositiveInt(raw.min_fuzzy_length, 'min_fuzzy_length');
  const editSnippetMaxLines = asPositiveInt(raw.edit_snippet_max_lines, 'edit_snippet_max_lines');
  const editSnippetMinSimilarity = asUnitFloat(raw.edit_snippet_min_similarity, 'edit_snippet_min_similarity');
  const namespacePrefixes = asStringList(raw.namespace_prefixes, 'namespace_prefixes');
  const sensitiveExactNames = asStringList(raw.sensitive_exact_names, 'sensitive_exact_names');
  const sensitiveKeywords = asStringList(raw.sensitive_keywords, 'sensitive_keywords');

  return Object.freeze({
    version,
    maxAutoRepairDistance,
    maxSuggestionDistance,
    maxSuggestions,
    minFuzzyLength,
    editSnippetMaxLines,
    editSnippetMinSimilarity,
    namespacePrefixes,
    sensitiveExactNames,
    sensitiveKeywords,
  });
}

let cachedPolicy: ToolCallRepairPolicy | undefined;

export function loadToolCallRepairPolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): ToolCallRepairPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseToolCallRepairPolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

export function resolveToolCallRepairPolicyPath(repoRoot: string): string {
  return join(repoRoot, 'graphs/policies/harness-tool-call-repair.yaml');
}

function stripNamespace(raw: string, policy: ToolCallRepairPolicy): string {
  let current = raw.trim();
  const lower = current.toLowerCase();
  for (const prefix of policy.namespacePrefixes) {
    if (lower.startsWith(prefix)) {
      current = current.slice(prefix.length);
      break;
    }
  }
  if (MCP_NAMESPACE_RE.test(current)) {
    current = current.replace(MCP_NAMESPACE_RE, '');
  }
  return current.trim();
}

/** Split CamelCase/snake_case/kebab-case into lowercase alphanumeric tokens. */
export function tokenizeToolName(
  raw: string,
  policy: ToolCallRepairPolicy = loadToolCallRepairPolicy(),
): string[] {
  const stripped = stripNamespace(raw, policy);
  const splitCamel = stripped
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2');
  return splitCamel
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Canonical comparison key ignoring case, `_`/`-`, CamelCase boundaries, and namespace prefixes. */
export function normalizeToolName(
  raw: string,
  policy: ToolCallRepairPolicy = loadToolCallRepairPolicy(),
): string {
  return tokenizeToolName(raw, policy).join('');
}

/** Destructive and credential-bearing tools are NEVER auto-executed via name repair (suggest-only). */
export function isSensitiveToolName(
  toolName: string,
  policy: ToolCallRepairPolicy = loadToolCallRepairPolicy(),
): boolean {
  const tokens = tokenizeToolName(toolName, policy);
  const compact = tokens.join('');
  if (policy.sensitiveExactNames.includes(compact)) return true;
  for (const token of tokens) {
    if (policy.sensitiveKeywords.includes(token)) return true;
  }
  return false;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j]!;
  }
  return prev[b.length]!;
}

function didYouMeanMessage(originalName: string, candidates: readonly string[], extra?: string): string {
  const suffix = extra ? ` (${extra})` : '';
  if (candidates.length === 0) {
    return `Unknown tool "${originalName}"${suffix}.`;
  }
  return `Unknown tool "${originalName}"${suffix}. Did you mean: ${candidates.join(', ')}?`;
}

/** Resolve a missing tool call name against available tool specs.
 *  - Normalizes case, `_`/`-`, CamelCase, and namespace prefixes.
 *  - Auto-repairs ONLY when a unique non-sensitive candidate matches.
 *  - Refuses auto-execution for destructive/credential tools (suggests instead). */
export function resolveToolCallRepair(
  requestedName: string,
  availableTools: readonly string[],
  policy: ToolCallRepairPolicy = loadToolCallRepairPolicy(),
): ToolCallRepairOutcome {
  if (availableTools.includes(requestedName)) {
    return { kind: 'exact', name: requestedName };
  }

  const reqKey = normalizeToolName(requestedName, policy);
  if (!reqKey) {
    return {
      kind: 'unknown',
      originalName: requestedName,
      candidates: [],
      message: didYouMeanMessage(requestedName, []),
    };
  }

  const uniqueTools = [...new Set(availableTools)];
  const entries = uniqueTools.map((tool) => ({
    tool,
    key: normalizeToolName(tool, policy),
  }));

  // 1. Exact normalized match (case, _/-, CamelCase, namespace prefix)
  const normalizedMatches = entries.filter((e) => e.key === reqKey).map((e) => e.tool);
  if (normalizedMatches.length === 1) {
    const match = normalizedMatches[0]!;
    if (isSensitiveToolName(match, policy)) {
      return {
        kind: 'blocked-sensitive',
        originalName: requestedName,
        candidates: [match],
        message: didYouMeanMessage(
          requestedName,
          [match],
          'auto-repair disabled for destructive or credential tools',
        ),
      };
    }
    return {
      kind: 'repaired',
      originalName: requestedName,
      repairedName: match,
      strategy: 'normalized',
      distance: 0,
    };
  }
  if (normalizedMatches.length > 1) {
    const top = normalizedMatches.slice(0, policy.maxSuggestions);
    return {
      kind: 'ambiguous',
      originalName: requestedName,
      candidates: top,
      message: didYouMeanMessage(requestedName, top),
    };
  }

  // 2. Bounded edit-distance match
  const scored = entries
    .map((e) => ({ tool: e.tool, distance: levenshtein(reqKey, e.key) }))
    .sort((a, b) => a.distance - b.distance || a.tool.localeCompare(b.tool));

  const best = scored[0];
  if (!best) {
    return {
      kind: 'unknown',
      originalName: requestedName,
      candidates: [],
      message: didYouMeanMessage(requestedName, []),
    };
  }

  const tiedBest = scored.filter((s) => s.distance === best.distance).map((s) => s.tool);
  const canAutoFuzzy =
    reqKey.length >= policy.minFuzzyLength
    && best.distance <= policy.maxAutoRepairDistance
    && tiedBest.length === 1;

  if (canAutoFuzzy) {
    const match = tiedBest[0]!;
    if (isSensitiveToolName(match, policy)) {
      return {
        kind: 'blocked-sensitive',
        originalName: requestedName,
        candidates: [match],
        message: didYouMeanMessage(
          requestedName,
          [match],
          'auto-repair disabled for destructive or credential tools',
        ),
      };
    }
    return {
      kind: 'repaired',
      originalName: requestedName,
      repairedName: match,
      strategy: 'fuzzy',
      distance: best.distance,
    };
  }

  const suggestions = scored
    .filter((s) => s.distance <= policy.maxSuggestionDistance)
    .slice(0, policy.maxSuggestions)
    .map((s) => s.tool);

  if (tiedBest.length > 1 && best.distance <= policy.maxAutoRepairDistance) {
    return {
      kind: 'ambiguous',
      originalName: requestedName,
      candidates: suggestions,
      message: didYouMeanMessage(requestedName, suggestions),
    };
  }

  return {
    kind: 'unknown',
    originalName: requestedName,
    candidates: suggestions,
    message: didYouMeanMessage(requestedName, suggestions),
  };
}

function lineSimilarity(a: string, b: string): number {
  const na = a.trim().replace(/\s+/g, ' ');
  const nb = b.trim().replace(/\s+/g, ' ');
  if (!na && !nb) return 1;
  const maxLen = Math.max(na.length, nb.length);
  if (maxLen === 0) return 0;
  return 1 - levenshtein(na, nb) / maxLen;
}

/** Suggest the closest line window when an edit tool's `old_string` fails to match (suggestion-only; never executes an edit). */
export function suggestClosestEditSnippet(
  fileContent: string,
  oldString: string,
  policy: ToolCallRepairPolicy = loadToolCallRepairPolicy(),
): EditSnippetSuggestion {
  const needleLines = oldString.replace(/\r\n/g, '\n').split('\n');
  if (needleLines.length === 0 || !oldString.trim()) return { found: false };
  const fileLines = fileContent.replace(/\r\n/g, '\n').split('\n');
  if (fileLines.length === 0) return { found: false };

  const winSize = Math.min(needleLines.length, fileLines.length, policy.editSnippetMaxLines);
  let bestScore = -1;
  let bestStart = 0;

  for (let start = 0; start <= fileLines.length - winSize; start++) {
    let sum = 0;
    for (let k = 0; k < winSize; k++) {
      sum += lineSimilarity(fileLines[start + k]!, needleLines[k]!);
    }
    const avg = sum / winSize;
    if (avg > bestScore) {
      bestScore = avg;
      bestStart = start;
    }
  }

  if (bestScore < policy.editSnippetMinSimilarity) {
    return { found: false };
  }

  return {
    found: true,
    startLine: bestStart + 1,
    endLine: bestStart + winSize,
    score: Number(bestScore.toFixed(3)),
    snippet: fileLines.slice(bestStart, bestStart + winSize).join('\n'),
  };
}
