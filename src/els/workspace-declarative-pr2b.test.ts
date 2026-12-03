// ELS-WORKSPACE-DECLARATIVE-PR2B:
// Synthetic-universe end-to-end test proving `els up` applies tab rename (CX-6), cross-space move (CX-5 #39738),
// and tab/workspace reorder against real `createElsCore` + persisted journal in a single declarative rearrangement,
// while preserving live PTYs, unlisted tabs/spaces, restart persistence, idempotency, and fail-closed error gates.
import { describe, expect, test } from 'bun:test';
import { createElsCore, type ElsResult } from './core.js';
import { validJournal } from './journal.js';
import type { ElsRequest } from './server.js';
import type { SpaceJournal } from './space.js';
import { parseWorkspaceConfig } from './workspace-config.js';
import { computeReorderSteps, workspacePlan, type WorkspaceSnapshot } from './workspace-plan.js';
import { workspaceUp } from './workspace-up.js';

function createCoreUniverse(initial: SpaceJournal) {
  let disk = JSON.stringify(initial);
  let nextPid = 4100;
  const livePtys = new Map<string, { pid: number; alive: boolean }>();

  const makeCore = () => {
    const core = createElsCore({
      load: () => validJournal(JSON.parse(disk)),
      save: journal => { disk = JSON.stringify(journal); },
      spawn: (_cmd, _cwd, _title, env) => {
        const id = env.ELANOUS_ELS_PANE ?? `pty-${nextPid}`;
        const pid = nextPid++;
        livePtys.set(id, { pid, alive: true });
        return {
          id,
          pid,
          isAlive: () => livePtys.get(id)?.alive ?? false,
          write: () => {},
          renderScreen: async () => '',
          onExit: () => {},
          kill: () => { const row = livePtys.get(id); if (row) row.alive = false; },
        };
      },
      mailBadges: () => new Map(),
    });
    expect(core.start()).toBeUndefined();
    return core;
  };

  let core = makeCore();
  const calls: string[] = [];
  const prints: string[] = [];

  const deps = {
    print: (text: string) => { prints.push(text); },
    confirm: async (): Promise<'approve'> => 'approve',
    request: async (req: ElsRequest): Promise<ElsResult> => {
      if (req.op === 'ls') return core.list();
      if (req.op === 'move-tab') { calls.push(`move-tab:${req.tab}->${req.ws}`); return core.moveTab(req.tab, req.ws); }
      if (req.op === 'rename') { calls.push(`rename:${req.kind}:${req.id}=${req.name}`); return core.rename({ kind: req.kind, id: req.id, name: req.name }); }
      if (req.op === 'reorder') { calls.push(`reorder:${req.kind}:${req.id}<${req.before ?? 'end'}`); return core.reorder({ kind: req.kind, id: req.id, before: req.before }); }
      if (req.op === 'coordinator') {
        calls.push(`coordinator:${req.ws}=${req.seat ?? ''}`);
        return req.seat === undefined ? core.setCoordinator(req.ws) : core.setSpaceCoordinator(req.ws, req.seat);
      }
      if (req.op === 'hq-coordinator') { calls.push(`hq-coordinator:${req.seat}`); return core.setHqCoordinator(req.seat); }
      throw new Error(`unexpected op ${req.op}`);
    },
    open: async (id: string, space: string): Promise<ElsResult> => {
      calls.push(`open:${space}:${id}`);
      const res = core.newPane({ ws: space, cwd: `/sim/seats/${id}`, command: ['sh'], title: id, seatIdentity: id, ownerSeat: id });
      if (res.exitCode !== 0) return res;
      const paneId = JSON.parse(res.message).pane as string;
      return { exitCode: 0, message: JSON.stringify({ pane: paneId, existing: false }) };
    },
  };

  return {
    get core() { return core; },
    restart: () => { core = makeCore(); return core; },
    snapshot: () => JSON.parse(core.list().message) as WorkspaceSnapshot & { panes: Array<{ tab: string; pane: string; title: string; seat?: string | null; state: string; ptyId?: string }> },
    calls,
    prints,
    deps,
  };
}

describe('ELS-WORKSPACE-DECLARATIVE-PR2B: els up rename, cross-space move, and reorder', () => {
  test('single-file rearrangement moves seats across spaces, renames tabs, reorders tabs & spaces, survives restart, and converges idempotently', async () => {
    const emptyJournal: SpaceJournal = { version: 1, workspaces: [], tabs: [], panes: [] };
    const u = createCoreUniverse(emptyJournal);

    // Seed an unlisted workspace/tab that must remain untouched across all rearrangements.
    const unlisted = u.core.newPane({ ws: 'SCRATCH', cwd: '/sim/scratch', command: ['sh'], title: 'notes', ownerSeat: 'NOTES' });
    expect(unlisted.exitCode).toBe(0);
    const unlistedPaneId = JSON.parse(unlisted.message).pane as string;

    // Declaration 1 (initial layout):
    //   ALPHA: [LEAD, API, WEB]
    //   BETA:  [OPS]
    const decl1 = `version: 1
seats:
  LEAD: { title: "Lead Desk" }
  API: {}
  WEB: {}
  OPS: {}
spaces:
  ALPHA: { coordinator: LEAD, seats: [API, WEB] }
  BETA: { coordinator: OPS }
`;
    const parsed1 = parseWorkspaceConfig(decl1, '/tmp/sim/.elanous/workspace.yaml');
    expect(parsed1.errors).toEqual([]);

    const res1 = await workspaceUp(parsed1.config!, u.deps);
    expect(res1).toEqual({ exitCode: 0, message: 'els up: done' });
    // Custom title on newly opened seat LEAD was applied via CX-6 rename immediately after open.
    expect(u.calls.some(c => c.startsWith('rename:tab:') && c.endsWith('=Lead Desk'))).toBe(true);

    const snap1 = u.snapshot();
    const ptyBySeatBefore = new Map(
      ['LEAD', 'API', 'WEB', 'OPS'].map(seat => [seat, snap1.panes.find(p => p.seat === seat)?.pane]),
    );
    expect(snap1.tabs.find(t => t.id === snap1.panes.find(p => p.seat === 'LEAD')?.tab)?.label).toBe('Lead Desk');

    // Declaration 2 (ONE file rearranges everything at once):
    //   1. Space order flipped: BETA -> GAMMA (new space!) -> ALPHA
    //   2. Cross-space moves:
    //        - API moves from ALPHA -> BETA
    //        - WEB moves from ALPHA -> newly created GAMMA (created by opening QA)
    //   3. Tab renames (CX-6):
    //        - LEAD: "Lead Desk" -> "HQ Lead"
    //        - API:  "API"       -> "API Core"
    //        - OPS:  "OPS"       -> "Ops Console"
    //   4. Tab reorder inside spaces:
    //        - BETA declares coordinator API, seats [OPS]  → tab order [API, OPS]
    //        - GAMMA declares coordinator QA, seats [WEB]  → tab order [QA, WEB]
    const decl2 = `version: 1
seats:
  LEAD: { title: "HQ Lead" }
  API: { title: "API Core" }
  WEB: { title: "Web UI" }
  OPS: { title: "Ops Console" }
  QA: { title: "QA Gate" }
spaces:
  BETA: { coordinator: API, seats: [OPS] }
  GAMMA: { coordinator: QA, seats: [WEB] }
  ALPHA: { coordinator: LEAD }
`;
    const parsed2 = parseWorkspaceConfig(decl2, '/tmp/sim/.elanous/workspace.yaml');
    expect(parsed2.errors).toEqual([]);

    u.calls.length = 0;
    u.prints.length = 0;
    const res2 = await workspaceUp(parsed2.config!, u.deps);
    expect(res2).toEqual({ exitCode: 0, message: 'els up: done' });

    const planText = u.prints.join('');
    expect(planText).toContain('> move API');
    expect(planText).toContain('-> BETA');
    expect(planText).toContain('> move WEB');
    expect(planText).toContain('-> GAMMA');
    expect(planText).toContain('~ rename LEAD');
    expect(planText).toContain('Lead Desk -> HQ Lead');
    expect(planText).toContain('^ reorder tab QA before WEB in GAMMA');
    expect(planText).toContain('^ reorder space BETA before');

    // Verify real move-tab, rename, and reorder ops were dispatched through server doors.
    expect(u.calls.filter(c => c.startsWith('move-tab:'))).toHaveLength(2);
    expect(u.calls.filter(c => c.startsWith('rename:tab:'))).toHaveLength(5);
    expect(u.calls.some(c => c.startsWith('reorder:tab:'))).toBe(true);
    expect(u.calls.some(c => c.startsWith('reorder:workspace:'))).toBe(true);

    const verifyConverged = (snap: ReturnType<typeof u.snapshot>) => {
      // Unlisted workspace stays untouched; declared workspaces are in exact BETA -> GAMMA -> ALPHA relative order.
      const wsNames = snap.workspaces.map(w => w.name);
      expect(wsNames).toContain('SCRATCH');
      expect(wsNames.filter(n => n !== 'SCRATCH')).toEqual(['BETA', 'GAMMA', 'ALPHA']);

      const wsByName = new Map(snap.workspaces.map(w => [w.name, w]));
      expect(wsByName.get('BETA')?.coordinatorSeat).toBe('API');
      expect(wsByName.get('GAMMA')?.coordinatorSeat).toBe('QA');
      expect(wsByName.get('ALPHA')?.coordinatorSeat).toBe('LEAD');

      // Tab membership, labels, and exact order inside each space.
      const tabLabelsIn = (spaceName: string) => {
        const wsId = wsByName.get(spaceName)!.id;
        return snap.tabs.filter(t => t.workspaceId === wsId).map(t => t.label);
      };
      expect(tabLabelsIn('BETA')).toEqual(['API Core', 'Ops Console']);
      expect(tabLabelsIn('GAMMA')).toEqual(['QA Gate', 'Web UI']);
      expect(tabLabelsIn('ALPHA')).toEqual(['HQ Lead']);

      // Live panes for moved/renamed seats kept the exact same pane IDs (never killed/recreated).
      for (const [seat, oldPaneId] of ptyBySeatBefore.entries()) {
        expect(snap.panes.find(p => p.seat === seat)?.pane).toBe(oldPaneId);
      }
      // Unlisted pane still alive and untouched.
      expect(snap.panes.find(p => p.pane === unlistedPaneId)?.title).toBe('notes');
    };

    verifyConverged(u.snapshot());

    // Re-running `els up` on the same declaration is 100% idempotent (0 writes).
    u.calls.length = 0;
    const resAgain = await workspaceUp(parsed2.config!, u.deps);
    expect(resAgain).toEqual({ exitCode: 0, message: 'els up: done' });
    expect(u.calls).toEqual([]);

    // Restarting ElsCore from persisted journal keeps every move, rename, and reorder intact.
    u.restart();
    verifyConverged(u.snapshot());
  });

  test('fail-closed: refuses moving into a nonexistent space without a missing seat and refuses shared-tab conflicts before writes', async () => {
    const emptyJournal: SpaceJournal = { version: 1, workspaces: [], tabs: [], panes: [] };
    const u = createCoreUniverse(emptyJournal);
    const p1 = u.core.newPane({ ws: 'OLD', cwd: '/sim/seats/A', command: ['sh'], title: 'A', seatIdentity: 'A', ownerSeat: 'A' });
    expect(p1.exitCode).toBe(0);

    // Space GHOST has no missing seats to open, so moving existing seat A into GHOST cannot create GHOST → fail closed.
    const declMissingDest = parseWorkspaceConfig(`version: 1
seats:
  A: {}
spaces:
  GHOST: { coordinator: A }
`, '/tmp/sim/.elanous/workspace.yaml');
    expect(declMissingDest.errors).toEqual([]);
    u.calls.length = 0;
    const refused = await workspaceUp(declMissingDest.config!, u.deps);
    expect(refused.exitCode).toBe(1);
    expect(u.calls).toEqual([]);
    expect(u.prints.join('')).toContain('! space GHOST does not exist — cannot move A');

    // Shared-tab multi-space conflict detected in plan before any mutation.
    const conflictConfig = parseWorkspaceConfig(`version: 1
seats:
  S1: {}
  S2: {}
spaces:
  SP1: { coordinator: S1 }
  SP2: { coordinator: S2 }
`, '/tmp/sim/.elanous/workspace.yaml').config!;
    const conflictPlan = workspacePlan(conflictConfig, {
      workspaces: [{ id: 'w1', name: 'SP1' }, { id: 'w2', name: 'SP2' }],
      tabs: [{ id: 't-shared', workspaceId: 'w1', label: 'shared' }],
      panes: [
        { tab: 't-shared', pane: 'p1', title: 'S1', seat: 'S1', state: 'running' },
        { tab: 't-shared', pane: 'p2', title: 'S2', seat: 'S2', state: 'running' },
      ],
    });
    expect(conflictPlan.some(line => line.startsWith('! tab t-shared holds seats for multiple spaces'))).toBe(true);
  });

  test('computeReorderSteps produces minimal idempotent moves while leaving unlisted entries intact', () => {
    expect(computeReorderSteps(['A', 'B', 'C'], ['A', 'B', 'C'])).toEqual([]);
    expect(computeReorderSteps(['A', 'B'], ['U1', 'B', 'U2', 'A'])).toEqual([{ id: 'A', before: 'B' }]);
    expect(computeReorderSteps(['A', 'B', 'C'], ['C', 'B', 'A'])).toEqual([
      { id: 'B', before: 'C' },
      { id: 'A', before: 'B' },
    ]);
  });
});
