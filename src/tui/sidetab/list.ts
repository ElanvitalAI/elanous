/** Compatibility entry point for existing Next TUI callers. Shared behavior lives in sidetab-core. */
export * from '../../sidetab-core/model.js';
import {
  formatSidetabLines as formatCoreSidetabLines,
  loadSidetabRows as loadCoreSidetabRows,
  type SidetabRow,
  type SidetabScope,
} from '../../sidetab-core/model.js';
import { getPtyManifest, listPtyManifestRowsWithoutScreens, readPtyManifestScreens } from '../../pty-shell/pty-manifest.js';
import { formatSidetabPeekLines } from './peek.js';
import { isAgentSidetabRow, withAgentStates } from './agent-state.js';
import { formatSidetabSectionFrame, type SidetabSectionId } from './sections.js';

type PreviewSidetabRow = SidetabRow & { readonly previewSource?: string };

/** Attach the latest manifest snapshot without changing the shared row contract. */
export function loadSidetabRows(all = false, currentSessionId?: string, scopeOverrides?: Partial<SidetabScope>): SidetabRow[] {
  const manifest = listPtyManifestRowsWithoutScreens();
  return loadCoreSidetabRows(all, currentSessionId, scopeOverrides, manifest);
}

/** Enrich exactly the rows in the section viewport, without changing its selectable list. */
export function readVisibleSidetabRows(
  rows: readonly SidetabRow[], selected: number, width: number, height: number,
  order: readonly SidetabSectionId[], scrollStart?: number,
): SidetabRow[] {
  // Strip old previews before projecting: a stale preview must not move the viewport.
  const plain: PreviewSidetabRow[] = rows.map((row) => {
    const { agentState: _agentState, ...rest } = row;
    return { ...rest, previewSource: '' };
  });
  const visibleIndexes = () => [...formatSidetabSectionFrame(plain, selected, width, height, order, scrollStart).targets.values()]
    .flatMap((target) => target.kind === 'row' ? [target.index] : []);
  const ptyId = (row: SidetabRow) => !row.virtual && !row.remoteHost ? row.ptyId : undefined;
  // The selected preview consumes viewport space. Read it first only if its row is visible,
  // then project again before requesting any of the remaining screens.
  const selectedRow = plain[selected];
  const selectedId = selectedRow && visibleIndexes().includes(selected) ? ptyId(selectedRow) : undefined;
  const selectedScreens = readPtyManifestScreens(selectedId ? [selectedId] : []);
  const selectedScreen = selectedId ? selectedScreens.get(selectedId) : undefined;
  if (selectedRow && selectedScreen && !selectedRow.currentProcess) {
    plain[selected] = { ...selectedRow, previewSource: selectedScreen.snapshot || selectedScreen.frame };
  }
  const indexes = visibleIndexes();
  const visible = indexes.map((index) => plain[index]!);
  const screens = new Map([...selectedScreens, ...readPtyManifestScreens(visible.flatMap((row) => {
    const id = ptyId(row); return id && id !== selectedId ? [id] : [];
  }))]);
  // Only visible rows can contribute agent state; don't scan the entire manifest on every paint.
  const shown = new Map([...screens].flatMap(([id, screen]) => {
    const row = getPtyManifest(id);
    return row ? [[id, { ...row, ...screen }] as const] : [];
  }));
  const snapshots = new Map([...screens].map(([id, screen]) => [id, screen.snapshot || screen.frame] as const));
  const enriched = withAgentStates(withSidetabPreviewSources(visible, snapshots), shown);
  indexes.forEach((index, i) => { plain[index] = enriched[i]!; });
  return plain;
}

/** Pair rows with their PTY snapshot tail. */
export function withSidetabPreviewSources(rows: readonly SidetabRow[], snapshots: ReadonlyMap<string, string>): PreviewSidetabRow[] {
  return rows.map((row) => ({
    ...row,
    // The current TUI's own snapshot is this screen, sidetab included: peeking it only mirrors the sidebar.
    previewSource: row.currentProcess ? '' : snapshots.get(row.ptyId ?? row.id) ?? '',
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
