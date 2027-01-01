import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dlopen, FFIType } from 'bun:ffi';

export type PlaceClaim = { id: string; vm: string; mb: number; owner: number; since: number; until: number; started: boolean; sawRunning: boolean };
export type PlaceWaiter = Omit<PlaceClaim, 'started' | 'sawRunning'>;
export type PlaceBook = { version: 1; claims: PlaceClaim[]; waiting: PlaceWaiter[] };
export type PlaceWorld = {
  freeMb(): number | null;
  state(vm: string): 'running' | 'stopped' | 'unknown';
  ownerAlive(pid: number): boolean;
  /** Unobserved usage is null, in which case the entire claim remains reserved. */
  usedMb(vm: string): number | null;
  now(): number;
};

// Opened at the first lock, never while this file loads: the program's start loads it on every computer, and Windows has no such library.
let flockCall: ((fd: number, operation: number) => number) | undefined;
const flock = (fd: number, operation: number): number => (flockCall ??= dlopen(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6', {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
}).symbols.flock as (fd: number, operation: number) => number)(fd, operation);

function validRow(row: any): row is PlaceWaiter {
  return !!row && typeof row.id === 'string' && !!row.id && typeof row.vm === 'string' && !!row.vm &&
    Number.isFinite(row.mb) && row.mb > 0 && Number.isSafeInteger(row.owner) && row.owner > 0 &&
    Number.isFinite(row.since) && Number.isFinite(row.until) && row.until >= row.since;
}
function validClaim(row: any): row is PlaceClaim {
  return typeof row?.started === 'boolean' && typeof row?.sawRunning === 'boolean' && validRow(row);
}
function validate(value: any): PlaceBook {
  if (!value || value.version !== 1 || !Array.isArray(value.claims) || !Array.isArray(value.waiting) ||
      value.claims.some((row: any) => !validClaim(row)) ||
      value.waiting.some((row: any) => !validRow(row))) throw Error('Clone places book is unreadable or invalid');
  const ids = [...value.claims, ...value.waiting].map((row: PlaceWaiter) => row.id);
  if (new Set(ids).size !== ids.length) throw Error('Clone places book has duplicate requests');
  return value as PlaceBook;
}

/** One cross-process kernel lock guards reading, measuring and replacing the book. */
async function transaction<T>(path: string, fn: (book: PlaceBook) => T): Promise<T> {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fd = openSync(`${path}.lock`, 'a+', 0o600);
  try {
    // Retry the nonblocking kernel lock without blocking the event loop while another process writes the book.
    while (flock(fd, 6) !== 0) await new Promise(resolve => setTimeout(resolve, 25));
    try {
      const marker = readFileSync(fd, 'utf8');
      if (marker !== '' && marker !== 'initialized\n') throw Error('Clone places lock marker is invalid');
      let book: PlaceBook;
      try { book = validate(JSON.parse(readFileSync(path, 'utf8'))); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || marker) throw e;
        book = { version: 1, claims: [], waiting: [] };
      }
      const result = fn(book);
      const temporary = `${path}.${randomUUID()}.next`;
      try {
        if (!marker) { writeSync(fd, 'initialized\n'); fsyncSync(fd); }
        writeFileSync(temporary, JSON.stringify(book), { mode: 0o600, flag: 'wx', flush: true });
        renameSync(temporary, path);
      } finally { try { unlinkSync(temporary); } catch { /* renamed or not created */ } }
      return result;
    } finally { flock(fd, 8); }
  } finally { closeSync(fd); }
}

function reap(book: PlaceBook, world: PlaceWorld) {
  book.waiting = book.waiting.filter(row => world.ownerAlive(row.owner));
  book.claims = book.claims.filter(row => {
    const state = world.state(row.vm);
    if (state === 'running') { row.sawRunning = true; return true; }
    if (state === 'unknown') return true;
    if (row.sawRunning) return false;
    if (world.ownerAlive(row.owner)) return true;
    return row.started && world.now() < row.until;
  });
}

/** Adds a request to a shared FIFO and admits it only when its full unconsumed claim fits. */
export async function requestPlace(path: string, request: PlaceWaiter, reserveMb: number, world: PlaceWorld): Promise<
  { admitted: true; claim: PlaceClaim } | { admitted: false; position: number; blockers: string[] }
> {
  if (!validRow(request) || !Number.isFinite(reserveMb) || reserveMb < 0) throw Error('Invalid clone place request');
  return transaction(path, book => {
    // When every outstanding claim fits in full, no existing VM needs to be queried.
    // Keep the FIFO and retry semantics intact; uncertain capacity takes the normal reaping path.
    if (book.claims.length && !book.waiting.length && !book.claims.some(row => row.id === request.id)) {
      const free = world.freeMb();
      const reserved = book.claims.reduce((sum, claim) => sum + claim.mb, 0);
      if (free !== null && Number.isFinite(free) && free >= 0 && free - reserveMb - reserved >= request.mb) {
        const claim: PlaceClaim = { ...request, started: false, sawRunning: false };
        book.claims.push(claim);
        return { admitted: true as const, claim };
      }
    }
    reap(book, world);
    const oldClaim = book.claims.find(row => row.id === request.id);
    if (oldClaim) return { admitted: true as const, claim: oldClaim };
    const oldWaiter = book.waiting.find(row => row.id === request.id);
    if (oldWaiter && JSON.stringify(oldWaiter) !== JSON.stringify(request)) throw Error('Clone place request changed');
    if (!oldWaiter) book.waiting.push(request);
    const free = world.freeMb();
    if (free === null || !Number.isFinite(free) || free < 0) throw Error('Carrier free memory was not measured');
    let pending = 0;
    for (const claim of book.claims) {
      const observed = world.usedMb(claim.vm);
      const used = observed !== null && Number.isFinite(observed) && observed >= 0 ? Math.min(observed, claim.mb) : 0;
      pending += claim.mb - used;
    }
    const position = book.waiting.findIndex(row => row.id === request.id) + 1;
    if (position !== 1 || free - reserveMb - pending < request.mb)
      return { admitted: false as const, position, blockers: book.claims.map(row => row.vm) };
    book.waiting.shift();
    const claim: PlaceClaim = { ...request, started: false, sawRunning: false };
    book.claims.push(claim);
    return { admitted: true as const, claim };
  });
}

/** Cancel a pending request, retaining any claim whose PC cannot be confirmed stopped. */
export async function cancelPlace(path: string, id: string, world: PlaceWorld): Promise<void> {
  await transaction(path, book => {
    book.waiting = book.waiting.filter(row => row.id !== id);
    const claim = book.claims.find(row => row.id === id);
    if (claim && world.state(claim.vm) === 'stopped') book.claims = book.claims.filter(row => row.id !== id);
  });
}

/** Mark a confirmed start, or remove a failed start only after the VM is observed stopped. */
export async function settlePlace(path: string, id: string, started: boolean, world: PlaceWorld): Promise<void> {
  await transaction(path, book => {
    const claim = book.claims.find(row => row.id === id);
    if (!claim) throw Error('Clone place claim not found');
    if (started) { claim.started = true; if (world.state(claim.vm) === 'running') claim.sawRunning = true; }
    else if (world.state(claim.vm) === 'stopped') book.claims = book.claims.filter(row => row.id !== id);
    else throw Error('Cannot release a clone place without observing a stopped PC');
  });
}

export async function readPlaces(path: string, world: PlaceWorld): Promise<PlaceBook> {
  return transaction(path, book => { reap(book, world); return structuredClone(book); });
}

/** Report recorded claims without requiring carrier configuration or changing VM state. */
export async function inspectPlaces(path: string): Promise<PlaceBook> {
  return transaction(path, book => structuredClone(book));
}
