// SIM-WORLD els · ELS-POD-TAB S4 (WORKER-UNIFY §6-8):
//   Fake Pod tab device driving production `createElsCore`, `UnifiedWorkerRegistry`, `WorkerRegistryStore`,
//   `buildTabRow`, and `stopPodTabViaHarness` -> `stopHarnessRun`:
//     1. Snapshot/log stream from fake kubectl + `place.runtime = 'pod'` + `[pod]` badge (0 SSH/K8s confusion).
//     2. Pod tab registered as a worker (`kind: 'pod'`, `place: { runtime: 'pod', host }`) in both registries.
//     3. 1 control-inbox soft memo (`els do` -> persisted in `pane.inbox`, zero PTY byte injection).
//     4. 1 stop routed through real `stopHarnessRun(runId, ...)` deleting the labeled Job + closing the tab.
//     5. Failure paths: kubectl read failure recorded cleanly + inbox journal write failure recorded cleanly.
//   Deterministic across seeds 1..5 and `--engine both` (`legacy` and `graph`).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parsePaneRows } from '../../../els/attach-view.js';
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { elsJournalPath, loadJournal, saveJournal } from '../../../els/journal.js';
import { stopPodTabViaHarness, type PodTabStopContext } from '../../../els/pod-tab-worker.js';
import { buildTabRow, withCommands } from '../../../els/space-tabs-view.js';
import { createUnifiedWorkerRegistry, type WorkerCompletionEvent } from '../../../els/worker-registry.js';
import type { HarnessStopDeps, HarnessStopResult } from '../../../harness/harness-stop.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface PodTabS4Device {
  readonly root: string;
  readonly journalPath: string;
  readonly registryDbPath: string;
}

export const simWorldDevices: readonly SimWorldDeviceDef<PodTabS4Device>[] = [{
  id: 'ELS-POD-TAB-S4-DEVICE',
  title: 'fake kubectl Pod tab + harness-stop device inside the scenario universe',
  create: (ctx) => {
    const root = join(ctx.universeRoot, `pod-tab-s4-${ctx.engine}-s${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    return {
      root,
      journalPath: elsJournalPath(root),
      registryDbPath: join(root, 'worker-registry.sqlite'),
    };
  },
}];

interface FakePodPty extends ElsPty {
  readonly writes: string[];
  killed: boolean;
  triggerExit(code: number | null, reason: string): void;
}

function makeFakePty(id: string, opts: {
  readonly screen: string;
  readonly failRead?: string;
}): FakePodPty {
  let alive = true;
  let exitCode: number | null = null;
  let exitReason = '';
  const exitCbs: (() => void)[] = [];
  const writes: string[] = [];
  const pty: FakePodPty = {
    id,
    writes,
    killed: false,
    isAlive: () => alive,
    write: (text: string) => { writes.push(text); },
    renderScreen: async () => {
      if (opts.failRead) throw new Error(opts.failRead);
      return opts.screen;
    },
    onExit: (cb) => { exitCbs.push(cb); },
    exitInfo: () => ({ code: exitCode, reason: exitReason }),
    kill: () => {
      pty.killed = true;
      alive = false;
    },
    triggerExit: (code, reason) => {
      if (!alive) return;
      alive = false;
      exitCode = code;
      exitReason = reason;
      for (const cb of exitCbs) cb();
    },
  };
  return pty;
}

async function runPodTabS4Scenario(ctx: SimWorldScenarioContext): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  const dev = ctx.device<PodTabS4Device>('ELS-POD-TAB-S4-DEVICE');
  const tag = `s${ctx.seed}-${ctx.engine}`;
  const runId = `run-0000000${ctx.seed}-0000-4000-8000-00000000000${ctx.seed}`;
  const clockBaseMs = Date.UTC(2026, 11, 1, 1, ctx.seed, 0);
  let tick = 0;
  const nowMs = () => clockBaseMs + (tick++) * 1000;

  const registryMirror = new WorkerRegistryStore(dev.registryDbPath, () => new Date(nowMs()));
  const unifiedRegistry = createUnifiedWorkerRegistry({ now: () => new Date(nowMs()) });
  const completions: WorkerCompletionEvent[] = [];
  unifiedRegistry.onCompletion((ev) => { completions.push(ev); });

  const kubectlStopCalls: string[][] = [];
  const stopResults: { readonly ctx: PodTabStopContext; readonly result: HarnessStopResult | null }[] = [];
  const pendingStops: Promise<void>[] = [];
  const fakeHarnessDeps: HarnessStopDeps = {
    readPidRecord: () => null,
    readGoalPath: () => null,
    scanProcesses: () => ({ status: 'ok', candidates: [] }),
    processStartMs: () => null,
    kill: () => {},
    sleep: async () => {},
    kubeContexts: () => ['sim-k8s'],
    kubectl: (args) => {
      kubectlStopCalls.push([...args]);
      if (args.includes('delete') && args.includes('job') && args.includes(`elanous.run=${runId}`)) {
        return { status: 0, stdout: `job.batch/eln-pod-${tag}\n`, stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    namespace: 'elanous-test',
    graceMs: 0,
  };

  let failJournalWrites = false;
  let failNextKubectlRead = false;
  let ptySeq = 0;
  const spawnedPtys = new Map<string, FakePodPty>();
  const core = createElsCore({
    load: () => loadJournal(dev.journalPath),
    save: (journal) => {
      if (failJournalWrites) throw new Error(`simulated inbox write failure (${tag})`);
      saveJournal(dev.journalPath, journal);
    },
    now: nowMs,
    workerRegistry: unifiedRegistry,
    workerRegistryMirror: registryMirror,
    onPodStop: (stopCtx) => {
      const task = stopPodTabViaHarness(stopCtx, fakeHarnessDeps, ['sim-k8s']).then((result) => {
        stopResults.push({ ctx: stopCtx, result });
      });
      pendingStops.push(task);
      return task;
    },
    spawn: (command, _cwd, _title, env) => {
      const id = `pty-${++ptySeq}`;
      const isKubectl = (command[0]?.split('/').pop() ?? '') === 'kubectl';
      const screen = isKubectl
        ? `POD_S4_SNAPSHOT_LINE_1 seed=${ctx.seed} engine=${ctx.engine}\nPOD_S4_SNAPSHOT_LINE_2 run=${runId}`
        : `SSH_REMOTE_PROMPT host=remote-a seed=${ctx.seed}`;
      const failRead = isKubectl && failNextKubectlRead ? `kubectl read failed: Forbidden (${tag})` : undefined;
      failNextKubectlRead = false;
      const pty = makeFakePty(id, { screen, ...(failRead ? { failRead } : {}) });
      if (env.ELANOUS_ELS_PANE) spawnedPtys.set(env.ELANOUS_ELS_PANE, pty);
      return pty;
    },
  });

  try {
    const startErr = core.start();
    if (startErr) return { ok: false, reason: 'core start failed', diff: startErr.message };

    // 1. Open Pod tab (kubectl) + SSH tab (ssh host kubectl ...) -> verify 0 SSH/K8s confusion
    const podCreated = core.newPane({
      ws: 'OP',
      cwd: dev.root,
      title: `eln-pod-${tag}`,
      command: ['/usr/local/bin/kubectl', 'logs', '-f', `eln-pod-${tag}`, '-l', `elanous.run=${runId}`],
    });
    if (podCreated.exitCode !== 0) return { ok: false, reason: 'pod tab create failed', diff: podCreated.message };
    const { pane: podPane } = JSON.parse(podCreated.message) as { pane: string };

    const sshCreated = core.newPane({
      ws: 'OP',
      cwd: dev.root,
      title: `ssh-remote-${tag}`,
      command: ['/usr/bin/ssh', 'remote-a', 'kubectl', 'logs', '-f', `eln-pod-${tag}`],
    });
    if (sshCreated.exitCode !== 0) return { ok: false, reason: 'ssh tab create failed', diff: sshCreated.message };
    const { pane: sshPane } = JSON.parse(sshCreated.message) as { pane: string };

    // 2. Snapshot/stream read + place.runtime=pod + [pod] badge (0 SSH/K8s confusion)
    const snapshot = await core.read(podPane);
    if (snapshot.exitCode !== 0 || !snapshot.message.includes('POD_S4_SNAPSHOT_LINE_2')) {
      return { ok: false, reason: 'pod snapshot read failed', diff: snapshot.message };
    }
    const listed = core.list();
    if (listed.exitCode !== 0) return { ok: false, reason: 'els ls failed', diff: listed.message };
    const rows = withCommands(parsePaneRows(listed.message), listed.message);
    const podRow = rows.find((r) => r.pane === podPane);
    const sshRow = rows.find((r) => r.pane === sshPane);
    const tabLine = (buildTabRow(rows, podPane, 120).line ?? '').replace(/\u001b\[[0-9;]*m/g, '');
    if (podRow?.place?.runtime !== 'pod' || sshRow?.place?.runtime === 'pod') {
      return { ok: false, reason: 'pod vs ssh place confusion', diff: JSON.stringify({ pod: podRow?.place, ssh: sshRow?.place }) };
    }
    if (!tabLine.includes(`ELN-POD-${tag.toUpperCase()} [pod]`) || tabLine.includes(`SSH-REMOTE-${tag.toUpperCase()} [pod]`)) {
      return { ok: false, reason: 'pod badge mismatch', diff: tabLine };
    }

    // 3. Registry registration (place.runtime=pod)
    const regRow = unifiedRegistry.list().find((row) => row.id === podPane);
    const mirrorRow = registryMirror.getWorker(podPane);
    if (!regRow || regRow.kind !== 'pod' || regRow.place?.runtime !== 'pod' || regRow.state !== 'working') {
      return { ok: false, reason: 'unified registry missing pod worker', diff: JSON.stringify(regRow) };
    }
    if (!mirrorRow || mirrorRow.actualState !== 'working') {
      return { ok: false, reason: 'nexus mirror missing pod worker', diff: JSON.stringify(mirrorRow) };
    }

    // 4. Control-inbox soft memo 1 (no PTY byte injection)
    const memoText = `S4_MEMO_${tag}`;
    const memoRes = await core.do(podPane, memoText, 'OP');
    if (memoRes.exitCode !== 0 || !memoRes.message.includes('memo') || memoRes.message.includes('delivered')) {
      return { ok: false, reason: 'pod memo contract mismatch', diff: memoRes.message };
    }
    const podPty = spawnedPtys.get(podPane)!;
    if (podPty.writes.length !== 0) {
      return { ok: false, reason: 'memo injected bytes into pod PTY', diff: JSON.stringify(podPty.writes) };
    }
    const afterMemoLs = JSON.parse(core.list().message) as {
      panes: { pane: string; inbox?: { from: string; at: number; text: string }[] }[];
    };
    const storedInbox = afterMemoLs.panes.find((p) => p.pane === podPane)?.inbox ?? [];
    if (storedInbox.length !== 1 || storedInbox[0]?.text !== memoText || storedInbox[0]?.from !== 'OP') {
      return { ok: false, reason: 'memo missing from pod inbox', diff: JSON.stringify(storedInbox) };
    }

    // 5. Failure path (b): inbox write failure injection -> memo delivery failure recorded cleanly
    failJournalWrites = true;
    const failedMemoRes = await core.do(podPane, `FAIL_MEMO_${tag}`, 'OP');
    failJournalWrites = false;
    if (failedMemoRes.exitCode !== 1 || !failedMemoRes.message.includes('memo not stored')) {
      return { ok: false, reason: 'inbox write failure not surfaced', diff: JSON.stringify(failedMemoRes) };
    }

    // 6. Failure path (a): kubectl read failure injection -> screen read failure recorded cleanly
    failNextKubectlRead = true;
    const badPodCreated = core.newPane({
      ws: 'OP',
      cwd: dev.root,
      title: `eln-pod-err-${tag}`,
      command: ['/usr/local/bin/kubectl', 'logs', '-f', `eln-pod-err-${tag}`],
    });
    if (badPodCreated.exitCode !== 0) return { ok: false, reason: 'bad pod create failed', diff: badPodCreated.message };
    const { pane: badPodPane } = JSON.parse(badPodCreated.message) as { pane: string };
    const readFailRes = await core.read(badPodPane);
    if (readFailRes.exitCode !== 1 || !readFailRes.message.includes('kubectl read failed')) {
      return { ok: false, reason: 'kubectl read failure not surfaced', diff: JSON.stringify(readFailRes) };
    }
    core.close(badPodPane);

    // 7. Stop 1 via UnifiedWorkerRegistry -> harness stop owner path (label-only Job delete)
    const stopped = unifiedRegistry.stop(podPane, `s4-stop-${tag}`);
    await Promise.all(pendingStops);
    if (!stopped) return { ok: false, reason: 'registry stop returned false', diff: podPane };
    const stopRec = stopResults.find((entry) => entry.ctx.paneId === podPane);
    if (!stopRec || stopRec.ctx.runId !== runId || !stopRec.result || stopRec.result.jobsDeleted !== 1
      || stopRec.result.jobDeletes[0]?.outcome !== 'deleted' || stopRec.result.jobDeletes[0]?.matchedBy !== 'elanous.run') {
      return { ok: false, reason: 'harness stop owner path failed', diff: JSON.stringify(stopRec) };
    }
    const podCompletion = completions.find((c) => c.workerId === podPane);
    if (!podCompletion || podCompletion.kind !== 'pod' || podCompletion.outcome !== 'stopped') {
      return { ok: false, reason: 'missing stopped completion event', diff: JSON.stringify(completions) };
    }
    const postStopMirror = registryMirror.getWorker(podPane);
    if (postStopMirror?.actualState !== 'failed') {
      return { ok: false, reason: 'mirror state not terminal after stop', diff: JSON.stringify(postStopMirror) };
    }

    ctx.recorder.event('els-pod-tab:s4-sh', {
      seed: ctx.seed,
      engine: ctx.engine,
      podPane,
      sshPane,
      runId,
      tabLine,
      snapshotMatched: snapshot.message.includes('POD_S4_SNAPSHOT_LINE_2'),
      memoCount: storedInbox.length,
      ptyWritesDuringMemo: podPty.writes.length,
      registryRow: regRow,
      harnessStop: {
        jobsDeleted: stopRec.result.jobsDeleted,
        matchedBy: stopRec.result.jobDeletes[0]?.matchedBy ?? null,
        kubectlCalls: kubectlStopCalls.length,
      },
      completion: podCompletion,
    });
    ctx.recorder.event('els-pod-tab:s4-failures', {
      seed: ctx.seed,
      engine: ctx.engine,
      kubectlReadFailure: { exitCode: readFailRes.exitCode, message: readFailRes.message },
      inboxWriteFailure: { exitCode: failedMemoRes.exitCode, message: failedMemoRes.message },
    });

    core.close(sshPane);
    return { ok: true };
  } finally {
    core.stopAll();
    unifiedRegistry.dispose();
    registryMirror.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-POD-TAB-S4-SH',
    title: 'Pod tab snapshot/badge/SSH separation, worker registry (place.runtime=pod), memo 1, harness stop 1, and read/inbox failures',
    devices: ['ELS-POD-TAB-S4-DEVICE'],
    run: runPodTabS4Scenario,
  },
];
