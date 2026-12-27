// REVIEW-WAITS-IN-ONE-PROCESS: the one process that places every review of the loop and waits for it (client: review-wait.ts).
import { spawn, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { spawnElanous } from '../instance/spawn-elanous.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { runReviewBody, type ReviewPorts } from './review-body.js';
import { EX_TEMPFAIL, REVIEW_PLACEMENT_FAILED, livePlacementDeps, loadReviewPlacementPolicy, type PlacementRunDeps } from './review-placement.js';
import type { WaitFrame, WaitRequest } from './review-wait.js';

type Ssh = PlacementRunDeps['ssh'];
const MAX_OUTPUT = 64 * 1024 * 1024; // not-policy: buffer bound of one child's output, not an operating value

/** ssh that lets the other reviews go on. `gone` = the caller left: stop the waiter's ssh and never answer (a stopped wait must not
 *  become a lost body, a next host or a charge — before, the waiting process simply died here). */
export function sharedSsh(connectSec: number, gone: AbortSignal, err: (text: string) => void): Ssh {
  return (host, command, o) => new Promise(resolve => {
    if (gone.aborted) return;
    const child = spawn('ssh', ['-T', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${connectSec}`, host, command],
      { stdio: [o.input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const got: Buffer[] = [];
    let size = 0;
    const stop = () => child.kill('SIGTERM');
    // the caller's own time limit for this child: it is stopped when that runs out
    const timer = o.timeoutMs ? setTimeout(stop, o.timeoutMs) : undefined;
    gone.addEventListener('abort', stop, { once: true });
    child.stdout!.on('data', (d: Buffer) => { size += d.length; if (size > MAX_OUTPUT) stop(); else got.push(d); });
    child.stderr!.setEncoding('utf8').on('data', (d: string) => { if (!o.input && (!o.capture || o.reviewOutput)) err(d); });
    child.stdin?.on('error', () => { /* the exit code says it */ });
    if (o.input) child.stdin!.end(o.input);
    let ended = false;
    const end = (rc: number | null) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      gone.removeEventListener('abort', stop);
      if (gone.aborted) return;
      resolve({ rc: size > MAX_OUTPUT ? null : rc, ...(o.capture ? { stdout: Buffer.concat(got) } : {}) });
    };
    child.on('error', () => end(null));
    child.on('close', rc => end(rc));
  });
}

export type RunReview = (r: WaitRequest, io: { out(text: string): void; err(text: string): void; gone: AbortSignal }) => Promise<number>;

/** Serve until no review has been here for `idleMs`. One review's error ends that review only. */
export async function serveReviews(path: string, run: RunReview, idleMs: number): Promise<'served' | 'already-served'> {
  // Several first reviews may each start a process. One at a time looks at the socket, removes a dead one and listens.
  const turn = await acquireLockAsync(`${path}.lock`, { breakDeadHolder: true });
  try {
    const server = await listenAlone(path, run, idleMs);
    if (!server) return 'already-served';
    turn.release();
    await server.closed;
    return 'served';
  } finally { turn.release(); }
}

async function listenAlone(path: string, run: RunReview, idleMs: number): Promise<{ closed: Promise<void> } | null> {
  const alive = await new Promise<boolean>(r => { const s = createConnection(path, () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
  if (alive) return null;
  rmSync(path, { force: true });
  return new Promise((resolve, reject) => {
    let ended = () => {};
    const closed = new Promise<void>(r => { ended = r; });
    let open = 0;
    let idle: ReturnType<typeof setTimeout> | undefined;
    // with no review connected for idleMs the shared process ends, so a new build starts a new one
    const rest = () => { clearTimeout(idle); if (open === 0) idle = setTimeout(() => server.close(() => ended()), idleMs); };
    const server = createServer((socket: Socket) => {
      open++; clearTimeout(idle);
      const gone = new AbortController();
      const send = (f: WaitFrame) => { if (!socket.destroyed) socket.write(JSON.stringify(f) + '\n'); };
      let held = '', asked = false;
      socket.setEncoding('utf8');
      socket.on('error', () => { /* close follows */ });
      socket.on('close', () => { gone.abort(); open--; rest(); });
      socket.on('data', (chunk: string) => {
        if (asked) return;
        held += chunk;
        const at = held.indexOf('\n');
        if (at < 0) return;
        asked = true;
        const io = { out: (text: string) => send({ out: text }), err: (text: string) => send({ err: text }), gone: gone.signal };
        void (async () => run(JSON.parse(held.slice(0, at)) as WaitRequest, io))()
          .catch(error => { io.err(String(error) + '\n'); return EX_TEMPFAIL; })
          .then(code => { send({ code }); socket.end(); });
      });
    });
    server.on('error', reject);
    server.listen(path, () => { rest(); resolve({ closed }); });
  });
}

/** The same request, placement and result as a review that waits alone; only ssh, the local child and the output are this caller's. */
export function sharedRun(root: string, ports: () => ReviewPorts, policy = loadReviewPlacementPolicy()): RunReview {
  return ({ argv, env }, io) => runReviewBody(argv, env as NodeJS.ProcessEnv, root, {
    policy, ports: { ...ports(), ssh: sharedSsh(policy.sshConnectTimeoutSec, io.gone, io.err),
      out: bytes => io.out(bytes.toString()), fail: why => io.err(`${REVIEW_PLACEMENT_FAILED}: ${why}\n`),
      // the review's own wait between placement tries; it ends early when the caller goes away
      sleep: ms => new Promise(resolve => { const t = setTimeout(() => resolve(true), ms); io.gone.addEventListener('abort', () => clearTimeout(t), { once: true }); }) },
    print: io.out, err: io.err,
    local: (args, childEnv) => new Promise((resolve, reject) => {
      const child: ChildProcess = spawnElanous(args, { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      const stop = () => child.kill('SIGTERM');
      if (io.gone.aborted) stop(); else io.gone.addEventListener('abort', stop, { once: true });
      child.stdout!.setEncoding('utf8').on('data', (d: string) => io.out(d));
      child.stderr!.setEncoding('utf8').on('data', (d: string) => io.err(d));
      child.once('error', reject);
      child.once('close', rc => resolve(rc ?? EX_TEMPFAIL));
    }),
  });
}

if (import.meta.main) {
  const root = effectiveInstanceRoot();
  await serveReviews(process.argv[2]!, sharedRun(root, () => livePlacementDeps(root, { loopRoute: 'review' })), 600_000);
  process.exit(0);
}
