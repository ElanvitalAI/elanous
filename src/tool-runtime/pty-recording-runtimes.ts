import type { LLMToolSpec } from '../llm/tool-spec.js';
// ── Phase C (Capture Fabric) — PTY recording LLM tools ──
//
// Companion to the existing `recording-runtimes.ts` (IUL Bundle 8T —
// widget timeline recorder). Where that exposes `StartRecording`/
// `StopRecording` for *widget state changes*, this module exposes
// `RecordPtyOutput`/`StopPtyRecording` for *raw terminal/PTY output*
// — the asciicast v2 case.
//
// Why separate from widget recording?
//   - Different recorder type (`Recorder` vs `WidgetRecorder`).
//   - Different source: widget host vs PTY tap.
//   - Different artifact (asciicast v2 vs v2.1 timeline).
//   - LLM intent matters: "record this widget" vs "record this shell".
//
// Host adapter still has to pipe PTY output bytes into the recorder via
// `entry.handle.write(bytes, 'o')`. This module is the *tool surface*;
// wiring shell-runner taps to recorders is a host responsibility.

import {
  dispatchRecordPtyOutput,
  dispatchStopPtyRecording,
  type RecordPtyArgs,
  type RecordPtyOut,
  type StopPtyArgs,
  type StopPtyOut,
} from '../capture/pty-recording.js';

import { registerToolRuntime } from './registry.js';
import type { ToolRuntime, ToolRuntimeContext } from './types.js';

export {
  dispatchRecordPtyOutput,
  dispatchStopPtyRecording,
  type RecordPtyArgs,
  type RecordPtyOut,
  type StopPtyArgs,
  type StopPtyOut,
};

type Args = Record<string, unknown>;
type Out = { output: string };

function stringifyOutput(obj: unknown): Out {
  return { output: JSON.stringify(obj) };
}

// ── Tool specs ────────────────────────────────────────────────────

export function buildRecordPtyOutputTool(): LLMToolSpec {
  return {
    name: 'RecordPtyOutput',
    description:
      'Begin recording a pane/shell\'s raw PTY output as asciicast v2. '
      + 'Returns a recordingId. Use StopPtyRecording with the same id to '
      + 'finalize. Companion to widget StartRecording — that one records '
      + 'widget state changes; this one records terminal output. Host '
      + 'adapter pipes the source\'s PTY tap into the recorder.',
    parameters: {
      type: 'object',
      properties: {
        source: {
          type: 'object',
          properties: {
            windowId: { type: 'string' },
            paneId: { type: 'string' },
            surfaceLabel: { type: 'string' },
          },
        },
        encoder: {
          type: 'string',
          enum: ['asciicast', 'gif', 'mp4'],
          description: 'Output format. Default asciicast (lightweight, text-only).',
        },
        cols: { type: 'integer', description: 'Terminal width (cols). Default 80.' },
        rows: { type: 'integer', description: 'Terminal height (rows). Default 24.' },
        title: { type: 'string', description: 'Recording title (asciicast metadata).' },
      },
      required: [],
    },
  };
}

export function buildStopPtyRecordingTool(): LLMToolSpec {
  return {
    name: 'StopPtyRecording',
    description:
      'Finalize a PTY recording started with RecordPtyOutput. Returns '
      + 'metadata + asciicast text directly (gif/mp4 require host-side '
      + 'encoder pass via src/capture/encoders/).',
    parameters: {
      type: 'object',
      properties: {
        recordingId: { type: 'string' },
      },
      required: ['recordingId'],
    },
  };
}

// ── Runtimes ──────────────────────────────────────────────────────

export const recordPtyOutputRuntime: ToolRuntime<Args, Out> = {
  id: 'capture_record_pty_output',
  spec: buildRecordPtyOutputTool(),
  async run(req, _ctx: ToolRuntimeContext) {
    return stringifyOutput(dispatchRecordPtyOutput(req as RecordPtyArgs));
  },
};

export const stopPtyRecordingRuntime: ToolRuntime<Args, Out> = {
  id: 'capture_stop_pty_recording',
  spec: buildStopPtyRecordingTool(),
  async run(req, _ctx: ToolRuntimeContext) {
    return stringifyOutput(dispatchStopPtyRecording(req as unknown as StopPtyArgs));
  },
};

export const PTY_RECORDING_RUNTIMES = [recordPtyOutputRuntime, stopPtyRecordingRuntime];

let registered = false;

export function registerPtyRecordingRuntimes(): void {
  if (registered) return;
  for (const rt of PTY_RECORDING_RUNTIMES) registerToolRuntime(rt);
  registered = true;
}

export function __resetPtyRecordingRuntimesForTest(): void {
  registered = false;
}
