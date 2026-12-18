// DOCTOR-CONTRACT-CLI-TRIGGER (T2) — the REAL daemon start path: `runNexus` boots and, from its own wiring, starts
// `elanous doctor --upgrade --json` through the spawn boundary (#47812 r1 must ②a). The scene
// src/ux-sim/sim-world/desktop/doctor-contract-cli-trigger.ts points here: a full Nexus boot is kept out of the sim runner process.
// Cutting the kick out of runNexus leaves `spawned` empty → this test goes RED.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runNexus } from './index.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { setTestStateRoot } from './paths.js';
import { DOCTOR_UPGRADE_ARGS } from '../cli/doctor-contract-kick.js';
import * as edgeCreatorNightly from '../ux-sim/edge-creator-nightly.js';

const startNightlyScheduler = edgeCreatorNightly.startEdgeCreatorNightlyScheduler;
let restoreNightlyScheduler: () => void;
beforeEach(() => {
  const scheduler = spyOn(edgeCreatorNightly, 'startEdgeCreatorNightlyScheduler')
    .mockImplementation(deps => startNightlyScheduler({ ...deps, enabled: false }));
  restoreNightlyScheduler = () => scheduler.mockRestore();
});
afterEach(() => { restoreNightlyScheduler(); });

test('real Nexus boot starts one detached `doctor --upgrade --json` through its own daemon-start wiring', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nexus-doctor-contract-kick-')));
  const contractDir = join(root, 'doctor-contract');
  mkdirSync(contractDir, { recursive: true });
  const spawned: (readonly string[])[] = [];
  let nexus: Awaited<ReturnType<typeof runNexus>> | undefined;
  try {
    setElanousConfigDir(root);
    setTestStateRoot(root);
    writeFileSync(join(root, 'acp-token'), 'configured-token-xxxxxxxxxxxxxxxxxxxx\n');
    nexus = await runNexus({
      detachForTesting: true, skipHttpServer: false, skipRuntimeApi: false,
      skipSupervisor: true, mcpEnabled: false, skipEnvMigration: true,
      skipRestoreFromPending: true, registerDaemonTab: false, registerSettingsTab: false,
      skipPushcutChannel: true, skipPwaChannel: true, skipTelegramChannel: true,
      skipDiscordChannel: true, skipTerminalChannel: true, skipIntentPrediction: true,
      cleanGhostTailscaleServeFn: async () => {}, toolCwd: root,
      httpStartPort: 52000 + Math.floor(Math.random() * 1000), // 출처: #47812 r1 must ②a — index.test.ts 부트와 겹치지 않는 임의 포트 대역
      // a Windows CLI installation with no contract record: pwsh-runtime is pending → the daemon start kicks one child
      doctorContractKick: { configDir: contractDir, platform: 'win32', delayMs: 0, spawnDetached: async (args) => { spawned.push(args); } },
    });
    if (!nexus?.httpServer) throw new Error('Nexus did not bind');
    const until = Date.now() + 5_000; // 출처: #47812 r1 must ②a — 0 ms 타이머 뒤 동적 import 세 개를 기다리는 상한
    while (!spawned.length && Date.now() < until) await new Promise(r => setTimeout(r, 20)); // 출처: #47812 — 짧은 폴링 간격
    expect(spawned).toEqual([DOCTOR_UPGRADE_ARGS]);
  } finally {
    nexus?.release();
    resetElanousConfigDir();
    setTestStateRoot(null);
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000); // 출처: #47812 r1 must ②a — 실제 Nexus 부트 상한(index.test.ts 부트 20 s 와 같은 꼴)
