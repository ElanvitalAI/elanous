import { randomUUID } from 'node:crypto';
import type { OrganEventStore } from '../work-canvas/organ-event-store.js';
import type { DesktopPromotedOrgan } from './pane-promotion.js';

const PREFIX = 'desktop-panes-';
const TITLE = 'Promoted panes';
const CAPTAIN = 'Captain';

export function promoteDesktopPanes(store: OrganEventStore, terminalIds: readonly string[]): DesktopPromotedOrgan {
  const id = PREFIX + randomUUID();
  const depts = Object.fromEntries(terminalIds.map((pane) => [pane, { label: pane, elan: pane }]));
  // One complete event publishes the membership together. The PTYs and their buffers stay where they are.
  const result = store.append(id, [{
    type: 'organ.formed', title: TITLE, terminalIds, captain: CAPTAIN,
    depts: { captain: { label: CAPTAIN, elan: CAPTAIN, captain: true }, ...depts },
  }]);
  if ('error' in result) throw new Error(result.error);
  if (result.appended !== 1) throw new Error('Promotion was not written');
  return { id, title: TITLE, captain: CAPTAIN, terminalIds };
}

export function listPromotedPaneOrgans(store: OrganEventStore): DesktopPromotedOrgan[] {
  return store.list({ prefix: PREFIX, strict: true }).filter((row) => !row.dissolved).map((row) => {
    const formed = store.all(row.organ)?.find((event) => event.gen === row.gen && event.type === 'organ.formed');
    if (!formed || typeof formed.title !== 'string' || typeof formed.captain !== 'string' ||
      !Array.isArray(formed.terminalIds) || formed.terminalIds.length === 0 ||
      !formed.terminalIds.every((id): id is string => typeof id === 'string')) {
      throw new Error(`Membership unreadable for ${row.organ}`);
    }
    return { id: row.organ, title: formed.title, captain: formed.captain, terminalIds: formed.terminalIds };
  });
}
