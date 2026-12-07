// SUP-SHELL-WORKER-SESSION — runs SHELL-WORKER-SESSION through the real sim-world kernel
// across seeds 1–5 × legacy+graph engines and verifies persisted summary.json and events.jsonl.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { runShell } from '../../../shell-runner/dispatch.js';
import { createShellRegistry } from '../../../shell-runner/registry.js';
import { createShellWorkerSessionBridge, shellWorkerId, type ShellWorkerCompletionNotice } from '../../../shell-runner/shell-worker-session.js';
import type { ShellHandle } from '../../../shell-runner/types.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './shell-worker-session.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

describe('SUP-SHELL-WORKER-SESSION sim-world', () => {
  test('scene list is literal and registered green in supervisors baseline', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-SHELL-WORKER-SESSION']);
    const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
    expect(table.entries['supervisors/SUP-SHELL-WORKER-SESSION']?.expect).toBe('green');
  });

  for (const seed of SEEDS) {
    test(`seed ${seed} · both engines (legacy + graph) pass with persisted summary and events`, async () => {
      const root = mkdtempSync(join(tmpdir(), `shell-worker-session-s${seed}-`));
      try {
        const runId = `shell-worker-session-s${seed}`;
        const result = await runSimWorlds({
          worldId: 'supervisors',
          seed,
          engine: 'both',
          only: 'SUP-SHELL-WORKER-SESSION',
          stateRoot: root,
          runId,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.counts.pass).toBe(2);
        expect(result.counts.regression).toBe(0);
        expect(result.counts['contract-violation']).toBe(0);
        expect(existsSync(result.summaryPath)).toBe(true);
        const persisted = JSON.parse(readFileSync(result.summaryPath, 'utf8')) as {
          runId: string;
          ok: boolean;
          scenarios: Array<{ scenario: string; engine: string; expected: string | null; actual: string; verdict: string; dir: string }>;
        };
        expect(persisted.runId).toBe(runId);
        expect(persisted.ok).toBe(true);
        expect(persisted.scenarios.map((r) => [r.scenario, r.engine, r.expected, r.actual, r.verdict])).toEqual([
          ['SUP-SHELL-WORKER-SESSION', 'legacy', 'green', 'pass', 'pass'],
          ['SUP-SHELL-WORKER-SESSION', 'graph', 'green', 'pass', 'pass'],
        ]);
        for (const row of persisted.scenarios) {
          const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8');
          const event = events.split('\n').filter(Boolean).map((line) => JSON.parse(line))
            .find((entry) => entry.kind === 'shell-worker-session');
          expect(event).toMatchObject({
            kind: 'shell-worker-session',
            data: { sameTabOnBg: true, noticesCount: 1, stateTransitions: ['working->done'] },
          });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

interface ShellWorkerProcessProof {
  readonly shellId: string;
  readonly workerId: string;
  readonly originalPane: string;
  readonly originalTab: string;
  readonly working: {
    readonly shellStatus: string;
    readonly pane: string;
    readonly tab: string;
    readonly tabCount: number;
    readonly worker: { command: string | null; id: string; kind: string; paneId?: string | null; actualState: string };
    readonly screen: string;
  };
  readonly stdout: string;
  readonly finalScreen: string;
  readonly finalTabs: string[];
  readonly finalWorkers: ReadonlyArray<{ id: string; paneId?: string | null; actualState: string }>;
  readonly exitCode: number | null;
  readonly transitions: string[];
  readonly notices: readonly ShellWorkerCompletionNotice[];
}

async function observeShellWorkerProcess(): Promise<ShellWorkerProcessProof> {
  const root = mkdtempSync(join(tmpdir(), 'sa-process-'));
  const store = new WorkerRegistryStore(':memory:');
  // S-A background boundary from WORKER-UNIFY §5 and the existing synthetic scene.
  const shellRegistry = createShellRegistry({ backgroundAfterMs: 10_000 });
  const notices: ShellWorkerCompletionNotice[] = [];
  let journal = emptyJournal();
  const core = createElsCore({
    load: () => journal,
    save: (next) => { journal = next; },
    spawn: () => { throw new Error('S-A must use the session shell process'); },
  });
  const bridge = createShellWorkerSessionBridge({
    shellRegistry, elsCore: core, store, ws: 'S-A', cwd: root,
    bindOnRegister: 'explicit',
    onNotification: (notice) => notices.push(notice),
  });
  let handle: ShellHandle | undefined;
  try {
    const list = () => {
      const result = core.list();
      if (result.exitCode !== 0) throw new Error(result.message);
      return JSON.parse(result.message) as {
        tabs: Array<{ id: string }>;
        panes: Array<{ pane: string; tab: string }>;
      };
    };
    const original = core.openVirtual({ ws: 'S-A', cwd: root, title: 'S-A session shell', text: '' });
    if (original.exitCode !== 0) throw new Error(original.message);
    const { pane: originalPane } = JSON.parse(original.message) as { pane: string };
    const originalTab = list().panes.find((pane) => pane.pane === originalPane)?.tab;
    if (!originalTab) throw new Error('S-A original tab missing');

    const readScreen = async () => {
      const result = await core.readScreen(originalPane);
      if (result.exitCode !== 0) throw new Error(result.message);
      return result.message;
    };

    // The child writes its own PID twice. The release file lets it finish only
    // after the parent has observed the original tab and worker in the background.
    const release = join(root, 'release');
    writeFileSync(join(root, 'sa-process.sh'), [
      'printf "SA_START pid=%s\n" "$$"',
      'until [ -f release ]; do sleep 0.05; done',
      'printf "SA_DONE pid=%s\n" "$$"',
    ].join('\n'));
    const command = ['sh', './sa-process.sh'];
    handle = runShell({ command, cwd: root, mode: 'inline', timeoutMs: 20_000 }, { registry: shellRegistry });
    bridge.registerShell(handle, { paneId: originalPane, command: command.join(' ') });
    const workerId = shellWorkerId(handle.id);
    let status = shellRegistry.get(handle.id)?.status;
    while (status === 'running') {
      await Bun.sleep(25);
      status = shellRegistry.get(handle.id)?.status;
    }
    if (status !== 'backgrounded') throw new Error(`S-A shell settled before backgrounding: ${status}`);

    const background = list();
    const pane = background.panes.find((row) => row.pane === originalPane);
    const worker = store.getWorker(workerId);
    if (!pane || !worker) throw new Error('S-A background pane or worker missing');
    const working = { shellStatus: status, pane: pane.pane, tab: pane.tab, tabCount: background.tabs.length,
      worker: { id: worker.id, kind: worker.kind, paneId: worker.paneId, command: worker.command, actualState: worker.actualState },
      screen: await readScreen(),
    };

    writeFileSync(release, '');
    const result = await handle.result;
    return {
      shellId: handle.id, workerId, originalPane, originalTab, working,
      stdout: result.stdout.text, exitCode: result.exitCode ?? null,
      finalScreen: await readScreen(),
      finalTabs: list().tabs.map((tab) => tab.id),
      finalWorkers: store.listWorkers().map(({ id, paneId, actualState }) => ({ id, paneId, actualState })),
      transitions: store.eventsSince(0)
        .filter((event) => event.workerId === workerId && event.type === 'state')
        .map((event) => `${event.fromState}->${event.toState}`),
      notices,
    };
  } finally {
    try {
      if (handle?.status === 'running' || handle?.status === 'backgrounded') {
        handle.kill('SIGKILL');
        await handle.result;
      }
    } finally {
      bridge.dispose();
      core.stopAll();
      shellRegistry.dispose();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
}

test('S-A keeps one real command in the original els tab and shell worker through background and exit', async () => {
  const proof = await observeShellWorkerProcess();
  console.log('S-A raw', JSON.stringify(proof));
  const lines = proof.stdout.trimEnd().split('\n');
  expect(lines).toHaveLength(2);
  const pid = Number(/^SA_START pid=(\d+)$/.exec(lines[0]!)?.[1]);
  expect(pid).toBeGreaterThan(0);
  expect(pid).not.toBe(process.pid);
  expect(lines[1]).toBe(`SA_DONE pid=${pid}`);
  expect(proof.working).toMatchObject({
    shellStatus: 'backgrounded',
    pane: proof.originalPane,
    tab: proof.originalTab,
    tabCount: 1,
    worker: { id: proof.workerId, kind: 'shell', command: 'sh ./sa-process.sh', paneId: proof.originalPane, actualState: 'working' },
  });
  expect(proof.working.screen).toContain(lines[0]!);
  expect(proof.working.screen).not.toContain(lines[1]!);
  expect(proof.finalScreen).toContain(proof.stdout);
  expect(proof.exitCode).toBe(0);
  expect(proof.finalTabs).toEqual([proof.originalTab]);
  expect(proof.finalWorkers).toMatchObject([{ id: proof.workerId, paneId: proof.originalPane, actualState: 'done' }]);
  expect(proof.transitions).toEqual(['working->done']);
  expect(proof.notices).toHaveLength(1);
  expect(proof.notices[0]).toMatchObject({
    shellId: proof.shellId,
    workerId: proof.workerId,
    paneId: proof.originalPane,
    state: 'done',
    exitCode: 0,
    backgrounded: true,
  });
  expect(proof.notices[0]?.tail).toContain(lines[1]!);
}, 30_000);
