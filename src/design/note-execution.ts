import { randomUUID } from 'node:crypto';
import { placeOf } from './drawing-notes';
import { applyProposedEdits, proposeEdit, type ProposedEdit } from './propose-edit';
import type { DesignBoard, DesignLayerNote, DesignMomentNote } from './design-model';

export interface NoteExecution {
  readonly noteId: string;
  readonly ok: boolean;
  readonly edits: readonly ProposedEdit[];
  readonly why?: string;
}

export interface NoteExecutionResult {
  readonly board: DesignBoard;
  readonly execution: NoteExecution;
}

function withLayerNoteFailure(board: DesignBoard, noteId: string, why: string, now: string): DesignBoard {
  return {
    ...board,
    layerNotes: (board.layerNotes ?? []).map((note): DesignLayerNote => note.id === noteId ? { ...note, status: 'open', failureReason: why } : note),
    updatedAt: now,
  };
}

function withMomentNoteFailure(board: DesignBoard, noteId: string, why: string, now: string): DesignBoard {
  return {
    ...board,
    momentNotes: (board.momentNotes ?? []).map((note): DesignMomentNote => note.id === noteId ? { ...note, status: 'open', failureReason: why } : note),
    updatedAt: now,
  };
}

function doneLayerNote(board: DesignBoard, noteId: string): DesignBoard {
  return { ...board, layerNotes: (board.layerNotes ?? []).map(note => note.id === noteId ? { ...note, status: 'done', failureReason: undefined } : note) };
}

function doneMomentNote(board: DesignBoard, noteId: string): DesignBoard {
  return { ...board, momentNotes: (board.momentNotes ?? []).map(note => note.id === noteId ? { ...note, status: 'done', failureReason: undefined } : note) };
}

function failed(board: DesignBoard, noteId: string, why: string, now: string, kind: 'layer' | 'moment'): NoteExecutionResult {
  return {
    board: kind === 'layer' ? withLayerNoteFailure(board, noteId, why, now) : withMomentNoteFailure(board, noteId, why, now),
    execution: { noteId, ok: false, edits: [], why },
  };
}

export async function executeLayerNote(board: DesignBoard, note: DesignLayerNote, ask: (system: string, user: string) => Promise<string>, now: string): Promise<NoteExecutionResult> {
  const frame = board.frames.find(candidate => candidate.id === note.frameId);
  if (!frame) return failed(board, note.id, 'Frame not found', now, 'layer');
  const place = placeOf(board.frames, note);
  if (!place) return failed(board, note.id, 'Layer not found', now, 'layer');
  let proposal;
  try { proposal = await proposeEdit({ board, frameId: note.frameId, ...(place.layer ? { layerId: note.layerId } : {}), say: note.text }, ask); }
  catch { return failed(board, note.id, 'Could not get a proposal', now, 'layer'); }
  if (!proposal.ok) return failed(board, note.id, proposal.why, now, 'layer');
  const applied = applyProposedEdits(board, note.frameId, proposal.edits, now);
  if (!applied.ok) return failed(board, note.id, applied.why, now, 'layer');
  return { board: doneLayerNote(applied.board, note.id), execution: { noteId: note.id, ok: true, edits: proposal.edits } };
}

export async function executeMomentNote(board: DesignBoard, note: DesignMomentNote, ask: (system: string, user: string) => Promise<string>, now: string): Promise<NoteExecutionResult> {
  const cut = board.timeline?.cuts.find(candidate => candidate.id === note.cutId);
  if (!cut) return failed(board, note.id, 'Cut not found', now, 'moment');
  if (note.momentSeconds < cut.startSeconds || note.momentSeconds >= cut.endSeconds) return failed(board, note.id, 'Moment is not inside the cut', now, 'moment');
  const frame = board.frames.find(candidate => candidate.id === cut.frameId);
  if (!frame) return failed(board, note.id, 'Cut frame not found', now, 'moment');
  let proposal;
  try { proposal = await proposeEdit({ board, frameId: frame.id, say: note.text }, ask); }
  catch { return failed(board, note.id, 'Could not get a proposal', now, 'moment'); }
  if (!proposal.ok) return failed(board, note.id, proposal.why, now, 'moment');
  // A frame can be reused by multiple cuts. Fork it before editing so the other
  // cuts keep their exact appearance, including manual layer edits.
  const shared = board.timeline!.cuts.some(candidate => candidate.id !== cut.id && candidate.frameId === frame.id);
  const frameId = shared ? randomUUID() : frame.id;
  const scoped = shared ? {
    ...board,
    frames: [...board.frames, { ...frame, id: frameId, stepId: null }],
    timeline: { ...board.timeline!, cuts: board.timeline!.cuts.map(candidate => candidate.id === cut.id ? { ...candidate, frameId } : candidate) },
  } : board;
  const applied = applyProposedEdits(scoped, frameId, proposal.edits, now);
  if (!applied.ok) return failed(board, note.id, applied.why, now, 'moment');
  return { board: doneMomentNote(applied.board, note.id), execution: { noteId: note.id, ok: true, edits: proposal.edits } };
}

export async function executeAllNotes(board: DesignBoard, ask: (system: string, user: string) => Promise<string>, now: string): Promise<{ board: DesignBoard; executions: readonly NoteExecution[] }> {
  let current = board;
  const executions: NoteExecution[] = [];
  for (const note of board.layerNotes ?? []) {
    if (note.status !== 'open') continue;
    const result = await executeLayerNote(current, note, ask, now);
    current = result.board;
    executions.push(result.execution);
  }
  for (const note of board.momentNotes ?? []) {
    if (note.status !== 'open') continue;
    const result = await executeMomentNote(current, note, ask, now);
    current = result.board;
    executions.push(result.execution);
  }
  return { board: current, executions };
}
