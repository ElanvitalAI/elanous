// RUNNER-SPLIT-SUBGRAPH (0.4.12 P1 · G5 mechanical split from src/graph-runner/runner.ts):
// Subgraph unit resolution, `$input` / `$node.result` input binding lookup, and recursive
// unit call contract + shape validation extracted with zero behavior change.
import { readFileSync } from 'node:fs';
import { debug } from '../../debug/log.js';
import { assertGraphUnitDepth } from '../../self-implement/graph-unit-flatten.js';
import { createGraphUnitResolver, resolveGraphUnit, UnitNotFoundError, type ResolvedGraphUnit } from '../../self-implement/graph-unit-resolver.js';
import type { GraphTemplateSpec } from '../../self-implement/graph-yaml.js';
import { isSeparateChildRunFanOutNode } from '../map-child-runs.js';
import { shapeGraphUnit } from '../unit-shape.js';

export type ResolvedUnit = ResolvedGraphUnit & { readonly source?: string; readonly shapeHash?: string };
export const resolveUnit = resolveGraphUnit;

export function resolveUnitInputBinding(reference: unknown, outputs: Readonly<Record<string, unknown>>, graphInput?: unknown): unknown {
  if (typeof reference !== 'string') return undefined;
  if (reference === '$input') return graphInput;
  if (reference.startsWith('$input.')) {
    let value: unknown = graphInput;
    for (const key of reference.slice('$input.'.length).split('.')) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor' || value === null || typeof value !== 'object' || !Object.hasOwn(value, key))
        return undefined;
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  }
  const outputId = Object.keys(outputs)
    .filter(id => reference.startsWith(`$${id}.result`) && (reference.length === id.length + 8 || reference[id.length + 8] === '.'))
    .sort((a, b) => b.length - a.length)[0];
  if (outputId) {
    let value: unknown = outputs[outputId];
    for (const key of reference.slice(outputId.length + 2).split('.')) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor' || value === null || typeof value !== 'object' || !Object.hasOwn(value, key))
        return undefined;
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  }
  const match = /^\$([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)$/.exec(reference);
  if (!match) return undefined;
  let value: unknown = outputs[match[1]!];
  for (const key of match[2]!.split('.')) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor' || value === null || typeof value !== 'object' || !Object.hasOwn(value, key))
      return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** A value written in a graph for a unit it calls. A text that begins with `$` and has no space is a reference, and `?` at its end allows it to be
 *  absent. Anything else is the value itself, as it stands: a number, a sentence (also one that ends with `?`), a list, a map. References inside
 *  a list or a map are filled in. `missing` gets the references that led to nothing. */
export function bindUnitInput(written: unknown, outputs: Readonly<Record<string, unknown>>, graphInput: unknown, missing: string[] = []): { readonly value: unknown; readonly optional: boolean } {
  if (typeof written === 'string') {
    if (!/^\$\S+$/.test(written)) return { value: written, optional: false };
    const optional = written.endsWith('?'), value = resolveUnitInputBinding(optional ? written.slice(0, -1) : written, outputs, graphInput);
    if (value === undefined && !optional) missing.push(written);
    return { value, optional };
  }
  const inside = (v: unknown): unknown => bindUnitInput(v, outputs, graphInput, missing).value;
  if (Array.isArray(written)) return { value: written.map(inside), optional: false };
  if (written && typeof written === 'object') return { value: Object.fromEntries(Object.entries(written).map(([k, v]) => [k, inside(v)])), optional: false };
  return { value: written, optional: false };
}

export function validateUnitCalls(graph: GraphTemplateSpec, path: string, ancestors: readonly string[] = [], onMissing?: (call: string) => void): Map<string, ResolvedUnit> {
  return validateUnitCallsWithResolver(graph, path, ancestors, onMissing, createGraphUnitResolver());
}

export function validateUnitCallsWithResolver(graph: GraphTemplateSpec, path: string, ancestors: readonly string[], onMissing: ((call: string) => void) | undefined,
  resolve: typeof resolveGraphUnit, look?: (unit: ResolvedUnit) => void): Map<string, ResolvedUnit> {
  if (ancestors.includes(graph.graphId)) throw new Error(`unit cycle: ${[...ancestors, graph.graphId].join(' -> ')}`);
  assertGraphUnitDepth(graph.graphId, ancestors, 'runner');
  const result = new Map<string, ResolvedUnit>();
  for (const node of graph.nodes) {
    if (node.kind !== 'subgraph' || node.call === undefined) continue;
    let unit: ResolvedUnit;
    try { unit = resolve(node.call!, path); } catch (error) {
      if (error instanceof UnitNotFoundError && onMissing) { onMissing(node.call!); continue; }
      throw error;
    }
    look?.(unit);
    const selectedEntry = node.callEntry ?? unit.template.entryNode;
    if (!(unit.template.unit?.entries ?? [unit.template.entryNode]).includes(selectedEntry)) {
      throw new Error(`unit entry mismatch: ${node.nodeId} -> ${selectedEntry}`);
    }
    const contract = node.contract!;
    const edge = graph.edges.find(e => e.from === node.nodeId);
    if (!unit.template.unit || contract.inputs.length !== unit.template.unit.inputs.length ||
        contract.inputs.some(key => !unit.template.unit!.inputs.includes(key)) ||
        contract.outputs.length !== unit.template.unit.outputs.length ||
        contract.outputs.some(key => !unit.template.unit!.outputs.includes(key)) || edge?.on !== 'outcome' ||
        !edge.map || Object.keys(edge.map).filter(exit => !(node.input && typeof node.input === 'object' && !Array.isArray(node.input)
          && Object.hasOwn(node.input, 'optional') && exit === 'skip')).length !== unit.template.unit.exits.length ||
        (node.input && typeof node.input === 'object' && !Array.isArray(node.input) && Object.hasOwn(node.input, 'optional') && !edge.map.skip) ||
        unit.template.unit.exits.some(exit => !Object.hasOwn(edge.map!, exit))) {
      debug.log('graph.unit', 'contract-mismatch', { graphId: graph.graphId, nodeId: node.nodeId, call: node.call });
      throw new Error(`unit contract mismatch: ${node.nodeId} -> ${node.call}`);
    }
    if (node.shape && unit.definition !== 'component') {
      if (node.callEntry && (node.shape.skip ?? []).includes(node.callEntry))
        throw new Error(`unit shape cannot skip selected entry: ${node.nodeId} -> ${node.callEntry}`);
      const shaped = shapeGraphUnit(unit.source ?? readFileSync(unit.path, 'utf8'), unit.template, node.shape, unit.path);
      unit = { ...unit, template: shaped.template, source: shaped.source, shapeHash: shaped.shapeHash };
    }
    if (isSeparateChildRunFanOutNode(node)) {
      // GRAPH-MAP-CHILD-RUNS: fan_out / map child runs are separate runs, not nested calls under the parent call stack.
      if (unit.template.graphId !== graph.graphId) {
        validateUnitCallsWithResolver(unit.template, unit.path, [], onMissing, resolve, look);
      }
    } else {
      validateUnitCallsWithResolver(unit.template, unit.path, [...ancestors, graph.graphId], onMissing, resolve, look);
    }
    result.set(node.nodeId, unit);
  }
  return result;
}
