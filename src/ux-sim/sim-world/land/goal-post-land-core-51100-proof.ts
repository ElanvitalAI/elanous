import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { runNexus } from '../../../nexus/index.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-51100-PROOF',
  title: 'Worker watch retention through Nexus startup',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'watch-proof');
    const path = join(root, 'nexus', 'worker-registry.sqlite');
    const writer = new WorkerRegistryStore(path, () => new Date('2000-01-01T00:00:00Z'));
    try {
      writer.upsertHost({ name: 'example' });
      writer.revokeHost('example');
      writer.appendEvent({ workerId: 'unregistered', type: 'output' });
      writer.registerWorker({ id: 'old-done', kind: 'cli' });
      writer.appendEvent({ workerId: 'old-done', type: 'output' });
      writer.deleteWorker('old-done');
      writer.registerWorker({ id: 'active', kind: 'cli' });
      writer.appendEvent({ workerId: 'other', type: 'output' });
      const ids = writer.eventsSince(0).map(e => `${e.seq}:${e.workerId}:${e.type}`);
      if (JSON.stringify(ids) !== JSON.stringify(['1:host:example:host-upserted', '2:host:example:host-revoked', '3:unregistered:output', '4:old-done:registered', '5:old-done:output', '6:old-done:stopped', '7:active:registered', '8:other:output'])) return simWorldFailure('synthetic history setup failed');
    } finally { writer.close(); }
    setElanousConfigDir(root);
    setTestStateRoot(root);
    let nexus: Awaited<ReturnType<typeof runNexus>> | undefined;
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
        const live = reader.db.query('SELECT seq FROM worker_watch ORDER BY seq').all() as { seq: number }[];
        if (JSON.stringify(live.map(r => r.seq)) !== JSON.stringify([1, 2, 3, 7, 8])) return simWorldFailure('startup did not compact only completed-worker rows');
        const all = reader.eventsSince(0).map(e => `${e.seq}:${e.workerId}:${e.type}`);
        if (JSON.stringify(all) !== JSON.stringify(['1:host:example:host-upserted', '2:host:example:host-revoked', '3:unregistered:output', '4:old-done:registered', '5:old-done:output', '6:old-done:stopped', '7:active:registered', '8:other:output'])) return simWorldFailure('history changed after compaction');
        if (JSON.stringify(reader.capsuleEvents('old-done', 10).map(e => e.type)) !== JSON.stringify(['stopped', 'output', 'registered'])) return simWorldFailure('capsule history changed after compaction');
        if (reader.watchNext(3)?.seq !== 4 || reader.watchNext(4)?.seq !== 5 || reader.watchNext(6)?.seq !== 7 || reader.watchNext(8) !== undefined) return simWorldFailure('reconnect across compacted range failed');
        if (reader.getWorker('active')?.id !== 'active') return simWorldFailure('active worker was lost');
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1, timeMs: 1 });
        return { ok: true as const };
      } finally { reader.close(); }
    } finally {
      await nexus?.release();
      setTestStateRoot(null);
      resetElanousConfigDir();
    }
  },
}];
