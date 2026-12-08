import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentEventEmitter } from '../../agent-events/emit.js';
import {
  __stopDesktopPaneEventHostForTest, desktopPaneEventEnv, ensureDesktopPaneEventHost,
} from '../../desktop-overview/pane-events-host.js';
import { offDesktopPaneQuietly, registerDesktopPaneQuietly } from '../../desktop-overview/pane-world-actor.js';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../../elanous-config-dir.js';
import { readResourceLedger, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../resource-ledger/world-registry.js';
import { loadActorContractPolicy } from '../../worker/actor-register.js';

const roots: string[] = [];
afterEach(() => {
  __stopDesktopPaneEventHostForTest();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function waitUntil(check: () => boolean, limitMs: number): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for world ledger update');
    await delay(20);
  }
}

test('production pane-event ingestion coalesces rapid identical-state frames and refreshes persisted heartbeat after interval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pane-heartbeat-'));
  roots.push(root);
  const prevDir = getElanousConfigDirOverride();
  const prevSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);

  const ledgerPath = resourceLedgerPath(root);
  const { gapMs, refreshMs } = loadActorContractPolicy();
  const terminalId = 'split-heartbeat-1';
  const paneInstance = {};
  const ledgerEvents = () => readResourceLedger(ledgerPath);
  const paneActor = () => foldWorld(ledgerEvents(), new Date()).actors.find(
    (entry) => entry.kind === 'pane' && entry.id.startsWith(`pane:desktop/${terminalId}@`),
  );

  let skew = 0;
  const realNow = performance.now.bind(performance);
  const clock = spyOn(performance, 'now').mockImplementation(() => realNow() + skew);

  try {
    const socketPath = ensureDesktopPaneEventHost(root, 12);
    expect(socketPath).toBeTruthy();
    const env = desktopPaneEventEnv(terminalId, socketPath)!;
    const emitter = createAgentEventEmitter({
      ws: env.ELANOUS_EVENT_WS!,
      socketPath: env.ELANOUS_EVENT_SOCKET!,
      pane: env.ELANOUS_EVENT_PANE!,
      now: () => Date.now(),
    });

    registerDesktopPaneQuietly({ terminalId, cwd: root, launcher: 'claude' }, paneInstance);
    await waitUntil(() => paneActor()?.registered === true, gapMs * 5);
    const afterRegisterCount = ledgerEvents().length;

    // Two identical-state frames within min_heartbeat_gap_sec coalesce into one persisted write.
    emitter.state('working');
    emitter.state('working');
    await emitter.flush();
    await delay(gapMs + 150);
    await waitUntil(() => paneActor()?.meta.state === 'working', gapMs * 5);

    const firstStateCount = ledgerEvents().length;
    expect(firstStateCount).toBe(afterRegisterCount + 2);
    const firstHeartbeatAt = paneActor()!.heartbeatAt!;
    expect(firstHeartbeatAt).toBeTruthy();

    // Another identical-state frame after gapMs but before heartbeat_refresh_min is coalesced.
    emitter.state('working');
    await emitter.flush();
    await delay(50);
    expect(ledgerEvents()).toHaveLength(firstStateCount);
    expect(paneActor()!.heartbeatAt).toBe(firstHeartbeatAt);

    // An identical-state frame after heartbeat_refresh_min advances the persisted heartbeat despite unchanged state.
    skew = refreshMs + 1;
    await delay(15);
    emitter.state('working');
    await emitter.flush();
    await waitUntil(() => ledgerEvents().length > firstStateCount, gapMs * 5);

    const refreshed = paneActor()!;
    expect(refreshed.meta.state).toBe('working');
    expect(Date.parse(refreshed.heartbeatAt!)).toBeGreaterThan(Date.parse(firstHeartbeatAt));
    expect(ledgerEvents().at(-1)).toMatchObject({
      event: 'world-sweep',
      beats: { [refreshed.id]: refreshed.heartbeatAt },
    });
  } finally {
    clock.mockRestore();
    offDesktopPaneQuietly(terminalId, paneInstance);
    await delay(50);
    if (prevDir === undefined) resetElanousConfigDir();
    else setElanousConfigDir(prevDir, prevSource);
  }
}, 15_000);
