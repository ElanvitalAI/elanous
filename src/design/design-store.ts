// Per-project design board store (`.elanous/design/boards/<id>.json`) and synthetic/live flow event entrypoint.
import * as fs from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultDesignSystemsDir, listDesignSystems, readDesignSystemTokens } from './design-systems.js';
import { debug } from '../debug/log.js';
import { boardForTheme } from './theme-refs.js';
import { lintDataElBoard } from './data-el-lint.js';
import { boardHistory, readBoardFile, withBoardLock, writeFileAtomic, type BoardSteps, type StepEntry } from './design-history.js';
import {
  addLinkedStepAndFrame,
  createDesignBoard,
  linkStepAndFrame,
  switchDesignDevice,
  unlinkStepAndFrame,
  validateDesignBoard,
  type CreateDesignBoardInput,
  type DesignBoard,
  type DesignDevice,
  type DesignFlowStep,
  type DesignFrame,
} from './design-model.js';
import { applyLayerStyleEdit, type LayerStyleEdit } from './layer-style-edit.js';

const {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  unlinkSync,
} = fs;

const SAFE_BOARD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

export interface DesignOutputReference {
  readonly boardId: string;
  readonly frameId: string;
  readonly mediaRef?: string;
}

export interface DesignStoreOptions {
  readonly projectRoot: string;
  readonly now?: () => string;
}

export interface DesignBoardSummary {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly activeDevice: DesignDevice;
  readonly stepCount: number;
  readonly frameCount: number;
  readonly updatedAt: string;
  readonly project?: string;
  readonly archivedAt?: string;
  readonly unreadable?: string;
}

export type DesignBoardFlowMutation =
  | {
      readonly kind: 'undo' | 'redo';
      readonly boardId: string;
    }
  | {
      readonly kind: 'save-board';
      readonly board: CreateDesignBoardInput | DesignBoard;
    }
  | {
      readonly kind: 'add-linked-step';
      readonly boardId: string;
      readonly step: Omit<DesignFlowStep, 'frameId'>;
      readonly frame: Omit<DesignFrame, 'stepId'>;
      readonly updatedAt?: string;
    }
  | {
      readonly kind: 'link-step-frame';
      readonly boardId: string;
      readonly stepId: string;
      readonly frameId: string;
      readonly updatedAt?: string;
    }
  | {
      readonly kind: 'unlink-step-frame';
      readonly boardId: string;
      readonly stepId: string;
      readonly updatedAt?: string;
    }
  | {
      /** ED2 canvas editor: one property-panel edit on one layer (refused edits write nothing). */
      readonly kind: 'edit-layer-style';
      readonly boardId: string;
      readonly frameId: string;
      readonly layerId: string;
      readonly edit: LayerStyleEdit;
      readonly updatedAt?: string;
    }
  | {
      /** Apply bundled CSS tokens while retaining the board and its existing layer references. */
      readonly kind: 'apply-design-system';
      readonly boardId: string;
      readonly systemId: string;
      readonly updatedAt?: string;
    }
  | {
      readonly kind: 'switch-device';
      readonly boardId: string;
      readonly device: DesignDevice;
      readonly frameId?: string;
      readonly updatedAt?: string;
    };

export interface DesignBoardFlowRequestedEvent {
  readonly type: 'design.board.flow.requested';
  readonly projectRoot: string;
  readonly board?: CreateDesignBoardInput | DesignBoard;
  readonly mutation?: DesignBoardFlowMutation;
  readonly requireDefinedRefs?: boolean;
  readonly now?: string;
}

export interface DesignBoardFlowResult {
  readonly ok: true;
  readonly board: DesignBoard;
  readonly boardPath: string;
}

type BoardValidationOptions = { readonly requireDefinedRefs?: boolean };

export interface DesignStore {
  readonly projectRoot: string;
  readonly boardsDir: string;
  boardPath(boardId: string): string;
  saveBoard(board: DesignBoard, opts?: { readonly requireDefinedRefs?: boolean }): DesignBoard;
  loadBoard(boardId: string, opts?: { readonly requireDefinedRefs?: boolean }): DesignBoard | null;
  /** The board as it is now, changed without a step to undo: a picture made again from its document. */
  redraw(boardId: string, next: (board: DesignBoard) => DesignBoard): DesignBoard;
  outputReference(boardId: string, frameId: string, mediaRef?: string): DesignOutputReference | null;
  listBoards(): readonly DesignBoardSummary[];
  deleteBoard(boardId: string): boolean;
  applyFlowEvent(event: Omit<DesignBoardFlowRequestedEvent, 'projectRoot'> & { readonly projectRoot?: string }): DesignBoardFlowResult;
}

function assertSafeBoardId(boardId: string): void {
  if (!SAFE_BOARD_ID.test(boardId)) {
    throw new Error(`invalid design board id: ${boardId}`);
  }
}

function assertNoSymlink(path: string): void {
  try {
    if (lstatSync(path).isSymbolicLink()) {
      throw new Error(`refusing symlink in design store: ${path}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function assertStorePathSafe(projectRoot: string, targetFile?: string): { boardsDir: string } {
  const elanousDir = join(projectRoot, '.elanous');
  const designDir = join(elanousDir, 'design');
  const boardsDir = join(designDir, 'boards');
  assertNoSymlink(projectRoot);
  assertNoSymlink(elanousDir);
  assertNoSymlink(designDir);
  assertNoSymlink(boardsDir);
  assertNoSymlink(join(designDir, 'history'));
  if (targetFile) assertNoSymlink(targetFile);
  return { boardsDir };
}

function asDesignBoard(input: CreateDesignBoardInput | DesignBoard, fallbackNow: string): DesignBoard {
  if ('schema' in input && input.schema === 1) {
    return input;
  }
  return createDesignBoard({
    ...input,
    updatedAt: input.updatedAt ?? fallbackNow,
  });
}

function summarizeBoard(board: DesignBoard): DesignBoardSummary {
  return {
    id: board.id,
    projectId: board.projectId,
    title: board.title,
    activeDevice: board.activeDevice,
    stepCount: board.steps.length,
    frameCount: board.frames.length,
    updatedAt: board.updatedAt,
    ...(board.project === undefined ? {} : { project: board.project }),
    ...(board.archivedAt === undefined ? {} : { archivedAt: board.archivedAt }),
  };
}

/** Creates an isolated per-project store backed by `<projectRoot>/.elanous/design/boards/`. */
export function createDesignStore(options: DesignStoreOptions): DesignStore {
  if (typeof options.projectRoot !== 'string' || options.projectRoot.trim().length === 0) {
    throw new Error('design store requires a non-empty projectRoot');
  }
  const projectRoot = resolve(options.projectRoot);
  const nowFn = options.now ?? (() => new Date().toISOString());
  const boardsDir = join(projectRoot, '.elanous', 'design', 'boards');

  const boardPath = (boardId: string): string => {
    assertSafeBoardId(boardId);
    return join(boardsDir, `${boardId}.json`);
  };

  const historyDir = (boardId: string): string => {
    assertSafeBoardId(boardId);
    const dir = join(projectRoot, '.elanous', 'design', 'history', boardId);
    assertNoSymlink(dir);
    return dir;
  };
  /** Read, change and write as one: a second writer finds the first one's board and keeps it as an undo step. */
  const alone = <T>(boardId: string, run: () => T): T => {
    assertStorePathSafe(projectRoot, boardPath(boardId));
    return withBoardLock(`${historyDir(boardId)}.lock`, run);
  };

  const loadRecord = (boardId: string, opts: BoardValidationOptions = {}) => {
    const target = boardPath(boardId);
    assertStorePathSafe(projectRoot, target);
    let file: ReturnType<typeof readBoardFile>;
    try {
      file = readBoardFile(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(file.text);
    } catch {
      throw new Error(`invalid persisted design board ${boardId}: corrupt design JSON`);
    }
    const parsed = validateDesignBoard(record, opts);
    if (!parsed.ok) {
      throw new Error(`invalid persisted design board ${boardId}: ${parsed.errors.join('; ')}`);
    }
    if (parsed.board.id !== boardId) {
      throw new Error(`design board id mismatch for ${boardId}: file contains ${parsed.board.id}`);
    }
    const history = record.history as Partial<BoardSteps> | undefined;
    if (history !== undefined && (!Array.isArray(history?.undo) || !Array.isArray(history?.redo))) {
      throw new Error(`invalid persisted design history for board ${boardId}`);
    }
    return { board: parsed.board, history: file.steps ?? ((): BoardSteps => ({ undo: history?.undo ?? [], redo: history?.redo ?? [] })) };
  };

  const loadBoard = (boardId: string, opts?: BoardValidationOptions): DesignBoard | null =>
    loadRecord(boardId, opts)?.board ?? null;

  const outputReference = (boardId: string, frameId: string, mediaRef?: string): DesignOutputReference | null => {
    if (!loadBoard(boardId)?.frames.some((frame) => frame.id === frameId)) return null;
    const media = mediaRef?.trim();
    return { boardId, frameId, ...(media ? { mediaRef: media } : {}) };
  };

  const checkedBoard = (boardId: string, board: unknown, opts: BoardValidationOptions, restoringHistory = false): DesignBoard => {
    const checked = validateDesignBoard(board, opts);
    if (!checked.ok) {
      throw new Error(`cannot save invalid design board ${boardId}: ${checked.errors.join('; ')}`);
    }
    if (checked.board.id !== boardId) throw new Error(`design board id mismatch for ${boardId}: history contains ${checked.board.id}`);
    // History may contain a previously readable board predating the desktop data-el rule.
    // New edits still pass the lint; restoration retains structural and identity checks.
    if (!restoringHistory) {
      const desktopFrames = checked.board.frames.filter(({ device }) => device === 'desktop');
      const violations = lintDataElBoard({ ...checked.board, frames: desktopFrames });
      if (violations.length > 0) {
        throw new Error(`cannot save desktop design board ${boardId}: ${violations.map(({ message }) => message).join('; ')}`);
      }
    }
    return checked.board;
  };

  // The steps' own files first, then the board with their names in one atomic write, then what is no longer needed goes: a stop in between
  // leaves files nobody names, and the next write removes them.
  const writeRecord = (board: DesignBoard, steps?: BoardSteps): void => {
    const target = boardPath(board.id), past = boardHistory(historyDir(board.id));
    const dirs = assertStorePathSafe(projectRoot, target);
    mkdirSync(dirs.boardsDir, { recursive: true });
    const history = steps && past.within(steps);
    writeFileAtomic(target, `${JSON.stringify(history ? { ...board, history } : board, null, 2)}\n`);
    past.sweep(history ?? { undo: [], redo: [] });
  };

  const saveBoard = (board: DesignBoard, opts: BoardValidationOptions = {}): DesignBoard => {
    assertSafeBoardId(board.id);
    const next = checkedBoard(board.id, board, opts);
    alone(board.id, () => {
      const current = loadRecord(board.id);
      if (!current) writeRecord(next);
      else if (JSON.stringify(current.board) !== JSON.stringify(next)) {
        writeRecord(next, { undo: [...current.history().undo, current.board], redo: [] });
      }
    });
    return next;
  };

  const redraw = (boardId: string, change: (board: DesignBoard) => DesignBoard): DesignBoard => alone(requireExisting(boardId, {}).id, () => {
    const current = loadRecord(boardId)!, next = checkedBoard(boardId, change(current.board), {}, true);
    if (JSON.stringify(current.board) !== JSON.stringify(next)) writeRecord(next, current.history());
    return next;
  });

  const moveHistory = (boardId: string, direction: 'undo' | 'redo', opts: BoardValidationOptions): DesignBoard => alone(requireExisting(boardId, opts).id, () => {
    const current = loadRecord(boardId, opts)!;
    const steps = current.history(), stack = steps[direction], last = stack.at(-1);
    if (last === undefined) return current.board;
    const before = boardHistory(historyDir(boardId)).board(last);
    // Only the board's own file was copied here: there is nothing to go back to, and the board stays as it is.
    if (before === null) { debug.log('design.store', 'step-gone', { boardId, direction }); return current.board; }
    const restored = checkedBoard(boardId, before, opts, true);
    const opposite = direction === 'undo' ? 'redo' : 'undo';
    const moved: Record<'undo' | 'redo', readonly StepEntry[]> = { ...steps };
    moved[direction] = stack.slice(0, -1);
    moved[opposite] = [...steps[opposite], current.board];
    writeRecord(restored, moved);
    return restored;
  });

  const listBoards = (): readonly DesignBoardSummary[] => {
    assertStorePathSafe(projectRoot);
    if (!existsSync(boardsDir)) return [];
    const entries = readdirSync(boardsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json') && !entry.name.startsWith('.')) // «._name.json» = a copy from a Mac left its notes here
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    const summaries: DesignBoardSummary[] = [];
    for (const entry of entries) {
      const boardId = entry.name.slice(0, -'.json'.length);
      let board: DesignBoard | null;
      try { board = loadBoard(boardId); }
      catch (error) {
        summaries.push({ id: boardId, projectId: '', title: entry.name, activeDevice: 'web', stepCount: 0, frameCount: 0, updatedAt: '', unreadable: entry.name });
        continue;
      }
      if (board) summaries.push(summarizeBoard(board));
    }
    return summaries;
  };

  const deleteBoard = (boardId: string): boolean => {
    const target = boardPath(boardId);
    assertStorePathSafe(projectRoot, target);
    if (!existsSync(target)) return false;
    return alone(boardId, () => {
      try {
        unlinkSync(target);
        boardHistory(historyDir(boardId)).sweep({ undo: [], redo: [] });
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      }
    });
  };

  const requireExisting = (boardId: string, opts: { readonly requireDefinedRefs?: boolean }): DesignBoard => {
    const existing = loadBoard(boardId, opts);
    if (!existing) throw new Error(`design board not found: ${boardId}`);
    return existing;
  };

  const applyFlowEvent = (
    event: Omit<DesignBoardFlowRequestedEvent, 'projectRoot'> & { readonly projectRoot?: string },
  ): DesignBoardFlowResult => {
    if (event.type !== 'design.board.flow.requested') {
      throw new Error(`unsupported design store event: ${String((event as { type?: unknown }).type)}`);
    }
    if (event.projectRoot !== undefined && resolve(event.projectRoot) !== projectRoot) {
      throw new Error(`design event projectRoot mismatch: ${resolve(event.projectRoot)} !== ${projectRoot}`);
    }

    const opts = { requireDefinedRefs: event.requireDefinedRefs };
    const timestamp = event.now ?? nowFn();
    const baseBoard: DesignBoard | null = event.board ? asDesignBoard(event.board, timestamp) : null;

    let nextBoard: DesignBoard;
    if (event.mutation) {
      const mutation = event.mutation;
      switch (mutation.kind) {
        case 'undo':
        case 'redo': {
          const board = moveHistory(mutation.boardId, mutation.kind, opts);
          return { ok: true, board, boardPath: boardPath(board.id) };
        }
        case 'save-board':
          nextBoard = asDesignBoard(mutation.board, timestamp);
          break;
        case 'add-linked-step': {
          const current = baseBoard ?? requireExisting(mutation.boardId, opts);
          if (current.id !== mutation.boardId) {
            throw new Error(`mutation boardId mismatch: ${mutation.boardId} !== ${current.id}`);
          }
          nextBoard = addLinkedStepAndFrame(current, {
            step: mutation.step,
            frame: mutation.frame,
            updatedAt: mutation.updatedAt ?? timestamp,
          });
          break;
        }
        case 'link-step-frame': {
          const current = baseBoard ?? requireExisting(mutation.boardId, opts);
          nextBoard = linkStepAndFrame(current, mutation.stepId, mutation.frameId, mutation.updatedAt ?? timestamp);
          break;
        }
        case 'unlink-step-frame': {
          const current = baseBoard ?? requireExisting(mutation.boardId, opts);
          nextBoard = unlinkStepAndFrame(current, mutation.stepId, mutation.updatedAt ?? timestamp);
          break;
        }
        case 'edit-layer-style': {
          const current = baseBoard ?? requireExisting(mutation.boardId, opts);
          if (current.id !== mutation.boardId) {
            throw new Error(`mutation boardId mismatch: ${mutation.boardId} !== ${current.id}`);
          }
          const edited = applyLayerStyleEdit(current, mutation.frameId, mutation.layerId, mutation.edit, mutation.updatedAt ?? timestamp);
          if (!edited.ok) throw new Error(`design layer edit refused (${edited.code}): ${edited.reason}`);
          nextBoard = edited.value;
          break;
        }
        case 'apply-design-system': {
          const current = baseBoard ?? requireExisting(mutation.boardId, opts);
          if (current.id !== mutation.boardId) throw new Error(`mutation boardId mismatch: ${mutation.boardId} !== ${current.id}`);
          const systemsDir = defaultDesignSystemsDir();
          if (!listDesignSystems(systemsDir).some((system) => system.id === mutation.systemId)) {
            throw new Error(`unknown design system: ${mutation.systemId}`);
          }
          const tokens = readDesignSystemTokens(systemsDir, mutation.systemId);
          const next = boardForTheme(current, tokens);
          const refs = Object.values(next.components).flatMap((component) => component.tokenRefs);
          const collectLayerRefs = (layers: readonly import('./design-model.js').DesignLayer[]) => {
            for (const layer of layers) {
              refs.push(...Object.values(layer.tokenRefs));
              if (layer.children) collectLayerRefs(layer.children);
            }
          };
          for (const frame of next.frames) collectLayerRefs(frame.layers);
          const missing = [...new Set(refs.filter((ref) => !(ref in next.themeTokens)))];
          if (missing.length) throw new Error(`design system missing referenced tokens: ${missing.join(', ')}`);
          nextBoard = { ...next, updatedAt: mutation.updatedAt ?? timestamp };
          break;
        }
        case 'switch-device': {
          const current = baseBoard ?? requireExisting(mutation.boardId, opts);
          if (current.id !== mutation.boardId) throw new Error(`mutation boardId mismatch: ${mutation.boardId} !== ${current.id}`);
          nextBoard = switchDesignDevice(current, mutation.device, {
            frameId: mutation.frameId,
            updatedAt: mutation.updatedAt ?? timestamp,
          });
          break;
        }
      }
    } else if (baseBoard) {
      nextBoard = baseBoard;
    } else {
      throw new Error('design.board.flow.requested requires board or mutation');
    }

    const saved = saveBoard(nextBoard, opts);
    return {
      ok: true,
      board: saved,
      boardPath: boardPath(saved.id),
    };
  };

  return {
    projectRoot,
    boardsDir,
    boardPath,
    saveBoard,
    redraw,
    loadBoard,
    outputReference,
    listBoards,
    deleteBoard,
    applyFlowEvent,
  };
}

/** Exported event entrypoint handling `design.board.flow.requested` against per-project storage. */
export function handleDesignBoardEvent(event: DesignBoardFlowRequestedEvent): DesignBoardFlowResult {
  if (!event || event.type !== 'design.board.flow.requested') {
    throw new Error(`unsupported design store event: ${String((event as { type?: unknown })?.type)}`);
  }
  const store = createDesignStore({
    projectRoot: event.projectRoot,
    ...(event.now ? { now: () => event.now! } : {}),
  });
  return store.applyFlowEvent(event);
}
