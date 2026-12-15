import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { weaveToRunCanvas } from '../../../apps/desktop/src/atelier-canvas/canvas-weave.js';
import type { RemoteCard } from '../../../apps/desktop/src/atelier-canvas/canvas-elanous.js';
import canvas from '../../../graphs/policies/atelier-canvas.yaml';
import type { GraphCapabilityRegistry } from '../../graph-runner/capabilities.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { seatsFile } from '../../kit/compute-grant/client.js';
import { isStudioRecord, type AppBridgeOptions } from '../../kit/studio-mcp/app-bridge.js';
import { studioSeatContext } from '../../kit/studio-mcp/weave-capabilities.js';
import { runStudioWeave } from '../../kit/studio-mcp/weave-run.js';
import { jsonResponse } from './json-response.js';

const { route, folder } = canvas.elanous_run;
interface Snapshot { cards: RemoteCard[]; done: boolean; interrupted?: boolean }
const live = new Map<string, { snapshot: Snapshot; stop: () => void }>();
// In-process callers can supply the app launch boundary without changing other requests.
export const canvasAppBridge = new AsyncLocalStorage<AppBridgeOptions>();

export function isAtelierCanvasRunRoute(path: string) {
  return path === route || path.startsWith(route + '/');
}

function save(file: string, snapshot: Snapshot) {
  writeFileSync(file + '.tmp', JSON.stringify(snapshot), { mode: 0o600 });
  renameSync(file + '.tmp', file);
}

function read(file: string): Snapshot {
  const snapshot = JSON.parse(readFileSync(file, 'utf8')) as Snapshot;
  if (!snapshot.done) {
    snapshot.interrupted = snapshot.done = true;
    for (const card of snapshot.cards) if (card.state === 'running') card.state = 'interrupted';
    save(file, snapshot);
  }
  return snapshot;
}

export async function handleAtelierCanvasRun(method: string, path: string, req: Request, providers?: GraphCapabilityRegistry) {
  const root = effectiveInstanceRoot();
  const id = path.slice(route.length + 1);
  const fileFor = (key: string) => join(root, folder, key, 'status.json');
  if (method === 'GET' || method === 'DELETE') {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return jsonResponse({ error: 'run-id' }, 400);
    const file = fileFor(id);
    const run = live.get(file);
    try {
      if (method === 'DELETE') run?.stop();
      return jsonResponse(run?.snapshot ?? read(file));
    } catch (error) {
      return jsonResponse({ error: 'run-unavailable' }, (error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500);
    }
  }
  if (method !== 'POST') return jsonResponse({ error: 'method' }, 405);
  const body = await req.json().catch(() => null);
  if (!isStudioRecord(body) || typeof body.yaml !== 'string' || !isStudioRecord(body.input)
      || (body.locale !== 'en' && body.locale !== 'ko')) return jsonResponse({ error: 'body' }, 400);
  const { yaml, input, locale } = body;
  const model = weaveToRunCanvas(yaml);
  let graphId: unknown;
  if (!('refused' in model) && id) {
    try { graphId = parse(yaml, { maxAliasCount: 0 })?.graph?.id; }
    catch { return jsonResponse({ error: 'weaveBad' }, 400); }
  }
  if ('refused' in model || (id && graphId !== id))
    return jsonResponse({ error: 'weaveBad' }, 400);

  const runId = randomUUID();
  const file = fileFor(runId);
  const dir = join(root, folder, runId);
  const controller = new AbortController();
  const snapshot: Snapshot = { done: false, cards: [] };
  const ctx = studioSeatContext(dir, seatsFile(root), locale);
  const appBridge = canvasAppBridge.getStore();
  function finish() {
    if (snapshot.done) return;
    snapshot.done = true;
    live.delete(file);
    save(file, snapshot);
  }
  function stop() {
    controller.abort();
    for (const card of snapshot.cards) if (card.state === 'running') card.state = 'stopped';
    finish();
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    save(file, snapshot);
  } catch { return jsonResponse({ error: 'run-storage' }, 500); }
  live.set(file, { snapshot, stop });
  void runStudioWeave({
    yaml, input, root: dir, signal: controller.signal, ctxFor: signal => ({ ...ctx(signal), appBridge }),
    extraProviders: providers,
    onCard(id, { state, result, reason }) {
      if (controller.signal.aborted || snapshot.done) return;
      const card: RemoteCard = { id, state, output: result, reason };
      const external = (model.cards.find(c => c.id === id) as { external?: string } | undefined)?.external;
      if (state === 'failed' && external) {
        card.reason = providers?.providers.some(p => p.provides.some(key => key === external))
          ? 'provider-unreachable' : 'provider-missing';
      }
      const index = snapshot.cards.findIndex(c => c.id === id);
      if (index < 0) snapshot.cards.push(card);
      else snapshot.cards[index] = card;
      save(file, snapshot);
    },
  }).then(finish, () => {
    if (snapshot.done) return;
    const current = snapshot.cards.at(-1);
    if (current?.state === 'running') Object.assign(current, { state: 'failed', reason: 'run-error' });
    else {
      const next = model.cards[snapshot.cards.length + 1];
      if (next) snapshot.cards.push({ id: next.id, state: 'failed', reason: 'run-error' });
    }
    finish();
  }).catch(() => controller.abort());
  return jsonResponse({ runId }, 201);
}
