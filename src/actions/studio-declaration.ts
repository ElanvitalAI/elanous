// The first supported studio graph is deliberately small: a single built-in status part.
// Unknown graphs are refused, not guessed harmless. No studio-provided code is executed.
import type { Action } from './list.js';

export function studioActions(value: unknown, studioId: string, studioName: string, prefix: string, studioNameKo?: string): Action[] {
  if (!Array.isArray(value)) throw new Error('actions: expected a list');
  const seen = new Set<string>();
  return value.map((item, index) => {
    const where = `actions[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`${where}: expected an object`);
    const row = item as Record<string, unknown>;
    if (Object.keys(row).some(k => !['id', 'title', 'kind', 'graph'].includes(k))) throw new Error(`${where}: unknown field`);
    if (typeof row.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(row.id) || seen.has(row.id)) throw new Error(`${where}.id: invalid or duplicate`);
    seen.add(row.id);
    const title = row.title as Record<string, unknown> | null;
    if (!title || typeof title !== 'object' || Array.isArray(title) || Object.keys(title).some(k => !['ko', 'en'].includes(k)) || typeof title.en !== 'string' || !title.en.trim() || typeof title.ko !== 'string' || !title.ko.trim()) throw new Error(`${where}.title: expected ko and en`);
    const graph = row.graph as Record<string, unknown> | null;
    if (!graph || typeof graph !== 'object' || Array.isArray(graph) || Object.keys(graph).some(k => k !== 'nodes') || !Array.isArray(graph.nodes) || graph.nodes.length !== 1) throw new Error(`${where}.graph: expected one status part`);
    const part = graph.nodes[0] as Record<string, unknown> | null;
    if (!part || typeof part !== 'object' || Array.isArray(part) || typeof part.id !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(part.id)) throw new Error(`${where}.graph: invalid part`);
    if (part.kind !== 'status' || row.kind !== 'look' || Object.keys(part).some(k => k !== 'id' && k !== 'kind')) throw new Error(`${where}.graph part ${part.id}: unsupported part or kind`);
    return { id: `${prefix}:${studioId}:${row.id}`, title: { ko: title.ko.trim(), en: title.en.trim() }, kind: 'look' as const, run: { do: 'status' as const }, from: studioName, fromKo: studioNameKo ?? studioName };
  });
}
