import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { spyOn } from 'bun:test';
import * as podDispatch from '../../../harness/harness-pod-dispatch.js';
import { installHarnessCliCommand } from '../../../harness/harness-cli-command.js';
import { podSelfImplementSpawn } from '../../../task-orchestrator/surfaces/self-implement-pod.js';
import { LogStore } from '../../../mss/logging/log-store.js';
import { classifyHarnessPodExit, recordHarnessPodStop } from '../../../harness/harness-cli-command.js';
import { appendRunLedgerEntry, loadRunLedger } from '../../../self-implement/run-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { stateDirSourceForChild } from '../../../agent/identity-env.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POD-LAUNCH-REFUSAL-SAYS-WHY',
  title: 'Pod launch refusal reports reason and wait',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'run-ledger');
    function attempt(data?: Record<string, unknown>) {
      const runId = `run-${randomUUID()}`;
      if (data) appendRunLedgerEntry({ runId, event: 'pod-slot-incident', data }, dir);
      const loadLedger = () => loadRunLedger(runId, dir) ?? [];
      const classified = classifyHarnessPodExit({ status: 1 }, '', { runId, loadLedger, hasJobApplied: () => false, supervisorDecision: () => undefined, loadCheckpoint: () => null });
      const deps = { loadLedger, write: (entry: Parameters<typeof appendRunLedgerEntry>[0]) => appendRunLedgerEntry(entry, dir) };
      const wrote = recordHarnessPodStop(runId, 1, classified, '', deps);
      const again = recordHarnessPodStop(runId, 1, classified, '', deps);
      return { wrote, again, count: loadLedger().filter(row => row.event === 'stop').length, cause: loadLedger().find(row => row.event === 'stop')?.data.cause };
    }
    const refused = attempt({ reasonCode: 'no-free-slot', waitedMs: 150000 });
    // Vary each incident field independently: the recorded stop must follow that row,
    // rather than a constant, another run, or a value inferred from the exit status.
    const differentReason = attempt({ reasonCode: 'capacity', waitedMs: 150000 });
    const differentWait = attempt({ reasonCode: 'no-free-slot', waitedMs: 420000 });
    const missing = attempt();
    const cancelled = attempt({ reasonCode: 'no-free-slot', waitedMs: 60000, abortReason: 'caller cancelled' });
    const zero = attempt({ reasonCode: 'memory-capacity', waitedMs: 0 });
    const invalid = attempt({ reasonCode: '', waitedMs: -1 });
    const errors: string[] = [];
    if (refused.again || refused.count !== 1) errors.push(`duplicate: ${JSON.stringify(refused)}`);
    if (zero.cause !== 'Pod exit 1: no-launch — reason: memory-capacity; waited: 0 minutes') errors.push(`zero: ${JSON.stringify(zero)}`);
    if (invalid.cause !== 'Pod exit 1: no-launch — reason: unknown; waited: unknown') errors.push(`invalid: ${JSON.stringify(invalid)}`);
    if (!refused.wrote || !differentReason.wrote || !differentWait.wrote || refused.cause !== 'Pod exit 1: no-launch — reason: no-free-slot; waited: 2.5 minutes' || differentReason.cause !== 'Pod exit 1: no-launch — reason: capacity; waited: 2.5 minutes' || differentWait.cause !== 'Pod exit 1: no-launch — reason: no-free-slot; waited: 7 minutes') errors.push(`C1-incident-fields: ${JSON.stringify({ refused, differentReason, differentWait })}`);
    if (missing.cause !== 'Pod exit 1: no-launch — reason: unknown; waited: unknown') errors.push(`E1: ${JSON.stringify(missing)}`);
    if (cancelled.cause !== 'Pod exit 1: no-launch — reason: caller cancelled; waited: 1 minutes') errors.push(`E2: ${JSON.stringify(cancelled)}`);
    // Enter through the harness CLI. Only the orchestrator process and its external pool,
    // clock and kubectl devices are faked; the Pod slot producer writes its own incident.
    const root = join(ctx.universeRoot, 'launch');
    const runId = `run-${randomUUID()}`;
    const envKeys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_TA_PREFLIGHT_RECEIPT', 'ELANOUS_TA_PREFLIGHT_SHA256', 'ELANOUS_LAUNCH_HOLD_FILE', 'ELANOUS_POD_SLOT_ID'] as const;
    const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    const previousConfig = getElanousConfigDirOverride();
    const previousConfigSource = getElanousConfigDirOverrideSource();
    const previousExit = process.exitCode;
    const previousError = console.error;
    const previousLog = console.log;
    const output: string[] = [];
    const statusOutput: string[] = [];
    let kubectlCalls = 0;
    let clock = 1_000;
    const controller = new AbortController();
    const pool = {
      members: [{ context: 'sim-host', capacity: 1, k3dCluster: 'sim-host' }],
      tryAcquire: (_skip: unknown, onEmpty: (reason: string) => void) => { onEmpty('no free slot'); return null; },
      release: () => {}, snapshot: () => ({ 'sim-host': 1 }),
    };
    try {
      setElanousConfigDir(root);
      process.env.ELANOUS_STATE_DIR = root;
      process.env.ELANOUS_STATE_DIR_SOURCE = stateDirSourceForChild(root);
      mkdirSync(join(root, 'logs'), { recursive: true });
      const receipt = JSON.stringify({ kind: 'ta-preflight', createdAt: new Date().toISOString(), target: { cell: 'sim-cell' }, report: { overall: 'READY' } });
      process.env.ELANOUS_POD_SLOT_ID = 'sim-cell';
      process.env.ELANOUS_LAUNCH_HOLD_FILE = join(root, 'no-hold');
      process.env.ELANOUS_TA_PREFLIGHT_RECEIPT = join(root, 'preflight.json');
      process.env.ELANOUS_TA_PREFLIGHT_SHA256 = createHash('sha256').update(receipt).digest('hex');
      writeFileSync(process.env.ELANOUS_TA_PREFLIGHT_RECEIPT, receipt);
      const logs = new LogStore(join(root, 'logs', 'logs.db'));
      logs.close();
      console.error = (...args: unknown[]) => { output.push(args.map(String).join(' ')); };
      const dispatch = spyOn(podDispatch, 'dispatchHarnessOnPod').mockImplementation((async (_input: Parameters<typeof podDispatch.dispatchHarnessOnPod>[0], callbacks: Parameters<typeof podDispatch.dispatchHarnessOnPod>[1]) => {
        const result = await podSelfImplementSpawn({
          kubectl: () => { kubectlCalls++; return { status: 1, stdout: '', stderr: 'unexpected kubectl' }; },
          pool: pool as never, pollMs: 0, now: () => clock,
          sleep: async () => { clock += 150_000; controller.abort(); },
          credentials: () => ({ elanousAuth: '{}', codexAuth: '{}', ghToken: 'fake' }),
          env: { NODE_ENV: 'test', ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root), ELANOUS_RUN_ID: runId },
        })({ feature: 'slot refusal', spaceId: 'sim-refusal', signal: controller.signal }).done;
        callbacks?.onOutput?.(`[self-dev] 1 goal 병렬 실행 · run ${runId}\n${JSON.stringify([{ error: result.error }])}\n`);
        return 1;
      }) as typeof podDispatch.dispatchHarnessOnPod);
      try {
        const program = new Command().exitOverride();
        installHarnessCliCommand(program, { registerSink: async () => {}, resolveSurface: async () => 'harness', say: async () => {},
          launchGate: { readBudget: async () => ({ action: 'proceed', reasons: ['within budget'] }), activeRuns: () => [] },
          podDispatchTask: async () => ({ cardId: 'sim', mode: 'observe', decisions: {} as never }) });
        process.exitCode = 0;
        await program.parseAsync(['node', 'elanous', 'harness', 'say', 'slot refusal', '--substrate', 'pod', '--pod-pool', 'sim-host:1']);
        console.log = (...args: unknown[]) => { statusOutput.push(args.map(String).join(' ')); };
        process.exitCode = 0;
        await program.parseAsync(['node', 'elanous', 'harness', 'status', runId]);
        if (process.exitCode !== 0) errors.push(`status-exit: ${process.exitCode}`);
      } finally { dispatch.mockRestore(); }
      const rows = loadRunLedger(runId, join(root, 'run-ledger')) ?? [];
      const incident = rows.find(row => row.event === 'pod-slot-incident');
      const stop = rows.find(row => row.event === 'stop');
      if (incident?.data.reasonCode !== 'no-free-slot' || incident.data.waitedMs !== 150_000 || kubectlCalls !== 0)
        errors.push(`real-slot: ${JSON.stringify({ incident, kubectlCalls })}`);
      if (stop?.data.cause !== 'Pod exit 1: no-launch — reason: no-free-slot; waited: 2.5 minutes')
        errors.push(`real-stop: ${JSON.stringify(stop)}`);
      if (!incident || typeof incident.data.reasonCode !== 'string' || typeof incident.data.waitedMs !== 'number' || stop?.data.cause !== `Pod exit 1: no-launch — reason: ${incident.data.reasonCode}; waited: ${incident.data.waitedMs / 60000} minutes`) errors.push(`C1-stop-copies-incident: ${JSON.stringify({ incident, stop })}`);
      if (!output.includes('Pod exit 1: no-launch — reason: no-free-slot; waited: 2.5 minutes'))
        errors.push(`visible-status: ${JSON.stringify(output)}`);
      if (!statusOutput.includes(`Run ${runId}: Pod exit 1: no-launch — reason: no-free-slot; waited: 2.5 minutes`))
        errors.push(`harness-status: ${JSON.stringify(statusOutput)}`);

      // A directory at the ledger file path makes the real file read fail, even as root.
      const unreadableId = `unreadable-${randomUUID()}`;
      mkdirSync(join(root, 'run-ledger', `${unreadableId}.jsonl`));
      const unreadOutput: string[] = [];
      const unreadErrors: string[] = [];
      console.log = (...args: unknown[]) => { unreadOutput.push(args.map(String).join(' ')); };
      console.error = (...args: unknown[]) => { unreadErrors.push(args.map(String).join(' ')); };
      process.exitCode = 0;
      const unreadProgram = new Command();
      installHarnessCliCommand(unreadProgram, { registerSink: async () => {}, resolveSurface: async () => 'harness' });
      await unreadProgram.parseAsync(['node', 'elanous', 'harness', 'status', unreadableId]);
      if (process.exitCode !== 1 || unreadOutput.length !== 0 ||
          !unreadErrors.some(line => line.startsWith(`Run ${unreadableId}: could not read terminal status: unable to read run ledger `)))
        errors.push(`unreadable-status: ${JSON.stringify({ exit: process.exitCode, output: unreadOutput, errors: unreadErrors })}`);
    } finally {
      if (previousConfig === undefined) resetElanousConfigDir();
      else setElanousConfigDir(previousConfig, previousConfigSource);
      console.log = previousLog;
      console.error = previousError;
      process.exitCode = previousExit;
      for (const key of envKeys) { if (previousEnv[key] === undefined) delete process.env[key]; else process.env[key] = previousEnv[key]; }
    }
    if (errors.length) return simWorldFailure(errors.join('; '), 'stop record did not report refusal');
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
    return { ok: true };
  },
}];
