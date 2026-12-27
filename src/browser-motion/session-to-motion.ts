import { onSecretWindowClose, secretCapture, secretWindowActive, secretWindows, type SecretWindow } from '../security/vault-sidechannel.js';
// BROWSER-RUN-TO-MOTION — one browser session record becomes an atelier storyboard,
// then one Atelier Motion file. Secret frames never leave the session record.
// The repair switch is the redaction step: off, the same session must not produce a video.

import { renderStoryboardVideo, type MotionTools } from './session-video.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeMaskedRecording, type BrowserRecordingFrame } from './recording-mask.js';

export interface BrowserSessionStep {
  readonly id: string;
  readonly sentence: string;
  /** Present only on frames that carried a secret. The value itself is never stored. */
  readonly secret?: boolean;
}

export interface BrowserSessionRecord {
  readonly id: string;
  readonly steps: readonly BrowserSessionStep[];
  readonly frames?: readonly BrowserRecordingFrame[];
}

export interface MotionStoryboardShot {
  readonly id: string;
  readonly sentence: string;
  readonly redacted: true;
}

export interface MotionStoryboard {
  readonly secretWindows?: readonly SecretWindow[];
  readonly schema: 'atelier-storyboard/browser-session@1';
  readonly sessionId: string;
  readonly shots: readonly MotionStoryboardShot[];
}

export interface SessionToMotionResult {
  readonly storyboard: MotionStoryboard;
  readonly videoPath: string;
  readonly bytes: number;
  readonly maskLedgerPath?: string;
}

/** A failed local render still leaves its already-redacted storyboard available to the caller. */
export class MotionRenderError extends Error {
  constructor(readonly storyboard: MotionStoryboard, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'MotionRenderError';
  }
}

const SECRET = /secret|token|password|cookie|otp/i;

export function storyboardFromSession(session: BrowserSessionRecord, repair: boolean): MotionStoryboard {
  if (!repair) {
    throw new Error('redaction repair is off — a session must not become a storyboard');
  }
  const shots = session.steps
    .filter(step => !step.secret && !SECRET.test(step.sentence))
    .map(step => ({ id: step.id, sentence: step.sentence, redacted: true as const }));
  if (!shots.length) throw new Error('session has no publishable steps after redaction');
  return { secretWindows: secretWindows(), schema: 'atelier-storyboard/browser-session@1', sessionId: session.id, shots };
}

/** Render the redacted storyboard through the bounded local MP4 renderer. */
export function writeMotionFile(dir: string, board: MotionStoryboard, tools?: MotionTools): { videoPath: string; bytes: number } {
  const rendered = renderStoryboardVideo(board, dir, tools);
  writeFileSync(
    rendered.videoPath + '.manifest.json',
    JSON.stringify({ secretWindows: board.secretWindows ?? [], audio: 'none', pixels: 'none', secretSteps: 'excluded' }),
    { mode: 0o600 },
  );
  return { videoPath: rendered.videoPath, bytes: rendered.bytes };
}

export async function sessionToMotion(session: BrowserSessionRecord, dir: string, repair = true, tools?: MotionTools): Promise<SessionToMotionResult> {
  if (!/^[a-zA-Z0-9_-]+$/.test(session.id)) throw new Error('Invalid session identifier');
  const storyboard = storyboardFromSession(session, repair);
  if (session.frames) {
    const recording = await encodeMaskedRecording(session.frames);
    mkdirSync(dir, { recursive: true });
    const videoPath = join(dir, `${session.id}.gif`);
    const maskLedgerPath = join(dir, `${session.id}.masks.json`);
    writeFileSync(maskLedgerPath, JSON.stringify({ schema: 1, frames: session.frames.length, rows: recording.rows }), { mode: 0o600 });
    writeFileSync(videoPath, recording.bytes, { mode: 0o600 });
    return { storyboard, videoPath, maskLedgerPath, bytes: recording.bytes.length };
  }
  try {
    const file = writeMotionFile(dir, storyboard, tools);
    return { storyboard, ...file };
  } catch (cause) {
    throw new MotionRenderError(storyboard, cause);
  }
}

/** Atelier capture adapter: frame and PCM chunks are filtered before any file is created. */
export function createMotionCapture(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let sequence = 0;
  let stopped = false;
  let unlisten: (() => void) | undefined;
  let settledPromise: Promise<void> | undefined;
  const writeManifest = () => {
    writeFileSync(join(dir, 'capture.manifest.json'), JSON.stringify({ secretWindows: secretWindows() }), { mode: 0o600 });
  };
  const capture = secretCapture((frame, audio, manifest) => {
    const name = String(++sequence);
    writeFileSync(join(dir, name + '.rgba'), frame, { mode: 0o600, flag: 'wx' });
    writeFileSync(join(dir, name + '.f32'), new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength), { mode: 0o600, flag: 'wx' });
    writeFileSync(join(dir, 'capture.manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
  });
  const finalize = () => {
    if (!stopped) throw new Error('Cannot finalize motion capture before stop()');
    if (settledPromise) return settledPromise;
    if (!secretWindowActive()) {
      writeManifest();
      settledPromise = Promise.resolve();
      return settledPromise;
    }
    settledPromise = new Promise<void>(resolve => {
      const check = () => {
        if (secretWindowActive()) return;
        unlisten?.();
        unlisten = undefined;
        writeManifest();
        resolve();
      };
      unlisten = onSecretWindowClose(check);
      check();
    });
    return settledPromise;
  };
  return {
    ...capture,
    stop() {
      if (stopped) return finalize();
      stopped = true;
      capture.stop();
      writeManifest();
      return finalize();
    },
    finalize,
  };
}
