/**
 * ELS-TILE-OFFICIAL: first-class tile & stage mode contract, user-facing UX copy,
 * FU 4-track registry, and fail-closed verification helper for isolated test universes.
 */
import { drawTileFrame, parseStageFeed, stageRibbon, type TileInput } from './tile-view.js';

/** Canonical user-facing UX copy rules for first-class ELS tile & stage mode. */
export const TILE_OFFICIAL_UX_COPY = {
  readOnlyGrid: 'The tile grid is read-only; press Enter to zoom into a pane before typing.',
  detachVsClose: 'Press ctrl+b q to detach while panes keep running; closing a tab stops its process.',
  stagePresentationBoundary: 'Stage feed captions and receipts are presentation inputs, not verification proofs.',
  sidetabToggleHint: 'ctrl+b t back to tile',
} as const;

/** All documented JSON-lines fields accepted by `parseStageFeed`. */
export const TILE_FEED_CONTRACT_FIELDS = [
  'phase',
  'nodes',
  'spotlightPane',
  'spotlightMs',
  'spotlightCaption',
  'verdictPane',
  'receipt',
  'evidence',
  'votes',
  'consensus',
  'counters',
  'layout',
] as const;

export interface TileOfficialFuTrack {
  readonly id: 'remote-live' | 'fifteen-panes' | 'fps-soak' | 'resize-polish';
  readonly label: string;
  readonly summary: string;
  readonly deferrable: true;
}

/**
 * The 4 follow-up tracks bundled under ELS-TILE-OFFICIAL.
 * Each track is independently deferrable without creating additional checklist cells.
 */
export const TILE_OFFICIAL_FU_TRACKS: readonly TileOfficialFuTrack[] = [
  {
    id: 'remote-live',
    label: '원격 🌐 타일 라이브 화면',
    summary: 'Live remote tile screens with explicit offline state and zero local stall on timeout (ELS-TILE-REMOTE-LIVE).',
    deferrable: true,
  },
  {
    id: 'fifteen-panes',
    label: '15패인 확장',
    summary: 'High-density layout beyond the 12-tile (4x3) single-page cap.',
    deferrable: true,
  },
  {
    id: 'fps-soak',
    label: '장시간 fps 소크',
    summary: 'Sustained multi-pane refresh soak and burst-coalescing verification.',
    deferrable: true,
  },
  {
    id: 'resize-polish',
    label: '창 크기 다듬기',
    summary: 'Narrow-terminal and dynamic resize polish across CJK/emoji cell widths.',
    deferrable: true,
  },
] as const;

export interface SidetabTileEntryCheck {
  readonly entered: boolean;
  readonly tileScreen: string;
  readonly zoomedBack: boolean;
  readonly backHint: boolean;
}

export interface TileOfficialVerifyDeps {
  readonly sideHelpText: string;
  readonly tileHelpText: string;
  readonly readManual: () => string;
  readonly readStageDoc: () => string;
  readonly readReferences: () => string;
  readonly checkSidetabEntry: () => Promise<SidetabTileEntryCheck>;
}

export interface TileOfficialVerifyReceipt {
  readonly verdict: 'PASS' | 'FAIL';
  readonly helpChecked: boolean;
  readonly manualChecked: boolean;
  readonly referencesChecked: boolean;
  readonly sidetabEntered: boolean;
  readonly stageFeedVerified: boolean;
  readonly fuTracksCount: number;
  readonly failures: readonly string[];
}

const REQUIRED_HELP_TOKENS = ['tile', '--stage', '--feed', '--grid', '--all', '--spaces', '--active', '--no-remote', '--auto-page'] as const;
const REQUIRED_FU_KEYWORDS = ['원격', '15패인', 'fps 소크', '크기 다듬기'] as const;

/**
 * Fail-closed verifier for ELS-TILE-OFFICIAL:
 * checks CLI help, manuals, REFERENCES.md absorption, side-tab tile entry, stage feed contract, and FU 4-track listing.
 * Any missing/unreadable doc or failed side-tab entry records a failure and NEVER returns PASS.
 */
export async function verifyTileOfficialSupport(deps: TileOfficialVerifyDeps): Promise<TileOfficialVerifyReceipt> {
  const failures: string[] = [];

  const combinedHelp = `${deps.sideHelpText}\n${deps.tileHelpText}`;
  let helpChecked = true;
  for (const token of REQUIRED_HELP_TOKENS) {
    if (!combinedHelp.includes(token)) {
      helpChecked = false;
      failures.push(`help-missing-token:${token}`);
    }
  }

  let manualText = '';
  let stageDocText = '';
  let manualChecked = false;
  try {
    manualText = deps.readManual();
    if (manualText.trim().length < 200) failures.push('manual-too-short');
  } catch (error) {
    failures.push(`manual-read-failed:${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    stageDocText = deps.readStageDoc();
    if (stageDocText.trim().length < 200) failures.push('stage-doc-too-short');
  } catch (error) {
    failures.push(`stage-doc-read-failed:${error instanceof Error ? error.message : String(error)}`);
  }

  if (manualText && stageDocText) {
    const mergedDocs = `${manualText}\n${stageDocText}`;
    const missingFields = TILE_FEED_CONTRACT_FIELDS.filter((field) => !mergedDocs.includes(field));
    for (const field of missingFields) failures.push(`docs-missing-feed-field:${field}`);
    if (!mergedDocs.includes('ctrl+b t') && !mergedDocs.includes('Ctrl+B t')) failures.push('docs-missing-sidetab-entry');
    if (!mergedDocs.includes('REFERENCES.md')) failures.push('docs-missing-references-link');
    for (const kw of REQUIRED_FU_KEYWORDS) {
      if (!mergedDocs.includes(kw)) failures.push(`docs-missing-fu-track:${kw}`);
    }
    manualChecked = failures.filter((f) => f.startsWith('manual-') || f.startsWith('stage-doc-') || f.startsWith('docs-')).length === 0;
  }

  let referencesChecked = false;
  try {
    const refsText = deps.readReferences();
    if (!refsText.includes('herdr') || !refsText.includes('tmux')) {
      failures.push('references-missing-absorbed-projects');
    } else {
      referencesChecked = true;
    }
  } catch (error) {
    failures.push(`references-read-failed:${error instanceof Error ? error.message : String(error)}`);
  }

  let sidetabEntered = false;
  try {
    const entry = await deps.checkSidetabEntry();
    if (!entry.entered || !entry.tileScreen.includes('TILE')) {
      failures.push('sidetab-tile-entry-failed');
    } else if (!entry.zoomedBack || !entry.backHint) {
      failures.push('sidetab-tile-zoom-return-failed');
    } else {
      sidetabEntered = true;
    }
  } catch (error) {
    failures.push(`sidetab-tile-entry-threw:${error instanceof Error ? error.message : String(error)}`);
  }

  const sampleFeedLine = JSON.stringify({
    phase: 'verify',
    nodes: ['plan', 'build', 'verify'],
    spotlightPane: 'p1',
    spotlightMs: 5000, // Source: src/els/tile-view.ts (default spotlight duration)
    spotlightCaption: 'official tile check',
    verdictPane: 'p1',
    receipt: 'presentation receipt',
    evidence: 2,
    votes: [{ pane: 'p1', vote: 'HOLD' }],
    consensus: { label: 'status', value: 0.75 },
    counters: { agents: 2, models: 1, toolCalls: 4, cited: 2, elapsedMs: 12000 }, // Source: src/els/tile-view.ts (sample counter fixture)
    layout: { seq: 1, grid: '2x2', level: 'space' },
  });
  const parsed = parseStageFeed(`${sampleFeedLine}\n{broken-trailing-line`);
  const sampleTiles: readonly TileInput[] = [
    { pane: 'p1', title: 'shell', state: 'working', screen: '$ ready' },
    { pane: 'p2', title: 'agent', state: 'idle', screen: 'idle' },
  ];
  const ribbon = stageRibbon(parsed);
  const rendered = drawTileFrame({
    cols: 100,
    rows: 20,
    tiles: sampleTiles,
    focus: 0,
    grid: '2x2',
    stage: { ribbon, receipt: parsed?.receipt },
  });
  const stageFeedVerified = Boolean(
    parsed &&
    parsed.phase === 'verify' &&
    parsed.layout?.seq === 1 &&
    ribbon.includes('verify') &&
    rendered.includes('presentation receipt'),
  );
  if (!stageFeedVerified) failures.push('stage-feed-contract-failed');

  if (TILE_OFFICIAL_FU_TRACKS.length !== 4 || !TILE_OFFICIAL_FU_TRACKS.every((track) => track.deferrable)) {
    failures.push('fu-tracks-mismatch');
  }

  return {
    verdict: failures.length === 0 ? 'PASS' : 'FAIL',
    helpChecked,
    manualChecked,
    referencesChecked,
    sidetabEntered,
    stageFeedVerified,
    fuTracksCount: TILE_OFFICIAL_FU_TRACKS.length,
    failures,
  };
}
