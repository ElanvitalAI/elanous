import type { ButlerPorts } from '../../judge-butler/body.js';
import { BUTLER_SEAT } from '../../judge-butler/memory.js';
import { listChecklist, setItemIfSnapshot, type ChecklistItem } from '../../release-loop/checklist.js';
import { refuseCopiedRowsAt } from '../goal-contract/copied-rows.js';

/** One board snapshot per tick. Only the written row advances, from the guarded writer's
 * committed result. A rejected snapshot never updates the index. */
export function tickChecklist(version: string, load = listChecklist, write = setItemIfSnapshot) {
  const items = load(version).items;
  const byId = new Map(items.map(i => [i.id, i]));
  let hits = 0;
  function refresh(id: string, result: Pick<ReturnType<typeof write>, 'items'>) {
    const item = result.items.find(i => i.id === id);
    if (item) byId.set(id, item);
    else byId.delete(id);
  }
  const sign: ButlerPorts['sign'] = (id, evidence, expected, attribution, commit) => {
    // The whole board is asked inside the write: another cell may have taken this cell's row since the tick read it.
    commit(() => refresh(id, write(version, id, { status: 'green', evidence }, BUTLER_SEAT, expected as Parameters<typeof write>[4], attribution, board => refuseCopiedRowsAt(id, board))));
  };
  const append: NonNullable<ButlerPorts['simLinks']>['append'] = (cell, line) => {
    refresh(cell.id, write(version, cell.id, { evidence: `${cell.evidence}\n${line}` }, BUTLER_SEAT,
      { title: cell.title ?? '', status: cell.status as ChecklistItem['status'], evidence: cell.evidence, doneCriterion: cell.doneCriterion }));
  };
  return { items, byId, sign, append, refresh, get hits() { return hits; },
    reader(project: (item: ChecklistItem) => NonNullable<ReturnType<ButlerPorts['readCell']>>): ButlerPorts['readCell'] {
      return id => {
        const item = byId.get(id);
        if (!item) return null;
        hits++;
        return project(item);
      };
    },
  };
}
