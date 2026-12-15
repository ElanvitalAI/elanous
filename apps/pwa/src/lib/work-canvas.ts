// Public entry point for the PWA Work canvas.
export { WORK_WAIT_MS, workApi, type OrganSummary, type WorkFetcher } from './work-canvas-api';
export {
  KIND_LABEL, elapsedLabel, moveFocus, statusWord,
  type BoardCard, type BoardDecision, type BoardOwner, type CardStatus, type ColumnId, type NodeKind, type WorkBoard,
} from './work-canvas-board';
export {
  artifactFileUrl, artifactForRef, attachLine, canvasEvents, previewTarget, shelfKinds, thumbUrl,
  type ArtifactView, type PreviewKind,
} from './work-canvas-artifacts';
