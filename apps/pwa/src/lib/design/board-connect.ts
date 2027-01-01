import { applyDrawingOps } from '../../../../../src/design/docs/excalidraw-ops';
import { isSticky } from './board-sticky';
import type { Thing } from './excalidraw-file';

/** Make one ordinary bound Excalidraw arrow between two existing board notes. */
export function connectNotes(elements: readonly Thing[], from: string, to: string): readonly Thing[] {
  if (from === to || !elements.some(one => one.id === from && isSticky(one)) || !elements.some(one => one.id === to && isSticky(one))) throw new Error('missing-note');
  const result = applyDrawingOps(elements, [{ op: 'add-arrow', id: 'connector', from, to }]);
  if (result.refused.length || result.made.length !== 1) throw new Error('could-not-connect');
  return result.elements;
}
