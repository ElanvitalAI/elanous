import policy from '../../../../graphs/policies/booth-studio.yaml';

// What the page may say about a saved file: only what the window reported.
export interface DownloadBridge { onDone(listener: (name: string, state: string) => void): void }
export interface SaveResult { readonly saved: number; readonly asked: number; readonly elsewhere?: boolean }
export type Saved = false | 'here' | 'elsewhere';

type Timer = ReturnType<typeof setTimeout>;
export interface DownloadClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): Timer;
  clearTimeout(timer: Timer): void;
}
const clock: DownloadClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: timer => clearTimeout(timer) };
type Pending = { resolve?: (value: Saved) => void; timer?: Timer };

export function createDownloads(start: (blob: Blob, name: string) => void, bridge: DownloadBridge | undefined, time: DownloadClock = clock) {
  const waiting = new Map<string, Pending[]>();
  let tail = Promise.resolve();
  let nextStart = time.now();
  bridge?.onDone((name, state) => {
    const queue = waiting.get(name);
    const next = queue?.shift();
    if (!queue?.length) waiting.delete(name);
    if (next?.timer !== undefined) time.clearTimeout(next.timer);
    next?.resolve?.(state === 'completed' ? 'here' : state === 'elsewhere' ? 'elsewhere' : false);
  });
  /** Each launch shares one pacing queue, including calls from different UI actions. */
  function save(blob: Blob, name: string): Promise<Saved> {
    return new Promise(resolve => {
      const launch = async () => {
        const wait = Math.max(0, nextStart - time.now());
        if (wait) await new Promise<void>(done => time.setTimeout(done, wait));
        nextStart = time.now() + policy.export.download_interval_ms;
        if (!bridge) {
          try { start(blob, name); } finally { resolve(false); }
          return;
        }
        const pending: Pending = { resolve };
        waiting.set(name, [...(waiting.get(name) ?? []), pending]);
        pending.timer = time.setTimeout(() => {
          // Keep a tombstone: a late response must not credit a later download with the same name.
          pending.resolve?.(false);
          pending.resolve = undefined;
          pending.timer = undefined;
        }, policy.export.download_reply_timeout_ms);
        try { start(blob, name); } catch {
          if (pending.timer !== undefined) time.clearTimeout(pending.timer);
          pending.timer = undefined;
          pending.resolve?.(false);
          pending.resolve = undefined;
        }
      };
      const scheduled = tail.then(launch);
      tail = scheduled.catch(() => { resolve(false); });
    });
  }
  return {
    save,
    async saveAll(files: readonly { readonly data: Blob; readonly name: string }[]): Promise<SaveResult> {
      const done = await Promise.all(files.map((file) => save(file.data, file.name)));
      return { saved: done.filter(Boolean).length, asked: files.length, ...(done.includes('elsewhere') ? { elsewhere: true } : {}) };
    },
  };
}
