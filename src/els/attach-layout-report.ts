import type { ClientLayout } from './client-layout.js';
import { focusTop, paintOrder, type OverlayStack } from './overlay-stack.js';

export interface AttachLayoutReportInput {
  readonly size: ClientLayout['size'];
  readonly left: ClientLayout['left'];
  readonly selectedTab: ClientLayout['selectedTab'];
  readonly selectedPane: ClientLayout['selectedPane'];
  readonly splitFocus: string | undefined;
  readonly splits: ClientLayout['splits'];
  readonly right: Omit<ClientLayout['right'], 'shown' | 'focus'>;
  readonly rightFocus: boolean;
  readonly overlay: OverlayStack;
  readonly workspace: string | undefined;
  readonly baseFocus: boolean;
  readonly dialog: ClientLayout['dialog'];
  readonly dialogCapturesFocus: boolean;
  readonly tiles: ClientLayout['tiles'];
}

export function buildAttachLayoutReport(input: AttachLayoutReportInput): ClientLayout {
  const { size, left, right, overlay, workspace, tiles } = input;
  const top = input.baseFocus ? undefined : focusTop(overlay, workspace);
  const paneCanFocus = top?.kind !== 'layer' && !input.dialogCapturesFocus;
  const rightShown = !tiles && right.width > 0;
  const rightFocused = rightShown && input.rightFocus && paneCanFocus;
  return {
    size,
    left: {
      ...left,
      shown: !tiles && left.shown,
      groups: tiles ? [] : left.groups.map(({ ws, folded }) => ({ ws, folded })),
    },
    selectedTab: input.selectedTab,
    selectedPane: input.selectedPane,
    focusedPane: !tiles && !rightFocused && paneCanFocus ? input.splitFocus ?? input.selectedPane : null,
    splits: tiles ? null : input.splits,
    right: {
      shown: rightShown,
      hiddenBySize: !tiles && right.hiddenBySize,
      view: right.view,
      width: rightShown ? right.width : 0,
      focus: rightFocused,
      shellPane: rightShown ? right.shellPane : null,
    },
    overlays: paintOrder(overlay, { cols: size.cols, rows: size.rows - 1 }, workspace).map(({ layer, box }) => ({
      id: layer.id, kind: layer.kind, box, focused: top?.kind === 'layer' && top.layer.id === layer.id,
    })),
    dialog: tiles ? null : input.dialog,
    tiles,
  };
}
