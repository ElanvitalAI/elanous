import type { SeatConfig, WorkspaceConfig } from './workspace-config.js';

export type WorkspaceSnapshot = {
  remote?: {
    hosts: { name: string; reach: string }[];
    panes: { host: string; pane: string; seat?: string | null; state?: string }[];
  };
  hqCoordinatorSeat?: string;
  workspaces: { id: string; name: string; coordinatorSeat?: string }[];
  tabs: { id: string; workspaceId: string; label: string; master?: boolean }[];
  panes: { tab: string; pane?: string; title: string; seat?: string | null; state?: string }[];
};

/**
 * Compute minimal `{ id, before }` reorder steps so that the relative order of `desired` items
 * inside `actual` matches `desired`, leaving any unlisted items in `actual` untouched.
 */
export function computeReorderSteps(
  desired: readonly string[],
  actual: readonly string[],
): Array<{ readonly id: string; readonly before: string }> {
  const uniqueDesired = [...new Set(desired)];
  const present = uniqueDesired.filter(id => actual.includes(id));
  if (present.length < 2) return [];
  const order = [...actual];
  const steps: Array<{ readonly id: string; readonly before: string }> = [];
  for (let i = present.length - 2; i >= 0; i--) {
    const id = present[i]!;
    const before = present[i + 1]!;
    const idPos = order.indexOf(id);
    const beforePos = order.indexOf(before);
    if (idPos < beforePos) continue;
    steps.push({ id, before });
    order.splice(idPos, 1);
    const newBeforePos = order.indexOf(before);
    order.splice(newBeforePos, 0, id);
  }
  return steps;
}

/** Read-only review plan for `els up` (PR2A open/coordinator + PR2B move-tab, rename, reorder). Ambiguous titles are never adopted. */
export function workspacePlan(config: WorkspaceConfig, current: WorkspaceSnapshot): string[] {
  const lines: string[] = [];
  const claimed = new Set<string>();
  const tabTargetSpace = new Map<string, string>();
  const tabTargetTitle = new Map<string, string>();
  const createdSpaces: string[] = [];
  const existingSpaceNames = new Set(current.workspaces.map(w => w.name));

  if (config.hq?.coordinator) {
    if (current.hqCoordinatorSeat && current.hqCoordinatorSeat !== config.hq.coordinator)
      lines.push(`! HQ coordinator already assigned to ${current.hqCoordinatorSeat}; cannot assign ${config.hq.coordinator}`);
    else if (!current.hqCoordinatorSeat) lines.push(`* HQ coordinator = ${config.hq.coordinator}`);
  }

  for (const [space, spec] of Object.entries(config.spaces)) {
    const ws = current.workspaces.find(w => w.name === space);
    const hasMissingSeat = spec.seats.some(id => config.seats[id]?.host === 'local' && config.seats[id]?.tab !== false && current.panes.filter(p => p.seat === id).length === 0);
    const spaceWillExist = Boolean(ws || hasMissingSeat);
    if (!ws && hasMissingSeat) createdSpaces.push(space);

    const desiredTabIds: string[] = [];
    const openedTabTokens: string[] = [];
    const tabSeatLabel = new Map<string, string>();

    for (const id of spec.seats) {
      const seat = config.seats[id]!;
      const matches = current.panes.filter(p => p.seat === id);
      if (seat.host !== 'local') {
        if (seat.tab === false) {
          lines.push(`= ${id} role only (tab: false) — no tab`);
          continue;
        }
        const remote = current.remote?.panes.filter(p => p.seat === id) ?? [];
        if (!seat.remote.allowed) lines.push(`! ${id}: remote host ${seat.host} requires remote.allowed: true`);
        else if (!current.remote) lines.push(`! ${id}: remote federation transport not configured for host ${seat.host}`);
        else if (!current.remote.hosts.some(h => h.name === seat.host && h.reach === 'up')) lines.push(`! ${id}: remote host ${seat.host} is unavailable`);
        else if (matches.length || remote.length > 1 || remote.some(p => p.host !== seat.host || p.state === 'exited')) {
          lines.push(`! ${id}: resolve the existing seat before opening on ${seat.host}`);
        } else if (remote.length) lines.push(`= ok ${id} on ${seat.host} (${remote[0]!.pane})`);
        else lines.push(openLine(id, space, seat));
        continue;
      }
      if (matches.length > 1) {
        lines.push(`! duplicate seat ${id}: ${matches.map(p => p.tab).join(', ')} — close one`);
        matches.forEach(p => claimed.add(p.pane ?? p.tab));
        continue;
      }
      const found = matches[0];
      if (!found && seat.tab === false) {
        lines.push(`= ${id} role only (tab: false) — no tab`);
        continue;
      }
      if (!found) {
        lines.push(openLine(id, space, seat));
        if (seat.title !== id) lines.push(`~ rename ${id} (new tab): ${id} -> ${seat.title}`);
        const token = `new:${id}`;
        desiredTabIds.push(token);
        openedTabTokens.push(token);
        tabSeatLabel.set(token, id);
        continue;
      }
      claimed.add(found.pane ?? found.tab);
      if (found.state === 'exited') {
        lines.push(`! seat ${id} has exited — resolve its tab before continuing`);
        continue;
      }
      const tab = current.tabs.find(t => t.id === found.tab);
      const prevSpace = tabTargetSpace.get(found.tab);
      if (prevSpace && prevSpace !== space) {
        lines.push(`! tab ${found.tab} holds seats for multiple spaces (${prevSpace}, ${space}) — split before moving`);
        continue;
      }
      tabTargetSpace.set(found.tab, space);
      const prevTitle = tabTargetTitle.get(found.tab);
      if (prevTitle && prevTitle !== seat.title) {
        lines.push(`! tab ${found.tab} has conflicting declared titles (${prevTitle}, ${seat.title})`);
        continue;
      }
      tabTargetTitle.set(found.tab, seat.title);

      const needsMove = !ws || tab?.workspaceId !== ws.id;
      const currentLabel = tab?.label ?? found.title;
      const needsRename = currentLabel !== seat.title;
      if (needsMove) {
        if (!spaceWillExist) {
          lines.push(`! space ${space} does not exist — cannot move ${id}`);
          continue;
        }
        lines.push(`> move ${id} (${found.tab}) -> ${space}`);
      }
      if (needsRename) lines.push(`~ rename ${id} (${found.tab}): ${currentLabel} -> ${seat.title}`);
      if (!needsMove && !needsRename) lines.push(`= ok ${id} in ${space}`);

      desiredTabIds.push(found.tab);
      if (!tabSeatLabel.has(found.tab)) tabSeatLabel.set(found.tab, id);
    }

    // Predict post-open/post-move tab order in this space: existing tabs (already here or moved here) keep their
    // current journal order (`moveTab` preserves index), and newly opened seats append in declaration order.
    const movedOrHere = new Set(desiredTabIds.filter(id => !id.startsWith('new:')));
    const simulatedActualTabs = [
      ...current.tabs.filter(t => (ws && t.workspaceId === ws.id) || movedOrHere.has(t.id)).map(t => t.id),
      ...openedTabTokens,
    ];
    for (const step of computeReorderSteps(desiredTabIds, simulatedActualTabs)) {
      lines.push(`^ reorder tab ${tabSeatLabel.get(step.id) ?? step.id} before ${tabSeatLabel.get(step.before) ?? step.before} in ${space}`);
    }

    if (spec.coordinator && ws?.coordinatorSeat !== spec.coordinator) lines.push(`* coordinator ${space} = ${spec.coordinator}`);
  }

  // Predict post-open workspace order: existing workspaces keep current order, newly created spaces append in declaration order.
  const declaredSpacesWillExist = Object.keys(config.spaces).filter(space => existingSpaceNames.has(space) || createdSpaces.includes(space));
  const simulatedWorkspaces = [...current.workspaces.map(w => w.name), ...createdSpaces];
  for (const step of computeReorderSteps(declaredSpacesWillExist, simulatedWorkspaces)) {
    lines.push(`^ reorder space ${step.id} before ${step.before}`);
  }

  for (const p of current.panes) if (!claimed.has(p.pane ?? p.tab)) lines.push(`? unlisted ${p.title} (${p.pane ?? p.tab}) — left open`);
  return lines;
}

function openLine(id: string, space: string, seat: SeatConfig): string {
  const details = [seat.runtime, seat.host];
  if (seat.provider) details.push(`provider=${seat.provider}`);
  if (seat.model) details.push(`model=${seat.model}`);
  if (seat.profile) details.push(`profile=${seat.profile}`);
  if (seat.title && seat.title !== id) details.push(`title=${seat.title}`);
  return `+ open seat ${id} in space ${space} (${details.join(' · ')})`;
}
