import { expect, test } from 'bun:test';
import { makeUmlLibrary } from './uml-library';

// The converter is the editor boundary; inspect exactly what is sent to it.
test('UML presets send six distinct relations and a grouped class to the converter', () => {
  const items = makeUmlLibrary(((elements: unknown) => elements) as never);
  expect(items.map((item) => item.name)).toEqual(['Class', 'Use case', 'State', 'Decision', 'Association', 'Directed association', 'Dependency', 'Generalization', 'Aggregation', 'Composition']);
  const parts = items[0]!.elements;
  expect(parts.map((part) => part.type)).toEqual(['rectangle', 'line', 'line', 'text', 'text', 'text']);
  expect(new Set(parts.flatMap((part) => part.groupIds)).size).toBe(1);
  expect(items.slice(4).map(({ elements }) => {
    const arrow = elements[0]!;
    if (arrow.type !== 'arrow') throw new Error('not an arrow');
    return [arrow.strokeStyle, arrow.startArrowhead, arrow.endArrowhead];
  })).toEqual([
    ['solid', null, null], ['solid', null, 'arrow'], ['dashed', null, 'arrow'],
    ['solid', null, 'triangle_outline'], ['solid', 'diamond_outline', null], ['solid', 'diamond', null],
  ]);
  expect(makeUmlLibrary(((elements: unknown) => elements) as never)[0]!.elements[0]!.groupIds).not.toEqual(parts[0]!.groupIds);
});
