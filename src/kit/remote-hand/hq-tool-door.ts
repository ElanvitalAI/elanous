// REMOTE-HAND-HQ-STATE — the HQ side: `eln work hq-tool <runtime> --args-b64 <json>` runs one ledger runtime on THIS host for a
// remote hand and prints one answer line. It is reached only through a remote hand's wrapper (src/kit/remote-hand · the wrapper
// fixes ELANOUS_TRACK to the hand's seat and sets ELANOUS_REMOTE_HOST); without that mark it refuses, so a misnamed wrapper on a
// remote host can never turn the door into a local write.
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolRuntime, ToolRuntimeContext } from '../../tool-runtime/types.js';
import { HQ_WORK_CELLS, type HqDoorAnswer, type RemoteHandEnv } from './hq-ledger.js';

const SURFACES = new Set(['tui', 'skill', 'chat', 'dashboard', 'mcp']);

export interface HqToolDoorDeps {
  readonly env?: RemoteHandEnv;
  /** The ledger runtimes by id (default ALL_OPS_LEDGER_RUNTIMES · their unwrapped run). */
  readonly runtimes?: () => readonly ToolRuntime<any, any>[];
  /** HQ working-board cells (default tui/seat-work-pull checklistCells). */
  readonly workCells?: () => unknown[];
  /** Where a write's first answer is kept by request id (default <instance>/remote-hand/hq-requests). */
  readonly requestsDir?: string;
  readonly now?: () => number;
}

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

function liveRequestsDir(): string {
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  return join(effectiveInstanceRoot(), 'remote-hand', 'hq-requests');
}

/** Drop kept answers older than a day (a retry of a lost write comes within minutes). Fail-soft. */
function pruneRequests(dir: string, now: number): void {
  try {
    for (const name of readdirSync(dir)) {
      // Source: the remote side reuses a lost write's id for 15 min (hq-ledger writeRequestId) — a day keeps every retry with room.
      try { if (now - statSync(join(dir, name)).mtimeMs > 24 * 3_600_000) rmSync(join(dir, name), { force: true }); } catch { /* raced */ }
    }
  } catch { /* no dir yet */ }
}

function liveRuntimes(): readonly ToolRuntime<any, any>[] {
  return (require('../../tool-runtime/ops-ledger-runtimes.js') as typeof import('../../tool-runtime/ops-ledger-runtimes.js')).ALL_OPS_LEDGER_RUNTIMES;
}

/** Run one door call → {answer, exit}. exit 0 = the answer line holds the tool's result or the tool's own error · 2 = refused. */
export async function runHqToolDoor(runtimeId: string, input: { argsB64: string; surface?: string; requestId?: string }, deps: HqToolDoorDeps = {}): Promise<{ answer: HqDoorAnswer; exit: number }> {
  const env = deps.env ?? process.env;
  const seat = env.ELANOUS_TRACK?.trim();
  if (!env.ELANOUS_REMOTE_HOST?.trim() || !seat) {
    return { answer: { ok: false, error: 'hq-tool: not reached through a remote-hand wrapper (ELANOUS_REMOTE_HOST · ELANOUS_TRACK) — refused' }, exit: 2 };
  }
  let args: Record<string, unknown>;
  try {
    const parsed = JSON.parse(Buffer.from(input.argsB64, 'base64').toString('utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    args = parsed as Record<string, unknown>;
  } catch (error) {
    return { answer: { ok: false, error: `hq-tool: --args-b64 is not a JSON object (${error instanceof Error ? error.message : String(error)})` }, exit: 2 };
  }
  if (runtimeId === HQ_WORK_CELLS) {
    try {
      const cells = (deps.workCells ?? (() => (require('../../tui/seat-work-pull.js') as typeof import('../../tui/seat-work-pull.js')).checklistCells()))();
      return { answer: { ok: true, result: cells }, exit: 0 };
    } catch (error) { return { answer: { ok: false, error: error instanceof Error ? error.message : String(error) }, exit: 0 }; }
  }
  const rt = (deps.runtimes ?? liveRuntimes)().find((r) => r.id === runtimeId);
  if (!rt) return { answer: { ok: false, error: `hq-tool: unknown ledger runtime ${runtimeId}` }, exit: 2 };
  const surface = SURFACES.has(input.surface ?? '') ? input.surface! : 'tui';
  // MCP: the wrapper's fixed seat is the authenticated seat (the remote side forwards only its own seat's MCP calls).
  const ctx: ToolRuntimeContext = { surface: surface as ToolRuntimeContext['surface'], ...(surface === 'mcp' ? { authenticatedSeat: seat } : {}) };
  const run = (rt as { localRun?: ToolRuntime<any, any>['run'] }).localRun ?? rt.run.bind(rt);
  const once = async (): Promise<HqDoorAnswer> => {
    try { return { ok: true, result: await run(args, ctx) }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
  };
  if (input.requestId === undefined) return { answer: await once(), exit: 0 };
  // A write with a request id: the first answer is kept · the same id again returns it (a lost answer's retry never writes twice).
  if (!REQUEST_ID.test(input.requestId)) return { answer: { ok: false, error: `hq-tool: bad --request-id ${input.requestId}` }, exit: 2 };
  const dir = deps.requestsDir ?? liveRequestsDir();
  const kept = join(dir, `${input.requestId}.json`);
  const lock = join(dir, `${input.requestId}.lock`);
  const read = (): HqDoorAnswer | null => { try { return JSON.parse(readFileSync(kept, 'utf8')) as HqDoorAnswer; } catch { return null; } };
  const first = read();
  if (first) return { answer: first, exit: 0 };
  mkdirSync(dir, { recursive: true });
  pruneRequests(dir, (deps.now ?? Date.now)());
  try { closeSync(openSync(lock, 'wx')); }
  catch {
    const raced = read();
    if (raced) return { answer: raced, exit: 0 };
    return { answer: { ok: false, error: `hq-tool: request ${input.requestId} is still running on HQ — read the ledger (MsgList / ChecklistList) before writing again` }, exit: 2 };
  }
  try {
    const answer = await once();
    writeFileSync(`${kept}.tmp`, JSON.stringify(answer));
    renameSync(`${kept}.tmp`, kept);
    return { answer, exit: 0 };
  } finally { rmSync(lock, { force: true }); }
}
