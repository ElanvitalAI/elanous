import type { WorkspaceConfig } from './workspace-config.js';
import { computeReorderSteps, workspacePlan, type WorkspaceSnapshot } from './workspace-plan.js';
import type { ElsResult } from './core.js';
import type { ElsRequest } from './protocol.js';

type Snapshot = WorkspaceSnapshot;
type Deps = {
  request: (request: ElsRequest) => Promise<ElsResult>;
  open: (id: string, space: string) => Promise<ElsResult>;
  confirm: (question: string) => Promise<'approve' | 'deny' | 'timeout'>;
  print: (text: string) => void;
};

/** The displayed plan is the approval boundary; all writes use the existing server doors. */
export async function workspaceUp(config: WorkspaceConfig, deps: Deps): Promise<ElsResult> {
  const list = async (): Promise<Snapshot> => {
    const result = await deps.request({ op: 'ls' });
    if (result.exitCode) throw new Error(result.message);
    const state = JSON.parse(result.message) as Snapshot;
    if (!Array.isArray(state.workspaces) || !Array.isArray(state.tabs) || !Array.isArray(state.panes)) throw new Error('invalid server list');
    return state;
  };
  try {
    const before = await list();
    const plan = workspacePlan(config, before);
    deps.print(`Plan:\n${plan.map(line => `  ${line}`).join('\n')}\n`);
    if (await deps.confirm('Continue? [y/N] ') !== 'approve') return { exitCode: 1, message: 'els up: cancelled or confirmation unavailable; no changes' };
    const current = await list();
    if (JSON.stringify(workspacePlan(config, current)) !== JSON.stringify(plan)) return { exitCode: 1, message: 'els up: state changed; rerun to review the new plan' };
    if (plan.some(line => line.startsWith('!'))) return { exitCode: 1, message: 'els up: resolve seat problems in the plan first (duplicate or exited); no changes' };

    for (const [space, spec] of Object.entries(config.spaces)) {
      // 1. Open missing declared seats for this space first so the workspace exists before moves/renames/reorders.
      for (const id of spec.seats) {
        const seat = config.seats[id]!;
        const matches = current.panes.filter(p => p.seat === id);
        if (matches.length) continue;
        if (seat.tab === false) continue; // FEDERATION-DYNAMIC-HANDS: a role declaration (duty seat) has no tab
        if (seat.host !== 'local' || (seat.runtime !== 'eln' && (seat.model || seat.provider)) || seat.profile) {
          return { exitCode: 1, message: `els up: ${id}: remote host, non-eln model and profile are not supported by els seat; stopped` };
        }
        const opened = await deps.open(id, space);
        if (opened.exitCode) return { exitCode: opened.exitCode, message: `els up: ${id}: ${opened.message}; stopped (earlier changes remain)` };
        const outcome = JSON.parse(opened.message) as { existing?: boolean };
        if (outcome.existing) return { exitCode: 1, message: `els up: ${id} appeared after review; rerun to review its location (earlier changes remain)` };
        deps.print(`opened ${id} in ${space}\n`);
      }

      // Workspace is created by opening its first seat; do not manufacture shell panes.
      let after = await list();
      const ws = after.workspaces.find(w => w.name === space);
      if (!ws) return { exitCode: 1, message: `els up: workspace ${space} does not exist; tabs are not moved (earlier changes remain)` };

      // 2. Cross-space move (CX-5 #39738 move-tab) & tab rename (CX-6 rename kind=tab) for declared seats in this space.
      let mutatedTabs = false;
      for (const id of spec.seats) {
        const seat = config.seats[id]!;
        if (seat.tab === false && !after.panes.some(p => p.seat === id)) continue;
        const pane = after.panes.find(p => p.seat === id);
        if (!pane) return { exitCode: 1, message: `els up: ${id} disappeared during apply; stopped (earlier changes remain)` };
        const tab = after.tabs.find(t => t.id === pane.tab);
        if (!tab) return { exitCode: 1, message: `els up: tab ${pane.tab} for ${id} disappeared; stopped (earlier changes remain)` };

        if (tab.workspaceId !== ws.id) {
          const moved = await deps.request({ op: 'move-tab', tab: tab.id, ws: ws.id });
          if (moved.exitCode) return { exitCode: moved.exitCode, message: `els up: ${moved.message}; stopped (earlier changes remain)` };
          deps.print(`${moved.message}\n`);
          mutatedTabs = true;
        }
        if (tab.label !== seat.title) {
          const renamed = await deps.request({ op: 'rename', kind: 'tab', id: tab.id, name: seat.title });
          if (renamed.exitCode) return { exitCode: renamed.exitCode, message: `els up: ${renamed.message}; stopped (earlier changes remain)` };
          deps.print(`${renamed.message}\n`);
          mutatedTabs = true;
        }
      }

      // 3. Reorder declared tabs inside this space to match declared `spec.seats` order (unlisted tabs stay untouched).
      if (mutatedTabs) after = await list();
      const desiredTabIds = spec.seats
        .map(id => after.panes.find(p => p.seat === id)?.tab)
        .filter((tabId): tabId is string => typeof tabId === 'string');
      const actualTabIds = after.tabs.filter(t => t.workspaceId === ws.id).map(t => t.id);
      for (const step of computeReorderSteps(desiredTabIds, actualTabIds)) {
        const reordered = await deps.request({ op: 'reorder', kind: 'tab', id: step.id, before: step.before });
        if (reordered.exitCode) return { exitCode: reordered.exitCode, message: `els up: ${reordered.message}; stopped (earlier changes remain)` };
        deps.print(`${reordered.message}\n`);
      }

      // 4. Space coordinator assignment.
      if (spec.coordinator && ws.coordinatorSeat !== spec.coordinator) {
        const result = await deps.request({ op: 'coordinator', ws: ws.id, seat: spec.coordinator });
        if (result.exitCode) return { exitCode: result.exitCode, message: `els up: ${result.message}; stopped (earlier changes remain)` };
        deps.print(`${result.message}\n`);
      }
    }

    // 5. Reorder declared spaces to match declaration order (unlisted spaces stay untouched).
    const finalList = await list();
    const declaredWsIds = Object.keys(config.spaces)
      .map(name => finalList.workspaces.find(w => w.name === name)?.id)
      .filter((wsId): wsId is string => typeof wsId === 'string');
    const actualWsIds = finalList.workspaces.map(w => w.id);
    for (const step of computeReorderSteps(declaredWsIds, actualWsIds)) {
      const reordered = await deps.request({ op: 'reorder', kind: 'workspace', id: step.id, before: step.before });
      if (reordered.exitCode) return { exitCode: reordered.exitCode, message: `els up: ${reordered.message}; stopped (earlier changes remain)` };
      deps.print(`${reordered.message}\n`);
    }

    if (config.hq?.coordinator && current.hqCoordinatorSeat !== config.hq.coordinator) {
      // The server serializes this separate HQ door with other journal mutations.
      const request: ElsRequest = { op: 'hq-coordinator', seat: config.hq.coordinator };
      const result = await deps.request(request);
      if (result.exitCode) return { exitCode: result.exitCode, message: `els up: ${result.message}; stopped (earlier changes remain)` };
      deps.print(`${result.message}\n`);
    }
    return { exitCode: 0, message: 'els up: done' };
  } catch (error) { return { exitCode: 1, message: `els up: ${error instanceof Error ? error.message : String(error)}; stopped (earlier changes may remain)` }; }
}
