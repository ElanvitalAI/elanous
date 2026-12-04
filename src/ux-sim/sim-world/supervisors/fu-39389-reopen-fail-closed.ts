/**
 * SIM-WORLD scenario: SUP-FU-39389-REOPEN-FAIL-CLOSED
 * Drives real `createAttachApp` + `createNewTabPrompt` + `verifyWorkspaceListingForRetry`
 * across deterministic seeds to verify fail-closed refusal on failed `ls` / workspace
 * conflict and clean duplicate avoidance or recovery on healthy listing.
 */
import type { AttachHandlers, Attached } from '../../../els/attach-client.js';
import { createAttachApp } from '../../../els/attach-app.js';
import type { ElsResult } from '../../../els/core.js';
import { loadElsReopenFailClosedPolicy } from '../../../els/reopen-fail-closed-policy.js';
import type { ElsRequest } from '../../../els/protocol.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runReopenFailClosedSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadElsReopenFailClosedPolicy();
  const wsId = `w-sim-${seed}`;
  const wsName = `WS-SIM-${seed}`;
  const basePane = {
    address: `${wsId}/t1/p-base-${seed}`,
    workspace: wsName,
    wsId,
    pane: `p-base-${seed}`,
    title: `base-${seed}`,
    state: 'idle',
  };
  let lsMode: 'healthy' | 'failed' | 'vanished' | 'already-created' = 'healthy';
  let newCalls = 0;
  const writes: string[] = [];

  const app = createAttachApp({
    request: async (req: ElsRequest): Promise<ElsResult> => {
      if (req.op === 'ls') {
        if (lsMode === 'failed') return { exitCode: 1, message: 'ls unavailable' };
        if (lsMode === 'vanished') return { exitCode: 0, message: JSON.stringify({ workspaces: [], tabs: [], panes: [] }) };
        if (lsMode === 'already-created') {
          return {
            exitCode: 0,
            message: JSON.stringify({
              workspaces: [{ id: wsId, name: wsName }],
              tabs: [],
              panes: [
                basePane,
                { address: `${wsId}/t2/p-dup-${seed}`, workspace: wsName, wsId, pane: `p-dup-${seed}`, title: `tab-${seed}`, state: 'idle' },
              ],
            }),
          };
        }
        return {
          exitCode: 0,
          message: JSON.stringify({ workspaces: [{ id: wsId, name: wsName }], tabs: [], panes: [basePane] }),
        };
      }
      if (req.op === 'new') {
        newCalls += 1;
        if (newCalls === 1) {
          return { exitCode: 1, message: 'timeout', transport: { outcome: 'unknown', reason: 'timeout' } };
        }
        return { exitCode: 0, message: JSON.stringify({ pane: `p-retry-${seed}` }) };
      }
      return { exitCode: 0, message: '{}' };
    },
    attach: (_pane: string, _size: { cols: number; rows: number }, _handlers: AttachHandlers): Attached => ({
      input: () => {},
      resize: () => {},
      scroll: () => {},
      detach: () => {},
    }),
    write: (chunk) => { writes.push(chunk); },
    size: () => ({ cols: 120, rows: 24 }),
    cwd: `/tmp/sim-reopen-${seed}`,
    env: {},
    setInterval: () => 1,
    clearInterval: () => {},
    pollMs: 0,
    chatCommand: ['eln'],
    memory: { load: () => ({ sidebar: true }), save: () => {} },
  });

  await app.start();
  app.key(`\u0002ctab-${seed}\r`);
  await Bun.sleep(15);
  const afterInitialUnknown = newCalls;

  // 1. Failed ls blocks retry.
  lsMode = 'failed';
  app.key('r');
  app.key('\r');
  await Bun.sleep(15);
  const afterFailedLs = newCalls;

  // 2. Vanished workspace blocks retry.
  lsMode = 'vanished';
  app.key('r');
  app.key('\r');
  await Bun.sleep(15);
  const afterVanishedWs = newCalls;

  // 3. Even-seed: verify already-created closes cleanly without duplicate new; odd-seed: verify healthy recovery submits retry.
  let finalOk = false;
  if (seed % 2 === 0) {
    lsMode = 'already-created';
    app.key('r');
    app.key('\r');
    await Bun.sleep(15);
    finalOk = newCalls === 1 && writes.join('').includes('Tab already created');
  } else {
    lsMode = 'healthy';
    app.key('r');
    app.key('\r');
    await Bun.sleep(15);
    finalOk = newCalls === 2;
  }

  const checks = {
    policyLoaded: policy.policyId === 'els-reopen-fail-closed',
    initialUnknown: afterInitialUnknown === 1,
    blockedOnFailedLs: afterFailedLs === 1 && writes.join('').includes('List check failed'),
    blockedOnVanishedWs: afterVanishedWs === 1 && writes.join('').includes('Workspace changed'),
    finalOk,
  };

  if (!Object.values(checks).every(Boolean)) {
    return { ok: false, reason: 'els-reopen-fail-closed-sim-failed', diff: JSON.stringify(checks) };
  }

  ctx.recorder.event('sup:fu-39389-reopen-fail-closed', {
    seed,
    newCalls,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-FU-39389-REOPEN-FAIL-CLOSED',
    title: 'FU-39389-REOPEN-FAIL-CLOSED: fail-closed ls verification before r -> Enter retry',
    run: runReopenFailClosedSim,
  },
];
