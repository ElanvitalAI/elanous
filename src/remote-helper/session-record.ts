import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { recordSurfaceFromBus } from '../capture/frame-recorder.js';
import type { ChannelBus } from '../terminal-matrix/channel-bus.js';
import { debug } from '../debug/log.js';
import { authorizeTailnetRequest, type TailnetAuthDeps, type TailnetPolicy, type TailnetRequest } from './tailnet-helper.js';

export interface RemoteHelpReceipt {
  sessionId: string;
  surfaceId: string;
  consentedAt: number;
  endedAt: number;
  status: 'complete' | 'support-failed' | 'no-frames';
  recording: { file: 'session.cast'; format: 'asciicast-v2'; frames: number; sha256: string };
}

/** Trusted local host boundary: never construct this from a remote request body.
 * The surface must publish redacted frames. Consent is separate from tailnet access;
 * the local prompt must identify the surface and disclose recording before answering.
 * This entry records terminal frames, not desktop pixels or audio. */
export interface RemoteHelpHost extends TailnetAuthDeps {
  bus: ChannelBus;
  surfaceId: string;
  stateRoot?: string;
  consent(prompt: { sessionId: string; surfaceId: string; peer: string; message: string }): Promise<boolean>;
  support(): Promise<void>;
}

/** One authorized, explicitly consented support session → one recording and receipt.
 * Receipt publication is last: a storage failure rejects instead of reporting success.
 * A leftover directory without receipt is incomplete and requires local inspection.
 * No process is spawned; transport and surface ownership stay with the local host. */
export async function runRecordedRemoteHelp(
  request: TailnetRequest, policy: TailnetPolicy, host: RemoteHelpHost,
): Promise<{ status: 'denied' } | { status: 'finished'; receipt: RemoteHelpReceipt; directory: string }> {
  const sessionId = randomUUID();
  if (request.verb !== 'remote-support' || !await authorizeTailnetRequest(request, policy, host)) {
    debug.log('remote-help.session', 'denied', { sessionId, reason: 'authorization' });
    return { status: 'denied' };
  }
  const surfaceId = host.surfaceId;
  const accepted = await host.consent({ sessionId, surfaceId, peer: request.peer,
    message: 'Record this remote support terminal session and save a local receipt?' });
  if (accepted !== true) {
    debug.log('remote-help.session', 'denied', { sessionId, reason: 'recording-consent' });
    return { status: 'denied' };
  }
  const consentedAt = Date.now();
  const directory = join(host.stateRoot ?? elanousStateRoot(), 'remote-help', sessionId);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Establish writable storage before support starts; exclusive creation avoids overwrites.
  const pending = join(directory, 'receipt.pending.json');
  writeFileSync(pending, JSON.stringify({ sessionId, surfaceId, consentedAt, status: 'recording' }), { flag: 'wx', mode: 0o600 });
  const recording = recordSurfaceFromBus(host.bus, surfaceId, { title: 'Remote support session' });
  let status: RemoteHelpReceipt['status'] = 'complete';
  let cast = '';
  debug.log('remote-help.session', 'recording', { sessionId });
  try { await host.support(); }
  catch { status = 'support-failed'; }
  finally { cast = recording.stop(); }
  if (status === 'complete' && recording.frameCount === 0) status = 'no-frames';
  try {
    writeFileSync(join(directory, 'session.cast'), cast, { flag: 'wx', mode: 0o600 });
    const receipt: RemoteHelpReceipt = { sessionId, surfaceId, consentedAt, endedAt: Date.now(), status,
      recording: { file: 'session.cast', format: 'asciicast-v2', frames: recording.frameCount,
        sha256: createHash('sha256').update(cast).digest('hex') } };
    writeFileSync(pending, JSON.stringify(receipt) + '\n', { mode: 0o600 });
    renameSync(pending, join(directory, 'receipt.json'));
    debug.log('remote-help.session', 'finished', { sessionId, status, frames: recording.frameCount });
    return { status: 'finished', receipt, directory };
  } catch (error) {
    debug.log('remote-help.session', 'receipt-failed', { sessionId, recovery: 'Inspect the incomplete local session before retrying.' });
    throw error;
  }
}
