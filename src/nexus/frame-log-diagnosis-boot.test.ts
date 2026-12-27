import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { openSurfaceEventsDb } from '../domains/surface-events.js';
import { LogStore } from '../mss/logging/log-store.js';
import { setPtyManifestDbPathForTesting, upsertPtyManifest, updatePtyManifestFrame } from '../pty-shell/pty-manifest.js';
import { setTestStateRoot } from './paths.js';
import { runNexus } from './index.js';

test('Nexus diagnoses a real frame once and records nothing after release', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nexus-diagnosis-boot-')));
  const previousState = process.env.ELANOUS_STATE_DIR;
  let nexus: Awaited<ReturnType<typeof runNexus>> | undefined;
  const addFrame = (id: string) => {
    const now = Date.now();
    upsertPtyManifest({ id, kind: 'pty', cmd: 'fixture', startedAt: now, now });
    updatePtyManifestFrame(id, () => 'Proceed with deploy? (y/n)', now);
  };
  try {
    process.env.ELANOUS_STATE_DIR = root;
    setElanousConfigDir(root);
    setTestStateRoot(root);
    setPtyManifestDbPathForTesting(join(root, 'pty-manifest.sqlite'));
    new LogStore().close();
    addFrame('pty:diagnosis-proof');
    nexus = await runNexus({
      detachForTesting: true, skipHttpServer: true, skipRuntimeApi: true,
      skipSupervisor: false, mcpEnabled: false, skipEnvMigration: true,
      skipRestoreFromPending: true, registerDaemonTab: false, registerSettingsTab: false,
      skipPushcutChannel: true, skipPwaChannel: true, skipTelegramChannel: true,
      skipDiscordChannel: true, skipTerminalChannel: true, skipIntentPrediction: true,
      cleanGhostTailscaleServeFn: async () => {}, toolCwd: root,
    });
    expect(nexus).toBeDefined();
    const db = openSurfaceEventsDb();
    try {
      const rows = () => db.query("SELECT summary, refs, importance FROM events WHERE surface = 'ext:react-diagnosis' AND kind = 'drift'").all() as Array<{ summary: string; refs: string; importance: number }>;
      const deadline = Date.now() + 15_000;
      while (rows().length === 0 && Date.now() < deadline) await Bun.sleep(100);
      expect(rows()).toHaveLength(1);
      expect(rows()[0]?.summary).toContain('[drift:blocked-uninstrumented]');
      expect(rows()[0]?.importance).toBe(7);
      expect(JSON.parse(rows()[0]!.refs)).toMatchObject({ surfaceId: 'pty:diagnosis-proof', verdict: 'blocked-uninstrumented' });
      await Bun.sleep(5_500);
      expect(rows()).toHaveLength(1);
      nexus?.release();
      nexus = undefined;
      addFrame('pty:after-release');
      await Bun.sleep(5_500);
      expect(rows()).toHaveLength(1);
    } finally {
      db.close();
    }
  } finally {
    nexus?.release();
    setPtyManifestDbPathForTesting(null);
    setTestStateRoot(null);
    resetElanousConfigDir();
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousState;
    rmSync(root, { recursive: true, force: true });
  }
}, 45_000);
