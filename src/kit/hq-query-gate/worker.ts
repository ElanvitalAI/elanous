// kit/hq-query-gate/worker — the read model's thread inside nexus. A git/gh/pane read here blocks only this thread (never the
// daemon's event loop); queries are answered one at a time, so the shared context is never built twice at once.
import { parentPort, isMainThread } from 'node:worker_threads';
import type { HqAnswer, HqQuery } from './index.js';

export type WorkerRequest = { readonly id: number; readonly op: 'query'; readonly q: HqQuery } | { readonly id: number; readonly op: 'stats' };
export type WorkerReply =
  | { readonly id: number; readonly ok: true; readonly answer?: HqAnswer; readonly stats?: Record<string, number> }
  | { readonly id: number; readonly ok: false; readonly error: string };

if (!isMainThread && parentPort) {
  const port = parentPort;
  let model: ReturnType<typeof import('./read-model.js').liveReadModel> | undefined;
  const modelOf = (): NonNullable<typeof model> => {
    if (!model) {
      const { liveReadModel } = require('./read-model.js') as typeof import('./read-model.js');
      const { liveHqGatePolicy } = require('./index.js') as typeof import('./index.js');
      model = liveReadModel(() => liveHqGatePolicy());
    }
    return model;
  };
  port.on('message', (req: WorkerRequest) => {
    let reply: WorkerReply;
    try {
      if (req.op === 'stats') reply = { id: req.id, ok: true, stats: { ...modelOf().stats() } };
      else reply = { id: req.id, ok: true, answer: modelOf().run(req.q) };
    } catch (e) {
      reply = { id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    port.postMessage(reply);
  });
}
