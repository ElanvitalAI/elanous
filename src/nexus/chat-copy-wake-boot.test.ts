// CHAT-LOCKED-COPY: a person with no workflow and no installed graph said «off» while the server was away. The real service starts and finishes it by itself.
import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chatCopyStatePath, chatCopyStatus } from '../cli/chat-copy-run.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import * as edgeCreatorNightly from '../ux-sim/edge-creator-nightly.js';
import { installedGraphFiles } from '../graph-runner/plugin-graph-entry.js';
import * as discovery from '../workflow-runtime/discovery.js';
import { runNexus } from './index.js';
import { setTestStateRoot } from './paths.js';

test('with empty workflows the service still finishes an «off» of the chat copy', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nexus-chat-copy-wake-'))), stateDir = join(root, 'copy'), path = chatCopyStatePath(stateDir);
  const start = edgeCreatorNightly.startEdgeCreatorNightlyScheduler, nightly = spyOn(edgeCreatorNightly, 'startEdgeCreatorNightlyScheduler').mockImplementation(deps => start({ ...deps, enabled: false }));
  const redirect = process.env.GOOGLE_OAUTH_REDIRECT_URI; delete process.env.GOOGLE_OAUTH_REDIRECT_URI; // another test in this process may leave the word «undefined» there
  let nexus: Awaited<ReturnType<typeof runNexus>> | undefined, asked = 0;
  const none = spyOn(discovery, 'discoverWorkflows').mockReturnValue([]);
  try {
    setElanousConfigDir(root); setTestStateRoot(root);
    expect(installedGraphFiles()).toEqual([]); // the person of this test
    writeFileSync(join(root, 'acp-token'), 'configured-token-xxxxxxxxxxxxxxxxxxxx\n');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ version: 1, on: true, leaving: true, ticket: 'a', chats: {} }));
    nexus = await runNexus({
      detachForTesting: true, skipHttpServer: false, skipRuntimeApi: false, skipSupervisor: true, mcpEnabled: false, skipEnvMigration: true,
      skipRestoreFromPending: true, registerDaemonTab: false, registerSettingsTab: false, skipPushcutChannel: true, skipPwaChannel: true, skipTelegramChannel: true,
      skipDiscordChannel: true, skipTerminalChannel: true, skipIntentPrediction: true, cleanGhostTailscaleServeFn: async () => {}, toolCwd: root,
      httpStartPort: 53000 + Math.floor(Math.random() * 1000), // a free port of this test
      chatCopyWakeForTesting: { everyMs: 50, place: { base: 'http://127.0.0.1:59999', session: 'made-up', stateDir,
        fetchImpl: (async () => { asked += 1; return Response.json({ files: [], usedBytes: 0, limitBytes: 100 }); }) as unknown as typeof fetch } }, // source: #65433, an empty space
    });
    for (let i = 0; i < 250 && chatCopyStatus(stateDir).on; i++) await Bun.sleep(20); // wait-reason: the wake is a timer of the service
    expect(chatCopyStatus(stateDir).on).toBe(false);
    expect(asked).not.toBe(0);
    expect(none).toHaveBeenCalled(); // the service asked for workflows and has none
  } finally { await nexus?.release(); none.mockRestore(); if (redirect !== undefined) process.env.GOOGLE_OAUTH_REDIRECT_URI = redirect; nightly.mockRestore(); resetElanousConfigDir(); setTestStateRoot(null); rmSync(root, { recursive: true, force: true }); }
}, 30_000); // source: #65433, a start of the whole service
