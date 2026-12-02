// ELN-INPUT-API — the pane input socket (내부 문서 `ELN-INPUT-API` §2 «소켓»).
// 대표 12-02 17:1x «현재 active tab 에서 미션 작업대와 연결된 것이죠?» — each eln pane has its own door, so a request reaches
// exactly the eln it was meant for.
//
// `<dirname(ELANOUS_ELS_SOCKET)>/eln-input/<ELANOUS_ELS_PANE>.sock` · folder 0700 · socket 0600 (same uid only — who may
// call is the els server's judgement at its own door). One JSON line in → one JSON line out → the connection closes.
// A socket file nobody answers on is stale (a crashed eln) and is replaced; one that answers belongs to a live eln in the
// same pane, and this one then opens no socket (logged) instead of stealing it.
import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';

/** A pane id becomes a file name: no separators, no dot-names. */
const PANE_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/** The input socket path for this eln, or null when it does not run inside an els pane. */
export function elnInputSocketPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const pane = env.ELANOUS_ELS_PANE?.trim();
  const socket = env.ELANOUS_ELS_SOCKET?.trim();
  if (!pane || !socket || !PANE_NAME.test(pane)) return null;
  return join(dirname(socket), 'eln-input', `${pane}.sock`);
}

export interface ElnInputServer {
  readonly path: string;
  close(): void;
}

export interface ElnInputServerOptions {
  readonly path: string;
  /** One request line is at most this many bytes (policy `request_max_bytes`). */
  readonly maxBytes: number;
  readonly handleLine: (line: string) => Promise<string>;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

function answersOn(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createConnection(path);
    probe.once('connect', () => { probe.destroy(); resolve(true); });
    probe.once('error', () => { probe.destroy(); resolve(false); });
  });
}

const refusal = (message: string): string => `${JSON.stringify({ ok: false, id: '', code: 'bad-request', message })}\n`;

/** Opens the socket; null when a live eln already owns this pane's socket. Throws when the socket cannot be opened. */
export async function startElnInputServer(options: ElnInputServerOptions): Promise<ElnInputServer | null> {
  const log = options.log ?? (() => {});
  const dir = dirname(options.path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  if (existsSync(options.path)) {
    if (await answersOn(options.path)) {
      log('socket-busy', { path: options.path });
      return null;
    }
    unlinkSync(options.path);
    log('socket-stale-removed', { path: options.path });
  }
  const open = new Set<Socket>();
  const serve = (socket: Socket): void => {
    open.add(socket);
    socket.on('close', () => open.delete(socket));
    socket.on('error', () => { socket.destroy(); });
    const chunks: Buffer[] = [];
    let size = 0;
    let answered = false;
    const answer = (line: string): void => {
      answered = true;
      void options.handleLine(line)
        .then((out) => `${out}\n`, () => refusal('The request could not be handled.'))
        .then((out) => { if (!socket.destroyed) socket.end(out); });
    };
    socket.on('data', (chunk: Buffer) => {
      if (answered) return;
      const newline = chunk.indexOf(0x0a);
      const take = newline >= 0 ? chunk.subarray(0, newline) : chunk;
      size += take.length;
      if (size > options.maxBytes) {
        answered = true;
        log('request-too-large', { bytes: size });
        socket.end(refusal('The request is too large.'));
        return;
      }
      chunks.push(take);
      if (newline >= 0) answer(Buffer.concat(chunks, size).toString('utf8'));
    });
    // A caller that half-closes without a newline still gets its answer (allowHalfOpen keeps our side writable).
    socket.on('end', () => {
      if (answered) return;
      if (size > 0) answer(Buffer.concat(chunks, size).toString('utf8'));
      else socket.end();
    });
  };
  const server = createServer({ allowHalfOpen: true }, serve);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.path, () => { server.off('error', reject); resolve(); });
  });
  chmodSync(options.path, 0o600);
  server.on('error', (error) => log('server-error', { error: error.message }));
  // The socket never keeps the TUI process alive on its own.
  server.unref();
  let closed = false;
  return {
    path: options.path,
    close() {
      if (closed) return;
      closed = true;
      server.close();
      for (const socket of open) socket.destroy();
      try { unlinkSync(options.path); } catch { /* already gone */ }
    },
  };
}
