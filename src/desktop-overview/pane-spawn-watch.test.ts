import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentEventEmitter } from '../agent-events/emit.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { setTestStateRoot } from '../nexus/paths.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { __stopDesktopPaneEventHostForTest } from './pane-events-host.js';
import { desktopPaneSpawnEnv } from './live-panes.js';

test('desktop pane spawn forwards a real emitter frame to worker_watch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pane-watch-'));
  setElanousConfigDir(root);
  setTestStateRoot(root);
  const store = new WorkerRegistryStore(join(root, 'nexus', 'worker-registry.sqlite'));
  try {
    const env = desktopPaneSpawnEnv('split-watch');
    const emitter = createAgentEventEmitter({ ws: env.ELANOUS_EVENT_WS!, socketPath: env.ELANOUS_EVENT_SOCKET!, pane: env.ELANOUS_EVENT_PANE! });
    emitter.seatState({ state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING' });
    await emitter.flush();
    expect(store.eventsSince(0).map(e => [e.workerId, e.type, e.toState])).toEqual([
      ['pane:desktop/split-watch', 'state', 'needs-approval'],
    ]);
  } finally {
    __stopDesktopPaneEventHostForTest();
    store.close();
    setTestStateRoot(null);
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});
