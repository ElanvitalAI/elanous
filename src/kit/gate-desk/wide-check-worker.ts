// Keep synchronous Git, GitHub and ledger work off the main-status scheduler's event loop.
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
import { liveDeskStore, loadJobKinds } from './live.js';
import { consumeWideCheckAfterMain, liveWideCheckPorts } from './wide-check.js';

type Work = {
  stateRoot: string;
  repo: string;
  checkedMain: string;
  run: { rc: number; out: string; failingFiles?: readonly string[] };
  now: number;
};

export function runWideCheckWorker(work: Work, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  const worker = new Worker(new URL(import.meta.url), { workerData: { kind: 'wide-check-after-main', work } });
  return new Promise((resolve, reject) => {
    let settled = false;
    const abort = () => worker.postMessage('abort');
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      void worker.terminate().then(() => { if (error) reject(error); else resolve(); }, reject);
    };
    worker.on('message', (message: { error?: string }) => finish(message.error ? new Error(message.error) : undefined));
    worker.on('error', error => finish(error instanceof Error ? error : new Error(String(error))));
    worker.on('exit', code => finish(new Error(`Wide-check worker exited before reporting: ${code}`)));
  });
}

if (!isMainThread && parentPort && workerData?.kind === 'wide-check-after-main') {
  const port = parentPort;
  const work = workerData.work as Work;
  const controller = new AbortController();
  port.on('message', message => { if (message === 'abort') controller.abort(); });
  void consumeWideCheckAfterMain({
    stateRoot: work.stateRoot,
    store: liveDeskStore(work.stateRoot),
    kinds: loadJobKinds(),
    checkedMain: work.checkedMain,
    run: work.run,
    now: work.now,
    ports: liveWideCheckPorts(work.stateRoot, work.repo),
    signal: controller.signal,
  }).then(result => port.postMessage(result.ok ? {} : { error: result.error ?? (result.errors.length ? `${result.errors.length} errors; first: ${result.errors[0]}` : 'Wide-check after-work failed') }),
    error => port.postMessage({ error: String(error) }));
}
