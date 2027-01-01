import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-DRAG-SELECT', title: 'Box selection sets the chat range',
  async run(ctx) {
    const { runSelectionHarness } = await import('../../../../apps/pwa/src/components/editor/drag-select-sim-harness.js');
    const result = await runSelectionHarness();
    ctx.recorder.event('selection', result);
    if (JSON.stringify(result.selected) !== JSON.stringify(['inside-a', 'inside-b'])) return { ok: false, reason: 'selection does not match box', diff: JSON.stringify(result) };
    if (!result.chip.includes('inside-a, inside-b') || result.chip.includes('outside')) return { ok: false, reason: 'chat range does not match selection', diff: JSON.stringify(result) };
    if (result.before !== result.after) return { ok: false, reason: 'selection changed graph nodes', diff: JSON.stringify(result) };
    const ids = (graph: typeof result.initial) => graph.nodes.map(node => node.id);
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const failure = (reason: string) => ({ ok: false as const, reason, diff: JSON.stringify(result) });
    if (!same(ids(result.copied), ['inside-a', 'inside-b', 'outside', 'inside-a-copy', 'inside-b-copy'])) return failure('copy did not copy both selected nodes');
    if (!same(result.grouped.nodes.map(node => node.extra?.group ?? null), ['Unit', 'Unit', null])) return failure('group did not group both selected nodes');
    if (!same(ids(result.deleted), ['outside'])) return failure('delete did not remove both selected nodes');
    const moved = result.moved.nodes;
    if (Math.abs(moved[0]!.x - 70) > 1 || Math.abs(moved[0]!.y - 65) > 1 || Math.abs(moved[1]!.x - 70) > 1 || Math.abs(moved[1]!.y - 207) > 1) return failure('drag did not move both selected nodes');
    if (![result.moveUndone, result.copyUndone, result.groupUndone, result.deleteUndone].every(graph => same(graph, result.initial))) return failure('one undo did not restore the graph');
    if (![result.moved, result.copied, result.grouped, result.deleted].every(graph => same(graph.nodes.find(node => node.id === 'outside'), result.initial.nodes[2]))) return failure('an outside node changed');
    return { ok: true };
  },
}];
