import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { openRecipeStore, runWithRecipe, type RecipeDriver } from '../../graph-runner/capability-providers/computer-use-recipe.js';
import { readPlay } from '../../graph-v2/play/play.js';
import { parseScreenRecordings, recordedBrainHost } from '../../graph-v2/play/screen-recording.js';
import { runOutputFirstCard } from '../../rtcu/output-first-card.js';
import * as edgeCreatorNightly from '../../ux-sim/edge-creator-nightly.js';
import { runNexus } from '../index.js';
import { setTestStateRoot } from '../paths.js';
import { createOutputCardActionDeps, OUTPUT_CARD_ACTION_PATH } from './output-card-handler.js';

const OWNER_TOKEN = 'test-output-card-boot-token-123456';
const startNightlyScheduler = edgeCreatorNightly.startEdgeCreatorNightlyScheduler;
let restoreNightlyScheduler: () => void;

beforeEach(() => {
  const scheduler = spyOn(edgeCreatorNightly, 'startEdgeCreatorNightlyScheduler')
    .mockImplementation(deps => startNightlyScheduler({ ...deps, enabled: false }));
  restoreNightlyScheduler = () => scheduler.mockRestore();
});

afterEach(() => {
  restoreNightlyScheduler();
});

test('real Nexus boot wires outputCardActionDeps for both replay and recapture POSTs', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nexus-output-card-boot-')));
  let nexus: Awaited<ReturnType<typeof runNexus>> | undefined;
  try {
    setElanousConfigDir(root);
    setTestStateRoot(root);
    writeFileSync(join(root, 'acp-token'), `${OWNER_TOKEN}\n`);

    const [settings] = parseScreenRecordings(readFileSync(join(import.meta.dir,
      '../../graph-v2/play/fixtures/weave-screen-action.screen.json'), 'utf8'));
    const run = 'boot-replay-run-1';
    const recording = { ...settings!, id: run, lines: [settings!.lines[0]!.split(' #')[0]!] };
    const app = recording.targetApp;
    const ref = { graph: 'boot-graph', run, node: 'hand' };
    const { host } = recordedBrainHost(recording);
    const card = await runOutputFirstCard({ say: 'Open display settings', app }, ref, { host, focus: { current: () => app } });
    expect(card.status).toBe('done');

    const rtcuRoot = join(root, 'rtcu');
    const storeDir = join(rtcuRoot, 'recipes');
    const store = await openRecipeStore(storeDir);
    let title = 'Settings';
    const driver: RecipeDriver = {
      mode: 'dry-run',
      async observe() {
        return { app, title, elements: [{ layer: 'ax', role: 'button', name: 'Display', box: { x: 110, y: 38, w: 20, h: 20 } }] };
      },
      async perform() { title = 'Display'; },
    };
    const learned = await runWithRecipe({ goal: card.title, target_app: card.app }, {
      store, driver, scenario: run, now: Date.now, planner: async () => ({ ok: true, lines: recording.lines }),
    });
    expect(learned.recipeSaved).toBe(true);

    mkdirSync(join(rtcuRoot, 'recordings'), { recursive: true });
    writeFileSync(join(rtcuRoot, 'recordings', `${run}.json`), JSON.stringify(recording));

    nexus = await runNexus({
      detachForTesting: true,
      skipHttpServer: false,
      skipRuntimeApi: false,
      skipSupervisor: true,
      mcpEnabled: false,
      skipEnvMigration: true,
      skipRestoreFromPending: true,
      registerDaemonTab: false,
      registerSettingsTab: false,
      skipPushcutChannel: true,
      skipPwaChannel: true,
      skipTelegramChannel: true,
      skipDiscordChannel: true,
      skipTerminalChannel: true,
      skipIntentPrediction: true,
      cleanGhostTailscaleServeFn: async () => {},
      toolCwd: root,
      httpStartPort: 49_000 + Math.floor(Math.random() * 2_000),
    });
    if (!nexus?.httpServer) throw new Error('Nexus HTTP server did not start');
    const url = `${nexus.httpServer.url}${OUTPUT_CARD_ACTION_PATH}`;
    const post = (event: unknown) => fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${OWNER_TOKEN}` },
      body: JSON.stringify({ card, event }),
    });

    // Missing motion frame is rejected (409), never replay_not_wired (503).
    const missingFrameRes = await post({ replay: true, runId: run });
    expect(missingFrameRes.status).toBe(409);
    const missingBody = await missingFrameRes.json() as { error: string };
    expect(missingBody.error).toBe('replay_rejected');

    // Write unmasked motion frame -> replay POST succeeds (200) with captureBlocked: true.
    mkdirSync(join(rtcuRoot, 'motion-frames'), { recursive: true });
    const frameFile = join(rtcuRoot, 'motion-frames', `${run}.json`);
    writeFileSync(frameFile, JSON.stringify({
      app,
      width: 1,
      height: 1,
      pixels: [255, 255, 255, 255],
      regions: [{ kind: 'field', role: 'password', rect: [0, 0, 1, 1] }],
    }));

    // The trusted desktop project is read at replay time, not captured at daemon startup.
    let selectedProject: string | null = root;
    const deps = createOutputCardActionDeps(rtcuRoot, () => selectedProject);
    expect((await deps.replay!(card, { replay: true, runId: run })).project).toBe(root);
    selectedProject = null;
    expect((await deps.replay!(card, { replay: true, runId: run })).project).toBeUndefined();

    const replayRes = await post({ replay: true, runId: run });
    expect(replayRes.status).toBe(200);
    const replayBody = await replayRes.json() as { runId: string; playId: string; captureBlocked: boolean };
    expect(replayBody.runId).toBe(run);
    expect(replayBody.playId).toBe(`${run}-play`);
    expect(replayBody.captureBlocked).toBe(true);
    expect(readPlay(rtcuRoot, `${run}-play`)?.status).toBe('done');

    // Reinforce mask -> recapture POST succeeds (200) with captureBlocked: false.
    writeFileSync(frameFile, JSON.stringify({
      app,
      width: 1,
      height: 1,
      pixels: [0, 0, 0, 0],
      regions: [{ kind: 'field', role: 'password', rect: [0, 0, 1, 1] }],
    }));

    const recaptureRes = await post({ recapture: true, runId: run });
    expect(recaptureRes.status).toBe(200);
    const recaptureBody = await recaptureRes.json() as { runId: string; captureBlocked: boolean };
    expect(recaptureBody.runId).toBe(run);
    expect(recaptureBody.captureBlocked).toBe(false);

    const db = new Database(join(rtcuRoot, 'recipe-ledger.sqlite'), { readonly: true });
    try {
      const rows = db.query<{ kind: string; detail: string }, [string]>(
        'SELECT kind, detail FROM recipe_ledger WHERE run_id=? ORDER BY rowid',
      ).all(run);
      expect(rows.some(r => r.kind === 'motion-mask' && r.detail === 'replay')).toBe(true);
      expect(rows.some(r => r.kind === 'motion-mask' && r.detail === 'recapture')).toBe(true);
    } finally {
      db.close();
    }
  } finally {
    await nexus?.release();
    resetElanousConfigDir();
    setTestStateRoot(null);
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
