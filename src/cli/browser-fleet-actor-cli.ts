import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { nexusRootDir } from '../nexus/paths.js';
import { bindWorkerRegistryFront } from '../nexus/worker-registry/api.js';
import { postBrowserFleetStop } from '../nexus/worker-registry/browser-fleet-inbox.js';
import { PNG_SIGNATURE, type BrowserActorWireEvent } from '../nexus/worker-registry/browser-fleet-ssh.js';
import { BROWSER_FLEET_LINE, readBrowserFleetWatch } from '../nexus/worker-registry/browser-fleet-watch.js';
import { parseBrowserFleetPolicy } from '../nexus/worker-registry/browser-fleet.js';
import { buildBrowserDrivers, createBrowserLedger, parseBrowserWorkerPolicy, runBrowserTask } from '../nexus/worker-registry/browser-providers.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { WorkerWatchEvent } from '../nexus/worker-registry/types.js';

const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');

const registryPath = () => join(nexusRootDir(), 'worker-registry.sqlite');
const browserDir = () => join(getElanousConfigDir(), parseBrowserWorkerPolicy().ledgerDir);
const send = (event: unknown) => new Promise<void>((resolve, reject) => {
  process.stdout.write(BROWSER_FLEET_LINE + JSON.stringify(event) + '\n', (error) => error ? reject(error) : resolve());
});

async function readPng(path: string, maxBytes: number): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('Browser screenshot exceeds the fleet policy limit.');
    const png = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(png, 0, png.length, 0);
    if (bytesRead !== stat.size || !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
      || !png.subarray(-PNG_END.length).equals(PNG_END)) throw new Error('Invalid browser screenshot.');
    return png.toString('base64');
  } finally {
    await file.close();
  }
}

export async function runActor() {
  const policy = parseBrowserWorkerPolicy();
  const fleet = parseBrowserFleetPolicy();
  const ledger = createBrowserLedger(browserDir());
  const abort = new AbortController();
  const inbox = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = inbox[Symbol.asyncIterator]();
  const publish = (event: BrowserActorWireEvent) => send(event);

  try {
    const first = await lines.next();
    if (first.done) return;
    const request = JSON.parse(first.value);
    const url = new URL(request.url);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || typeof request.goal !== 'string') {
      throw new Error('A browser fleet actor requires an HTTP(S) page and a visit goal.');
    }
    void (async () => {
      while (true) {
        const next = await lines.next();
        if (next.done || JSON.parse(next.value).type === 'stop') break;
      }
    })().catch(() => undefined).finally(() => abort.abort());

    const runId = randomUUID();
    const previewPath = join(ledger.dir, 'shots', `${runId}.preview.png`);
    let preview = Promise.resolve();
    const ready = () => {
      preview = preview.then(async () => {
        if (abort.signal.aborted) return;
        const png = await readPng(previewPath, fleet.maxScreenshotBytes).catch(() => null);
        if (png) await publish({ type: 'frame', png });
      }).catch(() => undefined);
    };
    const store = new WorkerRegistryStore(registryPath());
    try {
      const drivers = buildBrowserDrivers(policy);
      const localOrder = policy.localOrder.filter((id) => policy.providers[id]?.driver === 'ego-browser');
      await publish({ type: 'progress', observation: { state: 'working', url: url.href } });
      const record = await runBrowserTask({
        store, ledger, policy: { ...policy, localOrder, overflowReasons: [] }, drivers,
        url: url.href, goal: request.goal, runId, command: 'browser fleet visit', signal: abort.signal, preview: { path: previewPath, ready },
      });
      await preview;
      if (record.ok && record.screenshotPath && !abort.signal.aborted) {
        await publish({ type: 'progress', observation: { title: record.title ?? undefined, text: record.textHead, url: record.url ?? url.href } });
        await publish({ type: 'frame', png: await readPng(record.screenshotPath, fleet.maxScreenshotBytes) });
        await publish({ type: 'result', ok: true, summary: record.textHead || record.title || url.href });
      } else {
        await publish({ type: 'result', ok: false, summary: abort.signal.aborted ? 'Browser visit stopped.' : record.card?.body ?? 'Browser visit did not return a screenshot.' });
      }
    } finally {
      await unlink(previewPath).catch(() => undefined);
      store.close();
    }
  } catch (error) {
    await publish({ type: 'result', ok: false, summary: error instanceof Error ? error.message : String(error) });
  } finally {
    inbox.close();
    process.stdin.pause();
  }
}

export async function watchFleet(cursor?: string) {
  const path = registryPath();
  const store = new WorkerRegistryStore(path);
  const reader = bindWorkerRegistryFront(store).sseFromLastEventId(cursor ?? null).getReader();
  const decoder = new TextDecoder();
  const { maxScreenshotBytes } = parseBrowserFleetPolicy();
  const screenshotDir = resolve(browserDir(), 'fleet-shots');
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const json = decoder.decode(value).split('\n').find((line) => line.startsWith('data: '));
      if (!json) continue;
      const watch = readBrowserFleetWatch(JSON.parse(json.slice(6)) as WorkerWatchEvent);
      if (!watch) continue;
      if (watch.event.type !== 'frame') {
        await send(watch);
        continue;
      }
      const path = resolve(watch.event.path);
      if (dirname(path) !== screenshotDir || !/^[0-9a-f-]{36}\.png$/i.test(basename(path))) continue;
      const png = await readPng(path, maxScreenshotBytes).catch(() => null);
      if (png) await send({ ...watch, event: { type: 'frame', png } });
    }
  } finally {
    await reader.cancel();
    store.close();
  }
}

export function stopFleet(id: string) {
  const store = new WorkerRegistryStore(registryPath());
  try {
    const row = store.getWorker(id);
    if (!row || row.kind !== 'browser' || !row.host || !row.fanout || row.actualState === 'done' || row.actualState === 'failed') {
      throw new Error('This remote browser visit is no longer running.');
    }
    postBrowserFleetStop(id, new Date(Date.now() + parseBrowserFleetPolicy().actorTimeoutMs).toISOString());
  } finally {
    store.close();
  }
}
