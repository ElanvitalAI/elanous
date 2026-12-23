import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { runNexus } from '../../../nexus/index.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { simWorldFailure, type SimWorldScenarioContext } from '../types.js';

export async function runCorefix(ctx: SimWorldScenarioContext, finding: number) {
  const root = join(ctx.universeRoot, `corefix-${finding}`);
  const path = join(root, 'nexus', 'worker-registry.sqlite');
  const writer = new WorkerRegistryStore(path, () => new Date('2000-01-01T00:00:00Z'));
  writer.upsertHost({ name: 'example' });
  writer.revokeHost('example');
  writer.appendEvent({ workerId: 'unregistered', type: 'output' });
  writer.registerWorker({ id: 'old-done', kind: 'cli' });
  writer.appendEvent({ workerId: 'old-done', type: 'output' });
  writer.deleteWorker('old-done');
  writer.appendEvent({ workerId: 'other', type: 'output' });
  const before = writer.eventsSince(0);
  const old = writer.capsuleEvents('old-done', 10);
  const count = (writer.db.query('SELECT COUNT(*) AS n FROM worker_watch').get() as { n: number }).n;
  writer.close();
  setElanousConfigDir(root);
  setTestStateRoot(root);
  let nexus: Awaited<ReturnType<typeof runNexus>>;
  try {
    nexus = await runNexus({ detachForTesting: true, skipHttpServer: false, skipRuntimeApi: false,
      noAuth: true, httpStartPort: 0, skipSupervisor: true, mcpEnabled: false,
      skipRestoreFromPending: true, skipEnvMigration: true, registerDaemonTab: false,
      registerSettingsTab: false, skipPushcutChannel: true, skipPwaChannel: true,
      skipTelegramChannel: true, skipDiscordChannel: true, skipTerminalChannel: true,
      skipIntentPrediction: true, warmCapturedEnvForTesting: () => {}, doctorContractKick: { configDir: root, spawnDetached: async () => {} },
      cleanGhostTailscaleServeFn: async () => {}, toolCwd: root });
    if (!nexus?.httpServer) return simWorldFailure('Nexus did not start');
    const reader = new WorkerRegistryStore(path);
    try {
      const afterCount = (reader.db.query('SELECT COUNT(*) AS n FROM worker_watch').get() as { n: number }).n;
      if (afterCount >= count) return simWorldFailure('Nexus startup did not compact finished rows');
      if (finding === 2 && (JSON.stringify(reader.eventsSince(0)) !== JSON.stringify(before)
        || JSON.stringify(reader.capsuleEvents('old-done', 10)) !== JSON.stringify(old)
        || JSON.stringify(reader.watchNext(before[2]!.seq)) !== JSON.stringify(before[3]))) {
        return simWorldFailure('history or reconnect changed after compaction');
      }
      if (finding === 3) {
        const live = reader.db.query('SELECT worker_id FROM worker_watch').all() as { worker_id: string }[];
        const preserved = before.filter(e => e.workerId === 'host:example' || e.workerId === 'unregistered');
        if (live.filter(e => e.worker_id === 'host:example' || e.worker_id === 'unregistered').length !== preserved.length)
          return simWorldFailure('host or unregistered events were compacted');
      }
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1, timeMs: 1 });
      return { ok: true as const };
    } finally { reader.close(); }
  } finally {
    await nexus?.release();
    setTestStateRoot(null);
    resetElanousConfigDir();
  }
}
