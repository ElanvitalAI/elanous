// BROWSER-RUN-TO-MOTION — one browser session record becomes an atelier storyboard,
// then one Atelier Motion file. Secret frames never leave the session record.
// The repair switch is the redaction step: off, the same session must not produce a video.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface BrowserSessionStep {
  readonly id: string;
  readonly sentence: string;
  /** Present only on frames that carried a secret. The value itself is never stored. */
  readonly secret?: boolean;
}

export interface BrowserSessionRecord {
  readonly id: string;
  readonly steps: readonly BrowserSessionStep[];
}

export interface MotionStoryboardShot {
  readonly id: string;
  readonly sentence: string;
  readonly redacted: true;
}

export interface MotionStoryboard {
  readonly schema: 'atelier-storyboard/browser-session@1';
  readonly sessionId: string;
  readonly shots: readonly MotionStoryboardShot[];
}

export interface SessionToMotionResult {
  readonly storyboard: MotionStoryboard;
  readonly videoPath: string;
  readonly bytes: number;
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
  return { schema: 'atelier-storyboard/browser-session@1', sessionId: session.id, shots };
}

/** Write one motion file from an already-redacted storyboard. No network, no secret bytes. */
export function writeMotionFile(dir: string, board: MotionStoryboard): { videoPath: string; bytes: number } {
  mkdirSync(dir, { recursive: true });
  const videoPath = join(dir, `${board.sessionId}.motion.txt`);
  const body = [
    `ATELIER-MOTION session=${board.sessionId}`,
    ...board.shots.map((shot, i) => `${i + 1}. ${shot.id} ${shot.sentence}`),
    '',
  ].join('\n');
  writeFileSync(videoPath, body);
  return { videoPath, bytes: Buffer.byteLength(body) };
}

export function sessionToMotion(session: BrowserSessionRecord, dir: string, repair = true): SessionToMotionResult {
  const storyboard = storyboardFromSession(session, repair);
  const file = writeMotionFile(dir, storyboard);
  return { storyboard, ...file };
}
