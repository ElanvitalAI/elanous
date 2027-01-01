// REVIEW-WAITS-IN-ONE-PROCESS. The review loop watches one small process per review (its pid, its log, its exit code).
// This client holds no review code: one shared process places and waits for every review (it was 1.2-2.6 GB per review).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, statSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { join } from 'node:path';
import { stateDirSourceForChild } from '../instance/state-dir-source.js';
import { codeRevision } from '../version/code-revision.js';

const EX_TEMPFAIL = 75;
const SERVE = join(import.meta.dir, 'review-wait-serve.ts');
/** One review's own values: the shared process must never keep the first caller's. */
const PER_REVIEW = ['ELANOUS_REVIEW_SLOT_TOKEN', 'ELANOUS_REVIEW_LOOP_HEAD', 'ELANOUS_REVIEW_FLEET_HOST', 'ELANOUS_REVIEW_LOOP_MIX', 'ELANOUS_REVIEW_OVERLOAD_EXCLUDED'];

export type WaitFrame = { out: string } | { err: string } | { code: number };
export interface WaitRequest { readonly argv: string[]; readonly env: Record<string, string | undefined> }

/** Same universe, checkout, repo and installed build = the same shared process. An install starts a new one; the old one ends when its reviews do. */
export function waiterSocket(root: string, cwd: string, env: NodeJS.ProcessEnv, build = codeRevision() ?? ''): string {
  const file = statSync(SERVE);
  const key = createHash('sha256').update([root, cwd, env.GH_REPO ?? '', SERVE, file.ino, file.mtimeMs, build].join('\0')).digest('hex').slice(0, 16);
  const dir = `/tmp/eln-review-wait-${process.getuid?.() ?? 0}`; // a unix socket path has room for ~100 characters
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const own = statSync(dir);
  if (own.uid !== (process.getuid?.() ?? own.uid) || (own.mode & 0o077) !== 0) throw new Error(`${dir} is not private to this user`);
  return join(dir, key + '.sock');
}

const connect = (path: string) => new Promise<Socket | null>(resolve => {
  const s = createConnection(path);
  s.once('connect', () => { s.removeAllListeners('error'); resolve(s); });
  s.once('error', () => { s.destroy(); resolve(null); });
});

export interface WaitPorts {
  readonly env: NodeJS.ProcessEnv; readonly root: string; readonly cwd: string;
  readonly start: (socket: string, env: NodeJS.ProcessEnv) => void;
  /** How long a new shared process may take to listen before this review waits by itself. */
  readonly startMs: number;
  readonly out: (text: string) => void; readonly err: (text: string) => void;
  readonly onStop: (stop: () => void) => void;
}

/** The review's exit code · null = no shared process took it (nothing was started: the caller runs it here) · 'lost' = the shared process died. */
export async function waitForReview(argv: string[], p: WaitPorts): Promise<number | null | 'lost'> {
  const path = waiterSocket(p.root, p.cwd, p.env);
  let link = await connect(path);
  if (!link) {
    const env = { ...p.env };
    for (const key of PER_REVIEW) delete env[key];
    p.start(path, env);
    // the shared process was just started: try its socket again every 200 ms until startMs
    for (const until = Date.now() + p.startMs; !link && Date.now() < until;) { await new Promise(r => setTimeout(r, 200)); link = await connect(path); }
  }
  if (!link) return null;
  const socket = link;
  p.onStop(() => socket.destroy()); // the closed connection stops this review only
  return new Promise(resolve => {
    let held = '';
    let code: number | 'lost' = 'lost';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      held += chunk;
      for (let at = held.indexOf('\n'); at >= 0; at = held.indexOf('\n')) {
        const frame = JSON.parse(held.slice(0, at)) as WaitFrame;
        held = held.slice(at + 1);
        if ('out' in frame) p.out(frame.out); else if ('err' in frame) p.err(frame.err); else code = frame.code;
      }
    });
    socket.on('error', () => { /* close follows */ });
    socket.on('close', () => resolve(code));
    socket.write(JSON.stringify({ argv, env: p.env } satisfies WaitRequest) + '\n');
  });
}

/** What the loop's process does: the review's output and exit code are the shared process's answer. */
export async function reviewClient(argv: string[], root: string, serve = SERVE): Promise<number> {
  let code: number | null | 'lost' = null;
  try {
    code = await waitForReview(argv, { env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root) }, root, cwd: process.cwd(), startMs: 30_000,
      start: (socket, env) => { spawn(process.execPath, [serve, socket], { env, detached: true, stdio: 'ignore' }).unref(); },
      out: text => { process.stdout.write(text); }, err: text => { process.stderr.write(text); },
      onStop: stop => { process.once('SIGTERM', () => { stop(); process.exit(143); }); } });
  } catch (error) { console.error(`review-wait: ${String(error)}`); }
  if (code === 'lost') {
    // A placement answer, not a reviewer failure: the loop asks again and no reviewer is charged.
    const { placementUnavailableResult } = await import('./review-placement.js');
    console.log(JSON.stringify(placementUnavailableResult(Number(argv[2]), 'the shared review waiter ended')));
    return EX_TEMPFAIL;
  }
  if (code !== null) return code;
  console.error('review-wait: no shared waiter, this review waits by itself');
  const { runReviewBody } = await import('./review-body.js');
  return runReviewBody(argv, process.env, root);
}

if (import.meta.main) {
  const { effectiveInstanceRoot } = await import('../instance/resolve.js');
  process.exitCode = await reviewClient(process.argv.slice(2), effectiveInstanceRoot());
}
