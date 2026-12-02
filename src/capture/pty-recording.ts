// Capture-layer PTY recording helpers — shared by els server and LLM tool runtimes
// without pulling `src/tool-runtime/**` or `src/llm/**` into `src/els/**`.
import { createRecorder } from './recorder.js';
import type { CaptureDimensions } from './types.js';
import {
  getRecordingStore,
  type RecordingEncoder,
  type RecordingStore,
} from './recording-store.js';

export interface RecordPtyArgs {
  source?: { windowId?: string; paneId?: string; surfaceLabel?: string };
  encoder?: RecordingEncoder;
  cols?: number;
  rows?: number;
  title?: string;
}

export interface RecordPtyOut {
  recordingId: string;
  encoder: RecordingEncoder;
  startedAt: number;
  source: NonNullable<RecordPtyArgs['source']>;
  note: string;
}

export function dispatchRecordPtyOutput(
  args: RecordPtyArgs,
  store: RecordingStore = getRecordingStore(),
): RecordPtyOut {
  const dims: CaptureDimensions = {
    cols: args.cols ?? 80,
    rows: args.rows ?? 24,
  };
  const handle = createRecorder({
    dims,
    ...(args.title !== undefined ? { title: args.title } : {}),
  });
  handle.start();
  const encoder = args.encoder ?? 'asciicast';
  const entry = store.start({
    handle,
    encoder,
    source: args.source ?? {},
  });
  return {
    recordingId: entry.id,
    encoder,
    startedAt: entry.startedAt,
    source: entry.source,
    note: 'PTY recording started. Host adapter pipes source PTY output via handle.write(bytes, "o"). Call StopPtyRecording to finalize.',
  };
}

export interface StopPtyArgs {
  recordingId: string;
}

export interface StopPtyOut {
  recordingId: string;
  encoder: RecordingEncoder;
  status: 'stopped' | 'not-found' | 'already-stopped';
  durationSec: number;
  frameCount: number;
  asciicast?: string;
  note?: string;
}

export function dispatchStopPtyRecording(
  args: StopPtyArgs,
  store: RecordingStore = getRecordingStore(),
): StopPtyOut {
  const entry = store.get(args.recordingId);
  if (!entry) {
    return {
      recordingId: args.recordingId,
      encoder: 'asciicast',
      status: 'not-found',
      durationSec: 0,
      frameCount: 0,
      note: 'Unknown recordingId. Either it was never started or already evicted.',
    };
  }
  if (entry.handle.status === 'stopped') {
    return {
      recordingId: entry.id,
      encoder: entry.encoder,
      status: 'already-stopped',
      durationSec: entry.handle.elapsedSec,
      frameCount: entry.handle.frameCount,
      asciicast: entry.encoder === 'asciicast' ? entry.handle.serialize() : undefined,
    };
  }
  entry.handle.stop();
  store.markStopped(entry.id);
  return {
    recordingId: entry.id,
    encoder: entry.encoder,
    status: 'stopped',
    durationSec: entry.handle.elapsedSec,
    frameCount: entry.handle.frameCount,
    asciicast: entry.encoder === 'asciicast' ? entry.handle.serialize() : undefined,
    ...(entry.encoder !== 'asciicast'
      ? { note: 'Host must run encoder for gif/mp4 (see src/capture/encoders/).' }
      : {}),
  };
}
