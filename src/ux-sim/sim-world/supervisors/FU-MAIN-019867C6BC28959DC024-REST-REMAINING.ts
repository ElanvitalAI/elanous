import { handleTerminalsList } from '../../../nexus/api/terminals.js';
import type { PtyHandle } from '../../../pty-shell/registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const LOCAL_SCOPE_DOMAIN = '이 표면의 terminals 목록은 실체 PTY만 봅니다. 로그에서 수집한 PTY 없는 Agent 서브 에이전트는 subjects와 scope 집계에만 반영됩니다.';
const fail = (reason: string, value: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: JSON.stringify(value),
});

type TerminalListBody = {
  terminals: Array<{ id: string }>;
  scope: { roots: number; federated: boolean; hiddenDead: number; domain: string };
};

function localHandle(id: string, startedAt: number): PtyHandle {
  return {
    id,
    cmd: `${id}-command`,
    workdir: `/tmp/${id}`,
    startedAt,
    exitCode: null,
    accessMode: 'read',
    lastWriteActor: null,
    isAlive: () => true,
    snapshot: () => `${id}\n`,
    canWrite: () => false,
    write: () => {},
    resize: () => {},
    kill: () => {},
  } as unknown as PtyHandle;
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const localRows = [localHandle('local-terminal-a', 10), localHandle('local-terminal-b', 20)];
  const deps = {
    ptyManifestTargets: () => [],
    ptyManifestDbPath: () => '/sim/local/pty-manifest.db',
    listPtyManifestRows: () => [],
    listPtyManifestRowsAt: () => [],
    listPty: () => localRows,
    isProcessAlive: () => true,
    reapDeadPtyManifest: () => 0,
    purgeClosedPtyManifest: () => 0,
    reapStalePtyManifest: () => 0,
    reapOrphanedOwnedPtyManifest: () => 0,
    getDefaultLogStore: () => null,
    queryRunningRuns: () => { throw new Error('simulated ledger unavailable'); },
  };
  const read = async (): Promise<TerminalListBody> => {
    const response = handleTerminalsList(
      new Request('http://localhost/v1/terminals'),
      { noAuth: true },
      deps,
    );
    return await response.json() as TerminalListBody;
  };

  // U1/C1: enter through the real list handler with two pre-existing local PTYs.
  const first = await read();
  const second = await read();
  const expectedScope = {
    roots: 1,
    federated: false,
    hiddenDead: 0,
    domain: LOCAL_SCOPE_DOMAIN,
  };
  const expectedIds = ['local-terminal-b', 'local-terminal-a'];
  if (first.terminals.map(({ id }) => id).join('|') !== expectedIds.join('|')) {
    return fail('local-rows-not-preserved', { expectedIds, actual: first.terminals });
  }
  if (JSON.stringify(first.scope) !== JSON.stringify(expectedScope)) {
    return fail('local-scope-mismatch', { expected: expectedScope, actual: first.scope });
  }
  // E1: the existing local rows and scope stay stable on the repeated read.
  if (JSON.stringify(second.terminals.map(({ id }) => id)) !== JSON.stringify(expectedIds)
    || JSON.stringify(second.scope) !== JSON.stringify(expectedScope)) {
    return fail('repeated-local-read-drifted', { first, second });
  }

  ctx.recorder.event('fu-main-019867c6bc28959dc024-rest-remaining', {
    seed: ctx.seed,
    engine: ctx.engine,
    localRows: expectedIds,
    scope: first.scope,
    repeatedReadStable: true,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-019867C6BC28959DC024-REST-REMAINING',
  title: 'terminals list preserves local rows and reports local-only scope',
  run,
}];
