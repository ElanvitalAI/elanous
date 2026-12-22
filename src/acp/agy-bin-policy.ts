import { spawn } from 'node:child_process';
import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadBodyLoginPolicy } from '../kit/body-login/index.js';

let policy: ReturnType<typeof loadBodyLoginPolicy> | undefined;
export function agyBinPolicy() {
  policy ??= loadBodyLoginPolicy();
  const { binCandidates, binLaunchTimeoutMs, binHeldRecheckMs } = policy.bodies.agy;
  if (!binCandidates?.length || !binLaunchTimeoutMs || binHeldRecheckMs === undefined || !policy.remedies.gatekeeper) throw new Error('body-login policy: agy bin candidates, launch timeout, held recheck and gatekeeper remedy required');
  return { candidates: binCandidates, timeoutMs: binLaunchTimeoutMs, heldRecheckMs: binHeldRecheckMs, remedy: policy.remedies.gatekeeper };
}

/** The policy candidates with `~/` expanded — the one list every agy caller walks (vendor build first). */
export function agyBinCandidatePaths(home = homedir()): string[] {
  return agyBinPolicy().candidates.map(c => c.startsWith('~/') ? join(home, c.slice(2)) : c);
}

/** First policy candidate that exists and is executable (null = none) — for one-shot CLI calls such as `agy -p /usage`. */
export function firstAgyBinCandidate(home = homedir()): string | null {
  for (const p of agyBinCandidatePaths(home)) { try { accessSync(p, fsConstants.X_OK); return p; } catch { /* next */ } }
  return null;
}

/** `aborted` = killed by its starter's signal — never cached; a caller sharing that probe simply probes again. */
type Probe = 'ok' | 'gatekeeper-held' | 'error' | 'aborted';
const cache = new Map<string, { result: Promise<Probe>; expiresAt: number }>();
/** `signal` aborts (SIGKILL) a probe this call started — a cached probe from another caller is left alone. */
export function probeAgyBin(path: string, timeoutMs: number, env?: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<Probe> {
  const absolute = resolve(path);
  let key: string;
  try { const s = statSync(absolute); key = `${absolute}\0${s.mtimeMs}\0${s.size}`; } catch { return Promise.resolve('error'); }
  const existing = cache.get(key);
  if (existing && Date.now() < existing.expiresAt) return existing.result;
  const result = new Promise<Probe>((done) => {
    let timedOut = false;
    const child = spawn(absolute, ['--version'], { env, stdio: 'ignore' });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    let aborted = false;
    const onAbort = () => { aborted = true; child.kill('SIGKILL'); };
    signal?.addEventListener('abort', onAbort, { once: true });
    // The timer dies with this process: a probe macOS holds then stays for days (12-10~22 minim5: six, each keeping its folder in use).
    const onExit = () => { child.kill('SIGKILL'); };
    process.once('exit', onExit);
    const finish = (r: Probe) => { clearTimeout(timer); process.off('exit', onExit); signal?.removeEventListener('abort', onAbort); done(r); };
    child.once('error', () => finish('error'));
    child.once('close', (code) => finish(timedOut ? 'gatekeeper-held' : aborted ? 'aborted' : code === 0 ? 'ok' : 'error'));
  });
  const entry = { result, expiresAt: Infinity };
  cache.set(key, entry);
  void result.then(r => {
    if (cache.get(key) !== entry) return;
    if (r === 'error' || r === 'aborted') cache.delete(key);
    else if (r === 'gatekeeper-held') entry.expiresAt = Date.now() + agyBinPolicy().heldRecheckMs;
  });
  return result;
}
