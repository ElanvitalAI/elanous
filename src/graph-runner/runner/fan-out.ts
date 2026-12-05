// RUNNER-SPLIT-FANOUT (0.4.12 P1 · G5 mechanical split from src/graph-runner/runner.ts):
// Static map item binding (`bindGraphV2StaticMapItemWithInput`, `bindGraphV2StaticMapItem`)
// and fan-out branch failure diagnostics extracted with zero behavior change.
import { evaluateGraphV2MapWhere, validateGraphV2MapWhere } from '../../graph-v2/map-where.js';
import { lastJsonObject } from '../runner-primitives.js';
import type { GraphRunState } from '../runner-types.js';

export function bindGraphV2StaticMapItemWithInput(
  nodeInput: unknown,
  outputs: Readonly<Record<string, unknown>>,
  graphInput?: unknown,
): { readonly nodeInput: unknown; readonly skipped?: { readonly index: number; readonly count: number; readonly filteredOut?: true } } {
  if (!nodeInput || typeof nodeInput !== 'object' || Array.isArray(nodeInput)) return { nodeInput };
  const input = nodeInput as Record<string, unknown>;
  const mapItem = input.__graphV2MapItem;
  if (!mapItem || typeof mapItem !== 'object' || Array.isArray(mapItem)) return { nodeInput };
  const declaration = mapItem as Record<string, unknown>;
  const match = typeof declaration.over === 'string'
    ? /^\$([A-Za-z0-9][A-Za-z0-9._-]*)\.result\.items$/.exec(declaration.over) : null;
  const index = declaration.index;
  const maxParallel = declaration.maxParallel;
  const as = declaration.as;
  if (!match || !Number.isSafeInteger(index) || (index as number) < 0 || !Number.isSafeInteger(maxParallel)
    || (maxParallel as number) < 2 || typeof as !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(as)) // 출처: src/graph-runner/runner.ts mechanical split
    throw new Error('invalid lowered static-map item metadata');
  const where = declaration.where === undefined ? undefined : validateGraphV2MapWhere(declaration.where, as);
  if (declaration.where !== undefined && !where) throw new Error('invalid lowered static-map where metadata');
  const rawOutput = outputs[match[1]!];
  const source = typeof rawOutput === 'string' ? lastJsonObject(rawOutput) : rawOutput;
  const result = source && typeof source === 'object' && !Array.isArray(source) ? (source as Record<string, unknown>).result : undefined;
  const items = result && typeof result === 'object' && !Array.isArray(result) ? (result as Record<string, unknown>).items : undefined;
  if (!Array.isArray(items)) throw new Error(`static-map source has no result.items array: ${match[1]}`);
  if (items.length > (maxParallel as number))
    throw new Error(`static-map input has ${items.length} items but this static branches+join graph is bounded to ${maxParallel}`);
  if ((index as number) >= items.length) return { nodeInput, skipped: { index: index as number, count: items.length } };
  const currentItem = items[index as number];
  if (where && !evaluateGraphV2MapWhere(where, { alias: as, item: currentItem, index: index as number, graphInput, outputs })) {
    return { nodeInput, skipped: { index: index as number, count: items.length, filteredOut: true } };
  }
  const { __graphV2MapItem: _metadata, ...declaredInput } = input;
  return { nodeInput: { ...declaredInput, [as]: structuredClone(currentItem), mapIndex: index, mapCount: items.length } };
}

export function bindGraphV2StaticMapItem(
  nodeInput: unknown,
  outputs: Readonly<Record<string, unknown>>,
): { readonly nodeInput: unknown; readonly skipped?: { readonly index: number; readonly count: number; readonly filteredOut?: true } } {
  return bindGraphV2StaticMapItemWithInput(nodeInput, outputs);
}

export function fanOutFailureDiagnostics(fanout: NonNullable<GraphRunState['fanOuts']>[string]) {
  return Object.entries(fanout.branches).flatMap(([nodeId, branch]) => {
    if (branch.status !== 'failed') return [];
    const renderedOutput = typeof branch.output === 'string' ? branch.output
      : branch.output === undefined ? '' : JSON.stringify(branch.output) ?? String(branch.output);
    const outputFirstLine = renderedOutput.split(/\r?\n/, 1)[0];
    return [{ nodeId, runId: branch.runId, ...(branch.error ? { error: branch.error } : {}),
      outputFirstLine: outputFirstLine || null }];
  });
}
