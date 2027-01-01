// UML library items are built from Excalidraw skeletons and converted by the
// editor's own converter. The caller supplies it after loading Excalidraw.
import type { Lib } from '../../../lib/design/excalidraw-package';

type Skeleton = NonNullable<Parameters<Lib['convertToExcalidrawElements']>[0]>[number];
type Converter = Lib['convertToExcalidrawElements'];

const base = { strokeColor: '#1e1e1e', backgroundColor: 'transparent', roughness: 0 } as const;
const classParts = (group: string[]): Skeleton[] => [
  { ...base, type: 'rectangle', x: 0, y: 0, width: 240, height: 150, groupIds: group },
  { ...base, type: 'line', x: 0, y: 50, points: [[0, 0], [240, 0]], groupIds: group },
  { ...base, type: 'line', x: 0, y: 100, points: [[0, 0], [240, 0]], groupIds: group },
  { ...base, type: 'text', x: 12, y: 12, text: 'Class', fontSize: 20, groupIds: group },
  { ...base, type: 'text', x: 12, y: 62, text: '+ attribute', fontSize: 20, groupIds: group },
  { ...base, type: 'text', x: 12, y: 112, text: '+ operation()', fontSize: 20, groupIds: group },
];

const arrows = [
  ['Association', 'solid', null, null],
  ['Directed association', 'solid', null, 'arrow'],
  ['Dependency', 'dashed', null, 'arrow'],
  ['Generalization', 'solid', null, 'triangle_outline'],
  ['Aggregation', 'solid', 'diamond_outline', null],
  ['Composition', 'solid', 'diamond', null],
] as const;

/** Each invocation converts fresh skeletons, so separate insertions do not share element IDs. */
export function makeUmlLibrary(convert: Converter) {
  const item = (name: string, elements: Skeleton[]) => ({
    id: `uml-${name.toLowerCase().replaceAll(' ', '-')}`,
    status: 'published' as const,
    name,
    created: 0,
    elements: convert(elements, { regenerateIds: true }),
  });
  return [
    item('Class', classParts([crypto.randomUUID()])),
    item('Use case', [{ ...base, type: 'ellipse', x: 0, y: 0, width: 180, height: 80 }]),
    item('State', [{ ...base, type: 'rectangle', x: 0, y: 0, width: 180, height: 80, roundness: { type: 3 } }]),
    item('Decision', [{ ...base, type: 'diamond', x: 0, y: 0, width: 100, height: 100 }]),
    ...arrows.map(([name, strokeStyle, startArrowhead, endArrowhead]) => item(name, [{
      ...base, type: 'arrow', x: 0, y: 0, points: [[0, 0], [180, 0]], strokeStyle, startArrowhead, endArrowhead,
    }])),
  ];
}
