import policy from '../../graphs/policies/vault-sidechannel.yaml';

export type CaptureState = Partial<Record<'microphone' | 'camera' | 'screenShare' | 'recording', boolean>>;
export interface CaptureStatePort { state(): CaptureState | Promise<CaptureState> }
export interface SecretWindow { start: number; end?: number; region: 'full-frame'; visual: 'opaque'; audio: 'mute' }
export interface SecretEntryPort {
  capture?: CaptureStatePort;
  /** The action this entry belongs to was cancelled: the question closes and the answer is no. */
  signal?: AbortSignal;
  confirm(message: string, signal: AbortSignal): Promise<boolean>;
}
export const captureWarning = String(policy.warning);
const timeoutMs = Math.min(120000, Math.max(1000, Number(policy.confirmation_timeout_ms) || 1000));
const windows: SecretWindow[] = [];
const recorders = new Set<object>();
const windowCloseListeners = new Set<() => void>();
export const secretWindows = () => windows.map(w => ({ ...w }));
export const secretWindowActive = () => windows.some(w => w.end === undefined);
export function onSecretWindowClose(listener: () => void): () => void {
  windowCloseListeners.add(listener);
  return () => { windowCloseListeners.delete(listener); };
}
export function registerSecretRecorder() {
  const recorder = {};
  recorders.add(recorder);
  return () => { recorders.delete(recorder); };
}

/** Asks only when a capture is known to run: one of ours (registered after installing the media filter below) or one the port
 * reports. Unknown is not asked about (piped keys and saved sign-ins keep working); what Elanous records is masked either way. */
export async function beginSecretEntry(port?: SecretEntryPort): Promise<() => void> {
  let state: CaptureState = {};
  try { state = await port?.capture?.state() ?? {}; } catch { /* unavailable is unknown */ }
  const risky = recorders.size > 0 || ['microphone', 'camera', 'screenShare', 'recording'].some(k => state[k as keyof CaptureState] === true);
  if (risky) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    try {
      const allowed = await Promise.race([
        port?.confirm(captureWarning, controller.signal) ?? Promise.resolve(false),
        // Not a wait of ours: the end of patience with a guard that does not answer; it then counts as «not safe».
        new Promise<boolean>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(false); }, timeoutMs); }),
        new Promise<boolean>(resolve => {
          cancel = () => { controller.abort(); resolve(false); };
          if (port?.signal?.aborted) cancel(); else port?.signal?.addEventListener('abort', cancel, { once: true });
        }),
      ]);
      if (allowed !== true) throw new Error('Secret entry paused. Confirm the capture warning to continue.');
    } catch { throw new Error('Secret entry paused. Confirm the capture warning to continue.'); }
    finally { clearTimeout(timer); if (cancel) port?.signal?.removeEventListener('abort', cancel); controller.abort(); }
  }
  const window: SecretWindow = { start: Date.now(), region: 'full-frame', visual: 'opaque', audio: 'mute' };
  windows.push(window);
  return () => {
    if (window.end !== undefined) return;
    window.end = Date.now();
    for (const listener of [...windowCloseListeners]) listener();
  };
}

/** Destructive privacy mask (stronger than blur); raw pixels/audio must never reach persistence.
 * Use acquisition timestamps, including delayed buffers. Open windows cover all subsequent samples. */
export function protectSecretMedia<T extends Uint8Array | Float32Array>(data: T, start: number, end = start): T {
  const masked = windows.some(w => start <= (w.end ?? Infinity) && end >= w.start);
  const copy = data.slice() as T;
  if (masked) copy.fill(0);
  return copy;
}

/** Adapter for owned AV captures. The sink receives only masked copies, never raw samples. */
export function secretCapture(sink: (frame: Uint8Array, audio: Float32Array, manifest: { secretWindows: SecretWindow[] }) => void) {
  const unregister = registerSecretRecorder();
  let stopped = false;
  return {
    write(frame: Uint8Array, audio: Float32Array, start: number, end: number) {
      if (stopped || !Number.isFinite(start) || !Number.isFinite(end) || end < start) throw new Error('Invalid capture window');
      sink(protectSecretMedia(frame, start, end), protectSecretMedia(audio, start, end), { secretWindows: secretWindows() });
    },
    stop() { stopped = true; unregister(); },
  };
}
