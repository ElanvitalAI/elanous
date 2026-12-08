// ELS-TILE-OFFICIAL — tile/stage modes are first-class els features.
//
// The scene drives the REAL code paths on every done-when line and compares against
// independent literals (never values read back from the product at runtime):
//   · `els --help` + `els tile --help` — real dev-bin CLI processes spawned with an isolated
//     test state root under ctx.universeRoot (시험 우주): the run-verified els, not a fixture.
//   · 내부 문서 `MANUAL-els-tile-view` · 내부 문서 `ELS-TILE-STAGE` ·
//     내부 문서 `REFERENCES` — read from the checkout; unreadable ⇒ FAIL, never PASS.
//   · Side-tab entry — the real createAttachApp over a fake els server device stored in
//     ctx.universeRoot: ctrl+b t enters the tile grid, Enter zooms back with the toggle hint.
//   · Feed-format contract · UX wording · FU board — the real verifyTileOfficialSupport
//     fail-closed verifier plus scene-level literal checks; the FU board holds exactly four
//     deferrable tracks (원격 · 15패인 · fps 소크 · 크기 다듬기), no extra entries.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAttachApp } from '../../../els/attach-app.js';
import type { AttachHandlers, Attached } from '../../../els/attach-client.js';
import type { ElsResult } from '../../../els/core.js';
import {
  TILE_OFFICIAL_FU_TRACKS,
  TILE_OFFICIAL_UX_COPY,
  verifyTileOfficialSupport,
  type SidetabTileEntryCheck,
} from '../../../els/tile-official.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const stripAnsi = (text: string): string => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

// Independent literals: option tokens the official support must expose in the CLI help.
const HELP_TOKENS = [
  'tile',
  'live grid',
  '--stage',
  '--feed',
  '--grid',
  '--all',
  '--spaces',
  '--active',
  '--no-remote',
  '--auto-page',
] as const;
// Independent literals: the FU board is exactly these four tracks, independently deferrable.
const FU_TRACK_IDS = ['remote-live', 'fifteen-panes', 'fps-soak', 'resize-polish'] as const;
// Independent literals: the four FU topics as documented (원격 · 15패인 · fps 소크 · 크기 다듬기).
const FU_DOC_KEYWORDS = ['원격', '15패인', 'fps 소크', '크기 다듬기'] as const;
// Independent literals: feed-contract fields the stage doc must name.
const STAGE_DOC_FIELDS = [
  '--stage',
  '--feed',
  'spotlightPane',
  'spotlightMs',
  'verdictPane',
  'receipt',
  'consensus',
  'layout',
  'REFERENCES.md',
] as const;
// Independent literals: REFERENCES.md absorbed projects and absorption principles.
const REFERENCES_MARKERS = [
  'herdr',
  'tmux',
  'vtm',
  'bubbletea',
  'lipgloss',
  'notcurses',
  'textual',
  'parseStageFeed',
  'fitCells',
  'key-bindings.ts',
] as const;

interface SidetabDrive extends SidetabTileEntryCheck {
  readonly initialText: string;
  readonly tileText: string;
  readonly afterZoomText: string;
}

// Fake els server device: workspace w1 with two panes (shell · agent) stored as files in the
// universe root; createAttachApp reads it through the real request/attach deps.
function writeFakeElsServer(elsServer: string): void {
  mkdirSync(elsServer, { recursive: true });
  writeFileSync(
    join(elsServer, 'listing.json'),
    JSON.stringify({
      workspaces: [{ id: 'w1', name: 'name-w1' }],
      tabs: [
        { id: 't1', workspaceId: 'w1' },
        { id: 't2', workspaceId: 'w1' },
      ],
      panes: [
        { address: 'w1/t1/p1', workspace: 'name-w1', pane: 'p1', title: 'shell', state: 'working' },
        { address: 'w1/t2/p2', workspace: 'name-w1', pane: 'p2', title: 'agent', state: 'idle' },
      ],
    }),
  );
  writeFileSync(join(elsServer, 'pane-screen.txt'), '[screen 40x8]\n$ ready');
}

// Drive the side-tab tile entry through the real attach app: ctrl+b t enters the tile grid,
// Enter zooms back into the focused pane with the `ctrl+b t back to tile` hint on the status line.
async function driveSidetabTileEntry(elsServer: string): Promise<SidetabDrive> {
  const listing = readFileSync(join(elsServer, 'listing.json'), 'utf8');
  const paneScreen = readFileSync(join(elsServer, 'pane-screen.txt'), 'utf8');
  const writes: string[] = [];
  const attachments: Array<{ pane: string; handlers: AttachHandlers; detached: boolean }> = [];
  const app = createAttachApp({
    request: async (req): Promise<ElsResult> => {
      if (req.op === 'ls') return { exitCode: 0, message: listing };
      if (req.op === 'tile-frame') return { exitCode: 0, message: paneScreen };
      return { exitCode: 0, message: '' };
    },
    attach: (pane, _size, handlers): Attached => {
      const entry = { pane, handlers, detached: false };
      attachments.push(entry);
      return {
        input: () => {},
        resize: () => {},
        scroll: () => {},
        detach: () => {
          entry.detached = true;
        },
      };
    },
    write: (text) => {
      writes.push(text);
    },
    size: () => ({ cols: 120, rows: 30 }),
    cwd: '/work/demo',
    env: { SHELL: '/bin/sh' },
    setInterval: () => 0,
    clearInterval: () => {},
    pollMs: 1000,
    chatCommand: ['/opt/elanous/bin/elanous'],
    memory: { load: () => ({ sidebar: true }), save: () => {} },
    sidebar: true,
  });

  await app.start('p1');
  const initialText = stripAnsi(writes.at(-1) ?? '');
  if (!initialText.includes('new · menu')) {
    app.key('\u0002q');
    await app.done;
    return { entered: false, tileScreen: initialText, zoomedBack: false, backHint: false, initialText, tileText: initialText, afterZoomText: initialText };
  }

  app.key('\u0002t');
  const tileText = stripAnsi(writes.at(-1) ?? '');
  const entered =
    tileText.includes('TILE name-w1') &&
    tileText.includes('2 panes') &&
    tileText.includes('arrows/hjkl focus') &&
    tileText.includes('shell') &&
    tileText.includes('agent');

  app.key('\r');
  const afterZoomText = stripAnsi(writes.at(-1) ?? '');
  const zoomedBack = afterZoomText.includes('new · menu');
  const backHint = afterZoomText.includes('ctrl+b t back to tile');

  app.key('\u0002q');
  await app.done;

  return { entered, tileScreen: tileText, zoomedBack, backHint, initialText, tileText, afterZoomText };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-TILE-OFFICIAL',
    title: 'Tile/stage modes are first-class els features: CLI help, docs/manual, side-tab entry, feed contract, UX wording, REFERENCES absorption, FU 4 tracks',
    async run(ctx) {
      const failures: string[] = [];
      const elsServer = join(ctx.universeRoot, 'els-server');
      writeFakeElsServer(elsServer);

      // 1. Run the updated els in the test environment and capture its help output.
      const cliState = join(ctx.universeRoot, 'cli-state');
      mkdirSync(cliState, { recursive: true });
      const helpEnv = { NODE_ENV: 'development', NO_COLOR: '1', COLUMNS: '200' };
      const sideHelp = await simCli(['side', '--help'], {
        mode: 'spawn',
        allowPaths: [['side']],
        stateRoot: cliState,
        cwd: cliState,
        env: helpEnv,
        timeoutMs: 60_000,
      });
      const tileHelp = await simCli(['side', 'tile', '--help'], {
        mode: 'spawn',
        allowPaths: [['side', 'tile']],
        stateRoot: cliState,
        cwd: cliState,
        env: helpEnv,
        timeoutMs: 60_000,
      });
      if (sideHelp.exitCode !== 0) failures.push(`els-help-run-failed: side --help exited ${sideHelp.exitCode}`);
      if (tileHelp.exitCode !== 0) failures.push(`els-help-run-failed: side tile --help exited ${tileHelp.exitCode}`);

      const combinedHelp = `${sideHelp.stdout}\n${tileHelp.stdout}`;
      for (const token of HELP_TOKENS) {
        if (!combinedHelp.includes(token)) failures.push(`help-missing: ${token}`);
      }

      // 2. Official-support documents (manual · stage contract · absorbed references).
      const readDoc = (rel: string): string => readFileSync(join(REPO_ROOT, rel), 'utf8');
      let manual = '';
      let stageDoc = '';
      let references = '';
      try {
        manual = readDoc('docs/manual/MANUAL-els-tile-view.md');
      } catch (error) {
        failures.push(`manual-read-failed: ${(error as Error).message}`);
      }
      try {
        stageDoc = readDoc('docs/conductor/ELS-TILE-STAGE.md');
      } catch (error) {
        failures.push(`stage-doc-read-failed: ${(error as Error).message}`);
      }
      try {
        references = readDoc('docs/els-tile/REFERENCES.md');
      } catch (error) {
        failures.push(`references-read-failed: ${(error as Error).message}`);
      }
      if (manual) {
        for (const word of ['타일', '무대', 'ctrl+b t', ...FU_DOC_KEYWORDS]) {
          if (!manual.includes(word)) failures.push(`manual-missing: ${word}`);
        }
      }
      if (stageDoc) {
        for (const field of STAGE_DOC_FIELDS) {
          if (!stageDoc.includes(field)) failures.push(`stage-doc-missing: ${field}`);
        }
      }
      if (references) {
        for (const marker of REFERENCES_MARKERS) {
          if (!references.includes(marker)) failures.push(`references-missing: ${marker}`);
        }
      }

      // 3. Side-tab entry through the real attach app.
      const sidetab = await driveSidetabTileEntry(elsServer);
      if (!sidetab.entered) failures.push('sidetab-tile-entry-failed');
      if (!sidetab.zoomedBack) failures.push('sidetab-zoom-back-failed');
      if (!sidetab.backHint) failures.push('sidetab-back-hint-missing');

      // 4. User-facing UX wording (English) — canonical copy constants plus rendered strings.
      if (TILE_OFFICIAL_UX_COPY.sidetabToggleHint !== 'ctrl+b t back to tile') {
        failures.push(`ux-copy-mismatch: sidetabToggleHint=${TILE_OFFICIAL_UX_COPY.sidetabToggleHint}`);
      }
      if (!Object.values(TILE_OFFICIAL_UX_COPY).every((copy) => copy.length > 0)) {
        failures.push('ux-copy-missing');
      }

      // 5. FU board: exactly four deferrable tracks, no additional entries.
      if (TILE_OFFICIAL_FU_TRACKS.length !== 4) failures.push(`fu-track-count: ${TILE_OFFICIAL_FU_TRACKS.length}`);
      const fuIds = TILE_OFFICIAL_FU_TRACKS.map((track) => track.id);
      if (fuIds.join(',') !== FU_TRACK_IDS.join(',')) failures.push(`fu-track-ids: ${fuIds.join(',')}`);
      if (!TILE_OFFICIAL_FU_TRACKS.every((track) => track.deferrable)) failures.push('fu-track-not-deferrable');

      // 6. Fail-closed product verifier over the same real inputs.
      const receipt = await verifyTileOfficialSupport({
        sideHelpText: sideHelp.stdout,
        tileHelpText: tileHelp.stdout,
        readManual: () => readDoc('docs/manual/MANUAL-els-tile-view.md'),
        readStageDoc: () => readDoc('docs/conductor/ELS-TILE-STAGE.md'),
        readReferences: () => readDoc('docs/els-tile/REFERENCES.md'),
        checkSidetabEntry: async () => sidetab,
      });
      if (receipt.verdict !== 'PASS') failures.push(`verifier-verdict: ${receipt.verdict}`);
      failures.push(...receipt.failures);

      ctx.recorder.event('els-tile-official.support', {
        help: { sideExitCode: sideHelp.exitCode, tileExitCode: tileHelp.exitCode, cliStateRoot: cliState },
        docs: { manualChars: manual.length, stageDocChars: stageDoc.length, referencesChars: references.length },
        sidetab: { entered: sidetab.entered, zoomedBack: sidetab.zoomedBack, backHint: sidetab.backHint },
        fuTracksCount: receipt.fuTracksCount,
        verifierVerdict: receipt.verdict,
      });

      if (failures.length > 0) {
        return {
          ok: false,
          diff: `ELS-TILE-OFFICIAL official-support failures: ${failures.join(' | ')}`,
          reason: 'first-class tile/stage support is not fully verified in the test universe',
        };
      }
      return { ok: true };
    },
  },
];
