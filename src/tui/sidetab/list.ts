/** Compatibility entry point for existing Next TUI callers. Shared behavior lives in sidetab-core. */
export * from '../../sidetab-core/model.js';
import {
  formatSidetabLines as formatCoreSidetabLines,
  loadSidetabRows as loadCoreSidetabRows,
  type SidetabRow,
  type SidetabScope,
} from '../../sidetab-core/model.js';
import { listPtyManifestRowsWithoutScreens, readPtyManifestScreens } from '../../pty-shell/pty-manifest.js';
import { formatSidetabPeekLines } from './peek.js';
import { isAgentSidetabRow, withAgentStates } from './agent-state.js';

type PreviewSidetabRow = SidetabRow & { readonly previewSource?: string };

/** Attach the latest manifest snapshot without changing the shared row contract. */
export function loadSidetabRows(all = false, currentSessionId?: string, scopeOverrides?: Partial<SidetabScope>): SidetabRow[] {
  // One read per refresh, and stored screens only for the rows on the list (TUI-BUSY-CPU).
  const manifest = listPtyManifestRowsWithoutScreens();
  const rows = loadCoreSidetabRows(all, currentSessionId, scopeOverrides, manifest);
  const screens = readPtyManifestScreens(rows.map((row) => row.ptyId ?? row.id));
  const shown = new Map(manifest.flatMap((row) => { const screen = screens.get(row.id); return screen ? [[row.id, { ...row, ...screen }] as const] : []; }));
  const snapshots = new Map([...screens].map(([id, screen]) => [id, screen.snapshot || screen.frame] as const));
  return withAgentStates(withSidetabPreviewSources(rows, snapshots), shown);
}

/** Pair rows with their PTY snapshot tail. */
export function withSidetabPreviewSources(rows: readonly SidetabRow[], snapshots: ReadonlyMap<string, string>): PreviewSidetabRow[] {
  return rows.map((row) => ({
    ...row,
    // The current TUI's own snapshot is this screen, sidetab included: peeking it only mirrors the sidebar.
    previewSource: row.currentProcess ? '' : snapshots.get(row.id) ?? '',
  }));
}

/** Render the core list and reserve a bounded tail preview for the selected PTY row. */
export function formatSidetabLines(
  rows: readonly SidetabRow[],
  selected: number,
  width: number,
  height = Number.POSITIVE_INFINITY,
  mode: 'list' | 'new' = 'list',
): string[] {
  const selectedRow = rows[selected] as PreviewSidetabRow | undefined;
  // Agent PTYs are conversations. Give their selected row a longer live tail
  // while keeping the parent chat on screen and one selectable row visible.
  const agentSidechat = selectedRow !== undefined && isAgentSidetabRow(selectedRow);
  const previewLimit = agentSidechat
    ? Number.isFinite(height) ? Math.min(6, Math.max(0, Math.floor(height) - 6)) : 6
    : 3;
  const peekLines = mode === 'list' && selectedRow
    ? formatSidetabPeekLines(selectedRow.previewSource ?? '', width, previewLimit)
    : [];
  if (peekLines.length === 0) return formatCoreSidetabLines(rows, selected, width, height, mode);

  const sidechatHeading = agentSidechat ? [' agent chat · Enter attach'.slice(0, Math.max(0, width)).padEnd(width)] : [];
  const reservedRows = peekLines.length + sidechatHeading.length + 1;
  const coreLines = formatCoreSidetabLines(rows, selected, width, Math.max(0, height - reservedRows), mode);
  // The core formatter reserves the leading ` › ` token for selection; a
  // session label may itself contain `›`, so searching anywhere in the line
  // can place the preview under the wrong row.
  const selectedLine = coreLines.findIndex((line) => line.startsWith(' › '));
  if (selectedLine < 0) return coreLines;

  const lines = [...coreLines];
  lines.splice(selectedLine + 1, 0, ' '.repeat(width), ...peekLines, ...sidechatHeading);
  return Number.isFinite(height) ? lines.slice(0, Math.max(0, Math.floor(height))) : lines;
}
