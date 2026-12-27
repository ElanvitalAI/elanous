import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { designGenProvider, type DesignGenPorts } from '../../graph-runner/genjob-design-provider.js';
import { SubmitRefused } from '../../graph-runner/gen-job.js';

type Order = { id: string; ask: string; jobId?: string; began: string; previous?: string };
type Scope = { root: string; project: string; board: string; person: string; space?: string };
const uuid = /^[a-f0-9-]{36}$/;
const folder = (scope: Scope) => join(scope.root, 'design-generation', 'board-orders', createHash('sha256').update(JSON.stringify(scope.space ? [scope.project, scope.board, scope.person, scope.space] : [scope.project, scope.board, scope.person])).digest('hex'));
const file = (scope: Scope, id: string) => { if (!uuid.test(id)) throw new Error('Invalid order'); return join(folder(scope), `${id}.json`); };
function read(scope: Scope, id: string): Order {
  const row = JSON.parse(readFileSync(file(scope, id), 'utf8')) as Order;
  if (row.id !== id || typeof row.ask !== 'string' || !row.ask || typeof row.began !== 'string' || (row.jobId !== undefined && !uuid.test(row.jobId))) throw new Error('Unreadable order');
  return row;
}
function save(scope: Scope, order: Order) {
  const path = file(scope, order.id), temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(order), { mode: 0o600 });
  renameSync(temp, path);
}
async function view(order: Order, device: DesignGenPorts) {
  if (!order.jobId) return { id: order.id, state: 'unknown', began: order.began, previous: order.previous };
  const phase = await device.poll(order.jobId);
  const cost = await device.cost(order.jobId);
  let boardId: string | undefined;
  if (phase.state === 'done') {
    const draft: unknown = JSON.parse(new TextDecoder().decode((await device.fetch(phase.resultId)).bytes));
    if (draft && typeof draft === 'object' && 'board' in draft) {
      const board = (draft as { board: unknown }).board;
      if (board && typeof board === 'object' && 'id' in board && typeof board.id === 'string') boardId = board.id;
    }
    if (!boardId) throw new Error('Unreadable draft');
  }
  return { id: order.id, jobId: order.jobId, ...phase, began: 'began' in phase && phase.began ? phase.began : order.began, cost, previous: order.previous, ...(boardId ? { boardId } : {}) };
}
/** No read or restart starts work. Unknown reservation means a person must inspect it. */
export async function listDesignOrders(scope: Scope, device: DesignGenPorts) {
  let names: string[];
  try { names = readdirSync(folder(scope)).filter(name => /^[a-f0-9-]{36}\.json$/.test(name)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  return Promise.all(names.map(async name => {
    const id = name.slice(0, -5);
    try { return await view(read(scope, id), device); } catch { return { id, state: 'unknown' as const }; }
  }));
}
async function submit(scope: Scope, device: DesignGenPorts, order: Order) {
  save(scope, order); // Reserve before calling the provider, even when its answer is lost.
  try {
    const { jobId } = await designGenProvider(device).submit({ kind: 'screen', ask: order.ask }, {});
    save(scope, { ...order, jobId });
    return view({ ...order, jobId }, device);
  } catch (error) {
    if (error instanceof SubmitRefused) { unlinkSync(file(scope, order.id)); throw error; }
    return view(order, device);
  }
}
export async function startDesignOrder(scope: Scope, device: DesignGenPorts, ask: string) {
  if (!ask.trim()) throw new SubmitRefused('A design request is required');
  mkdirSync(folder(scope), { recursive: true, mode: 0o700 });
  return submit(scope, device, { id: randomUUID(), ask, began: new Date().toISOString() });
}
/** One reservation per stopped order, even across server processes or lost responses. */
export async function retryDesignOrder(scope: Scope, device: DesignGenPorts, id: string) {
  const previous = read(scope, id);
  if (!previous.jobId || (await device.poll(previous.jobId)).state !== 'stopped') throw new SubmitRefused('The order is not known to be stopped.');
  const marker = join(folder(scope), `${id}.retry`);
  const next: Order = { id: randomUUID(), ask: previous.ask, began: new Date().toISOString(), previous: id };
  try { writeFileSync(marker, next.id, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const existing = readFileSync(marker, 'utf8');
    try { return await view(read(scope, existing), device); } catch { return { id: existing, state: 'unknown' as const }; }
  }
  try { return await submit(scope, device, next); }
  catch (error) {
    // An explicit refusal guarantees no order was taken, unlike an uncertain transport error.
    if (error instanceof SubmitRefused) { unlinkSync(marker); }
    throw error;
  }
}
