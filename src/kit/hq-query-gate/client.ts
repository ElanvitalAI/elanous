import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../nexus/default-port.js';
import { isHqWrite } from '../remote-hand/hq-ledger.js';
import { HQ_QUERY_PATH, liveHqGatePolicy, parseHqQuery } from './index.js';

type Hit = { status: number; stdout: string; stderr: string };
function request(args: readonly string[], env: NodeJS.ProcessEnv, timeout?: number) {
  const policy = liveHqGatePolicy();
  if (args[0] === '--config-dir' && args[1] === env.ELANOUS_STATE_DIR) args = args.slice(2);
  const seat = env.ELANOUS_TRACK ?? '', host = env.ELANOUS_REMOTE_HOST ?? '';
  const q = parseHqQuery(args, seat, policy, host);
  if (env.ELANOUS_HQ_GATE_OFF || !env.ELANOUS_STATE_DIR || 'refuse' in q ||
      (q.query === 'hq-tool' && isHqWrite(q.runtime)) ||
      (q.query === 'checklist-status' && env.ELANOUS_NEXUS_URL)) return;
  const url = new URL(HQ_QUERY_PATH, env.ELANOUS_HQ_GATE_URL || `http://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}`);
  url.search = new URLSearchParams({ seat, host, state: env.ELANOUS_STATE_DIR }).toString();
  for (const arg of args) url.searchParams.append('a', arg);
  const deadline = Number(env.ELANOUS_HQ_DEADLINE_MS);
  const remaining = Number.isFinite(deadline) && deadline > 0 ? Math.max(1, deadline - Date.now()) : Infinity;
  return { url: url.href, ms: Math.min(timeout || Infinity, policy.queryTimeoutMs, remaining), deadline: Number.isFinite(remaining) ? deadline : undefined };
}

export async function queryHub(req: ReturnType<typeof request>): Promise<Hit | undefined> {
  if (!req) return;
  try {
    const r = await fetch(req.url, { redirect: 'error', signal: AbortSignal.timeout(req.ms), ...(req.deadline ? { headers: { 'x-eln-deadline-ms': String(req.deadline) } } : {}) });
    const code = r.headers.get('x-eln-exit');
    if (r.status === 200 && code && /^\d+$/.test(code))
      return { status: Number(code), stdout: await r.text(), stderr: Buffer.from(r.headers.get('x-eln-stderr-b64') ?? '', 'base64').toString() };
    await r.body?.cancel();
  } catch { /* caller retains its original invocation */ }
}

export function hubRead(args: readonly string[], env: NodeJS.ProcessEnv, timeout?: number) {
  try { return queryHub(request(args, env, timeout)); } catch { return undefined; }
}

// Sync callers cannot pump fetch. One lazy I/O thread per process, with a private reply port per call.
let io: Worker | undefined;
export function hubReadSync(args: readonly string[], env: NodeJS.ProcessEnv, timeout?: number): Hit | undefined {
  const req = request(args, env, timeout);
  if (!req) return;
  if (!io) {
    const worker = io = new Worker(new URL('./client-io.ts', import.meta.url));
    worker.unref();
    worker.on('error', () => { if (io === worker) io = undefined; });
    worker.on('exit', () => { if (io === worker) io = undefined; });
  }
  const { port1, port2 } = new MessageChannel();
  const done = new Int32Array(new SharedArrayBuffer(4));
  try {
    io.postMessage({ req, port: port2, done }, [port2]);
    if (Atomics.wait(done, 0, 0, req.ms) !== 'timed-out') return receiveMessageOnPort(port1)?.message;
  } finally { port1.close(); }
}
