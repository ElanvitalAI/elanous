import { bindGraphV2NodeInput } from './input-bindings.js';
import { evaluateGraphV2MapWhere, stringifyGraphDataScalar, validateGraphV2MapWhere } from './map-where.js';
import type { InProcessHandlerResult } from '../graph-runner/in-process-registry.js';

export type GraphV2DataObserveMode = 'set' | 'template' | 'filter';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Identify whether a Graph v2 `observe` node carries a lowered pure-data transform (`set`, `template`, or `filter`). */
export function graphV2DataObserveMode(nodeInput: unknown): GraphV2DataObserveMode | undefined {
  if (!isRecord(nodeInput)) return undefined;
  const map = isRecord(nodeInput.map) ? nodeInput.map : undefined;
  if (map && typeof map.as === 'string' && map.where !== undefined && validateGraphV2MapWhere(map.where, map.as)) {
    return 'filter';
  }
  if (isRecord(nodeInput.fields)) return 'set';
  if (typeof nodeInput.template === 'string' || Array.isArray(nodeInput.template)) return 'template';
  return undefined;
}

/** Join bound literal/reference parts into a string (unescaping leading `\$` literals). */
export function renderGraphDataParts(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map(part => {
      if (isRecord(part) && typeof part.escapedDollar === 'string' && part.escapedDollar.startsWith('\\$')) {
        return part.escapedDollar.slice(1);
      }
      return stringifyGraphDataScalar(part);
    }).join('');
  }
  if (isRecord(value) && typeof value.escapedDollar === 'string' && value.escapedDollar.startsWith('\\$')) {
    return value.escapedDollar.slice(1);
  }
  return stringifyGraphDataScalar(value);
}

/** Match workflow `resolveIterationItems` semantics for JSON-or-newline string inputs while preserving arrays. */
export function resolveGraphDataItems(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch { /* fall through to newline splitting */ }
  }
  return trimmed.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0);
}

/** Execute a Graph v2 pure-data `observe` node using bound inputs and two-term `map.where` (zero expression engine). */
export function executeGraphV2DataObserve(
  mode: GraphV2DataObserveMode,
  rawNodeInput: unknown,
  boundNodeInput: unknown,
  graphInput: unknown,
  outputs: Readonly<Record<string, unknown>>,
): InProcessHandlerResult {
  if (mode === 'set') {
    const input = isRecord(boundNodeInput) ? boundNodeInput : {};
    const fields = isRecord(input.fields) ? input.fields : {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(fields)) {
      result[key] = renderGraphDataParts(value);
    }
    return { ok: true, outcome: 'done', result };
  }
  if (mode === 'template') {
    const input = isRecord(boundNodeInput) ? boundNodeInput : {};
    return { ok: true, outcome: 'done', result: renderGraphDataParts(input.template) };
  }
  const raw = isRecord(rawNodeInput) ? rawNodeInput : {};
  const map = isRecord(raw.map) ? raw.map : undefined;
  const alias = typeof map?.as === 'string' ? map.as : '';
  const where = map ? validateGraphV2MapWhere(map.where, alias) : undefined;
  if (!map || !where) {
    return { ok: false, outcome: 'failed', error: 'invalid map.where filter payload' };
  }
  const resolvedOver = typeof map.over === 'string' && map.over.startsWith('$')
    ? bindGraphV2NodeInput(map.over, graphInput, outputs)
    : map.over;
  const items = resolveGraphDataItems(resolvedOver);
  const kept: unknown[] = [];
  for (let index = 0; index < items.length; index++) {
    if (evaluateGraphV2MapWhere(where, { alias, item: items[index], index, graphInput, outputs })) {
      kept.push(items[index]);
    }
  }
  return { ok: true, outcome: 'done', result: kept };
}
